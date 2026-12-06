import {
  IMediaProvider,
  PlatformId,
  ProviderCapabilities,
  ResolveResult,
  MediaItem,
  CarouselItem,
  ResolveOptions,
  ProfileDiscoveryResult,
  ProfileDiscoveryOptions,
  ProfileInfo,
  ProfileMediaItem,
  ProfileMediaChild
} from './types.js';
import { parseInstagramUrl, USERNAME_REGEX } from '../utils/urlParser.js';
import { safeHttpsRequest } from '../utils/ssrfClient.js';
import { config } from '../config/index.js';
import { parseRetryAfter, formatRateLimitMessage } from '../utils/errors.js';
import { upstreamResilienceManager, UpstreamResilienceManager } from '../utils/resilience.js';

export interface PublicWebProviderOptions {
  timeoutMs?: number;
  resilienceManager?: UpstreamResilienceManager;
}

export class PublicWebMediaProvider implements IMediaProvider {
  readonly id = 'public';
  readonly name = 'Instagram Public Web Provider';
  readonly platformId: PlatformId = 'instagram';

  private timeoutMs: number;
  private resilienceManager: UpstreamResilienceManager;

  constructor(options: PublicWebProviderOptions = {}) {
    this.timeoutMs = options.timeoutMs || config.resolverTimeoutMs || 15000;
    this.resilienceManager = options.resilienceManager || upstreamResilienceManager;
  }

  getAllowedDownloadHosts(): Array<string | RegExp> {
    return [
      'instagram.com',
      'www.instagram.com',
      'm.instagram.com',
      'instagr.am',
      /^[a-zA-Z0-9.-]+\.cdninstagram\.com$/,
      /^[a-zA-Z0-9.-]+\.fbcdn\.net$/
    ];
  }

  getCapabilities(): ProviderCapabilities {
    return {
      supportsPreview: true,
      supportsMetadata: true,
      supportsOriginalDownload: true,
      supportsCarousel: true,
      requiresAuthentication: false,
      requiresConfiguration: false,
      supportsProfileDiscovery: true
    };
  }

  canResolve(url: string): boolean {
    const parsed = parseInstagramUrl(url);
    return parsed.valid && (parsed.contentType === 'post' || parsed.contentType === 'reel' || parsed.contentType === 'tv');
  }

  async resolve(url: string, shortcode: string, options?: ResolveOptions): Promise<ResolveResult> {
    const parsed = parseInstagramUrl(url);
    if (!parsed.valid || !parsed.canonicalUrl) {
      return {
        ok: false,
        status: 'invalid_url',
        provider: this.id,
        shortcode,
        error: {
          code: 'UNSUPPORTED_URL',
          message: parsed.error || 'Invalid Instagram URL'
        }
      };
    }

    const canonicalUrl = parsed.canonicalUrl;
    return this.resilienceManager.executeResolve(
      canonicalUrl,
      shortcode,
      async (signal) => this.fetchAndParsePost(canonicalUrl, shortcode, signal),
      options?.signal
    );
  }

  private async fetchAndParsePost(
    canonicalUrl: string,
    shortcode: string,
    signal?: AbortSignal
  ): Promise<ResolveResult> {
    try {
      // Execute SSRF-hardened HTTPS fetch to public Instagram web permalink
      const safeResponse = await safeHttpsRequest(canonicalUrl, {
        method: 'GET',
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36',
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
          'Sec-Fetch-Dest': 'document',
          'Sec-Fetch-Mode': 'navigate',
          'Sec-Fetch-Site': 'none'
        },
        timeoutMs: this.timeoutMs,
        maxResponseSizeBytes: 5 * 1024 * 1024, // 5MB max for HTML payload
        signal
      });

      // Handle upstream HTTP statuses
      if (safeResponse.statusCode === 404) {
        safeResponse.stream.destroy();
        return {
          ok: false,
          status: 'permanently_inaccessible',
          provider: this.id,
          shortcode,
          error: {
            code: 'CONTENT_UNAVAILABLE',
            message: 'The requested Instagram post was deleted or does not exist.'
          }
        };
      }

      if (safeResponse.statusCode === 429) {
        safeResponse.stream.destroy();
        const retryHeader = safeResponse.headers['retry-after'];
        const retrySeconds = parseRetryAfter(retryHeader);
        const message = formatRateLimitMessage(retrySeconds);
        return {
          ok: false,
          status: 'rate_limited',
          provider: this.id,
          shortcode,
          error: {
            code: 'UPSTREAM_RATE_LIMITED',
            message,
            ...(retrySeconds && retrySeconds > 0 ? { retryAfterSeconds: retrySeconds } : {})
          }
        };
      }

      if (safeResponse.statusCode === 401 || safeResponse.statusCode === 403) {
        safeResponse.stream.destroy();
        const embedResult = await this.fetchAndParseEmbed(shortcode, canonicalUrl, signal);
        if (embedResult) {
          return embedResult;
        }
        return {
          ok: false,
          status: 'authentication_required',
          provider: this.id,
          shortcode,
          error: {
            code: 'CONTENT_PRIVATE',
            message: 'This post is private or requires authentication to view.'
          }
        };
      }

      if (safeResponse.statusCode >= 400) {
        safeResponse.stream.destroy();
        return {
          ok: false,
          status: 'temporarily_unavailable',
          provider: this.id,
          shortcode,
          error: {
            code: 'PROVIDER_ERROR',
            message: `Instagram web server returned HTTP ${safeResponse.statusCode}`
          }
        };
      }

      // Read response HTML
      const chunks: Buffer[] = [];
      for await (const chunk of safeResponse.stream) {
        chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
      }
      const html = Buffer.concat(chunks).toString('utf8');

      // Check if redirected to login page indicating private post or login wall
      const isLoginRedirect =
        safeResponse.finalUrl.includes('/accounts/login') ||
        (html.includes('login_page') && !html.includes('xig_polaris_media') && !html.includes('shortcode_media'));

      if (isLoginRedirect) {
        const embedResult = await this.fetchAndParseEmbed(shortcode, canonicalUrl, signal);
        if (embedResult) {
          return embedResult;
        }
        return {
          ok: false,
          status: 'authentication_required',
          provider: this.id,
          shortcode,
          error: {
            code: 'CONTENT_PRIVATE',
            message: 'This post belongs to a private account or requires Instagram login.'
          }
        };
      }

      const hasStructuredMedia =
        html.includes('xig_polaris_media') ||
        html.includes('xdt_api__v1__media__shortcode__web_info') ||
        html.includes('shortcode_media') ||
        html.includes('carousel_media') ||
        /<meta\s+(?:property|name)="og:image"/i.test(html);

      const isLoginWall =
        !hasStructuredMedia &&
        (html.includes('<title>Login • Instagram</title>') ||
          html.includes('"require_login":true') ||
          html.includes('CAAIGLoginHomepage') ||
          html.includes('login-box'));

      if (isLoginWall) {
        const embedResult = await this.fetchAndParseEmbed(shortcode, canonicalUrl, signal);
        if (embedResult) {
          return embedResult;
        }
        return {
          ok: false,
          status: 'authentication_required',
          provider: this.id,
          shortcode,
          error: {
            code: 'LOGIN_WALL_ENCOUNTERED',
            message: 'Instagram requires account authorization to view this post. Connect an authorized Meta account or provide an access token.'
          }
        };
      }

      // Parse media from HTML response
      return await this.parseHtmlResponse(html, shortcode, canonicalUrl, signal);
    } catch (err: any) {
      if (err.code === 'SSRF_BLOCKED') {
        return {
          ok: false,
          status: 'invalid_url',
          provider: this.id,
          shortcode,
          error: {
            code: 'SSRF_BLOCKED',
            message: err.message
          }
        };
      }

      if (err.code === 'TIMEOUT') {
        return {
          ok: false,
          status: 'temporarily_unavailable',
          provider: this.id,
          shortcode,
          error: {
            code: 'TIMEOUT',
            message: 'Connection timed out while fetching Instagram post.'
          }
        };
      }

      const msg = err instanceof Error ? err.message : 'Unknown network failure';
      const isPageFetchFailed = msg.includes('ENOTFOUND') || msg.includes('ECONNREFUSED') || msg.includes('ECONNRESET');
      return {
        ok: false,
        status: 'provider_error',
        provider: this.id,
        shortcode,
        error: {
          code: isPageFetchFailed ? 'PAGE_FETCH_FAILED' : 'NETWORK_ERROR',
          message: `Failed to resolve post from Instagram web: ${msg}`
        }
      };
    }
  }

  private async parseHtmlResponse(
    html: string,
    shortcode: string,
    canonicalUrl: string,
    signal?: AbortSignal
  ): Promise<ResolveResult> {
    let mediaNode: any = null;
    let gatingRuling: { title?: string; description?: string; gating_type?: number } | null = null;
    let title: string | undefined = undefined;
    let author: string | undefined = undefined;

    // 1. Scan for embedded Polaris / ScheduledServerJS script tags
    const scriptRegex = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;
    let m: RegExpExecArray | null;
    while ((m = scriptRegex.exec(html)) !== null) {
      const content = m[1];
      if (
        content.includes('PolarisLoggedOut') ||
        content.includes('xdt_api__v1__media__shortcode__web_info') ||
        content.includes('xig_polaris_media') ||
        content.includes('carousel_media') ||
        content.includes('image_versions2')
      ) {
        try {
          const parsed = JSON.parse(content.trim());
          mediaNode = this.findMediaNodeInObject(parsed);
          if (!gatingRuling) {
            gatingRuling = this.findGatingRulingInObject(parsed);
          }
          if (mediaNode) {
            break;
          }
        } catch {
          // Continue scanning remaining scripts
        }
      }
    }

    // 2. OpenGraph meta tags as supplementary/fallback metadata
    const ogTitleMatch =
      html.match(/<meta\s+(?:property|name)="og:title"\s+content="([^"]+)"/i) ||
      html.match(/content="([^"]+)"\s+(?:property|name)="og:title"/i);
    const ogDescMatch =
      html.match(/<meta\s+(?:property|name)="og:description"\s+content="([^"]+)"/i) ||
      html.match(/content="([^"]+)"\s+(?:property|name)="og:description"/i);
    const ogImageMatch =
      html.match(/<meta\s+(?:property|name)="og:image"\s+content="([^"]+)"/i) ||
      html.match(/content="([^"]+)"\s+(?:property|name)="og:image"/i);
    const ogVideoMatch =
      html.match(/<meta\s+(?:property|name)="og:video(?::secure_url)?"\s+content="([^"]+)"/i) ||
      html.match(/content="([^"]+)"\s+(?:property|name)="og:video(?::secure_url)?"/i);

    if (ogTitleMatch) {
      const rawTitle = this.decodeHtmlEntities(ogTitleMatch[1]);
      const authorMatch = rawTitle.match(/^(?:([^\s:]+)\s+on\s+Instagram:|([^(@]+)\s*\(@([^)]+)\))/i);
      if (authorMatch) {
        author = (authorMatch[1] || authorMatch[3] || authorMatch[2])?.trim();
      }
      title = rawTitle;
    }

    // If structured media node found
    if (mediaNode) {
      if (mediaNode.caption?.text) {
        title = mediaNode.caption.text;
      }
      if (mediaNode.user?.username) {
        author = mediaNode.user.username;
      }

      const rawTakenAt = mediaNode.taken_at || mediaNode.taken_at_timestamp;
      const takenAt = typeof rawTakenAt === 'number' ? rawTakenAt : undefined;

      const isCarousel =
        mediaNode.media_type === 8 ||
        (Array.isArray(mediaNode.carousel_media) && mediaNode.carousel_media.length > 0);

      const media: MediaItem[] = [];
      const carouselItems: CarouselItem[] = [];

      if (isCarousel && Array.isArray(mediaNode.carousel_media)) {
        const total = mediaNode.carousel_media.length;
        mediaNode.carousel_media.forEach((slide: any, idx: number) => {
          const isVideo = slide.media_type === 2 || Boolean(slide.video_versions?.length) || Boolean(slide.video_url);
          const bestImage = slide.image_versions2?.candidates?.[0]?.url || slide.display_url || slide.display_uri;
          const previewImage =
            slide.image_versions2?.candidates?.find(
              (c: any) => (c.width && c.width <= 750) || (c.height && c.height <= 750)
            )?.url || bestImage;
          const bestVideo = slide.video_versions?.[0]?.url || slide.video_url;
          const downloadUrl = isVideo
            ? (bestVideo ? this.cleanUrl(bestVideo) : undefined)
            : (bestImage ? this.cleanUrl(bestImage) : undefined);
          const isDownloadable = Boolean(downloadUrl);
          const ext = isVideo ? (isDownloadable ? 'mp4' : 'jpg') : 'jpg';

          const item: CarouselItem = {
            id: String(slide.id || `${shortcode}_${idx + 1}`),
            postId: shortcode,
            index: idx,
            type: isVideo ? 'video' : 'image',
            url: downloadUrl,
            previewUrl: previewImage ? this.cleanUrl(previewImage) : downloadUrl,
            thumbnailUrl: previewImage ? this.cleanUrl(previewImage) : downloadUrl,
            filename: `${shortcode}_slide_${idx + 1}_${slide.id || idx + 1}.${ext}`,
            width: slide.original_width,
            height: slide.original_height,
            provider: this.id,
            downloadable: isDownloadable,
            resolutionStatus: isDownloadable ? 'media_download_available' : 'preview_unavailable',
            carouselPosition: { index: idx + 1, total },
            takenAt
          };

          carouselItems.push(item);
          media.push(item as MediaItem);
        });

        return {
          ok: true,
          status: carouselItems.some((c) => c.downloadable) ? 'media_download_available' : 'live_preview_retrieved',
          provider: this.id,
          shortcode,
          canonicalUrl,
          title,
          author,
          takenAt,
          preview: {
            type: 'thumbnail',
            thumbnailUrl: carouselItems[0]?.previewUrl,
            authorName: author,
            authorUrl: author ? `https://www.instagram.com/${author}/` : undefined,
            title,
            providerName: this.name
          },
          media,
          carouselItems,
          downloadAvailable: media.some((m) => m.downloadable)
        };
      } else {
        // Single post or Reel
        const isVideo = mediaNode.media_type === 2 || Boolean(mediaNode.video_versions?.length) || Boolean(mediaNode.video_url);
        const bestImage = mediaNode.image_versions2?.candidates?.[0]?.url || mediaNode.display_url || mediaNode.display_uri;
        const previewImage =
          mediaNode.image_versions2?.candidates?.find(
            (c: any) => (c.width && c.width <= 750) || (c.height && c.height <= 750)
          )?.url || bestImage;
        const bestVideo = mediaNode.video_versions?.[0]?.url || mediaNode.video_url;
        const downloadUrl = isVideo
          ? (bestVideo ? this.cleanUrl(bestVideo) : undefined)
          : (bestImage ? this.cleanUrl(bestImage) : undefined);
        const isDownloadable = Boolean(downloadUrl);
        const ext = isVideo ? (isDownloadable ? 'mp4' : 'jpg') : 'jpg';

        const singleItem: MediaItem = {
          id: String(mediaNode.id || shortcode),
          postId: shortcode,
          type: isVideo ? 'video' : 'image',
          url: downloadUrl,
          previewUrl: previewImage ? this.cleanUrl(previewImage) : downloadUrl,
          thumbnailUrl: previewImage ? this.cleanUrl(previewImage) : downloadUrl,
          filename: `${shortcode}.${ext}`,
          width: mediaNode.original_width,
          height: mediaNode.original_height,
          provider: this.id,
          downloadable: isDownloadable,
          resolutionStatus: isDownloadable ? 'media_download_available' : 'preview_unavailable',
          takenAt
        };

        return {
          ok: true,
          status: isDownloadable ? 'media_download_available' : 'live_preview_retrieved',
          provider: this.id,
          shortcode,
          canonicalUrl,
          title,
          author,
          takenAt,
          preview: {
            type: 'thumbnail',
            thumbnailUrl: singleItem.previewUrl,
            authorName: author,
            authorUrl: author ? `https://www.instagram.com/${author}/` : undefined,
            title,
            providerName: this.name
          },
          media: [singleItem],
          downloadAvailable: isDownloadable,
          disclaimer: !isDownloadable && isVideo ? 'Video stream is unavailable in public web metadata; displaying thumbnail preview only.' : undefined
        };
      }
    }

    // Fallback: Extract from OpenGraph tags if scripts were not populated with usable media
    let ogPreviewResult: ResolveResult | null = null;
    if (ogImageMatch || ogVideoMatch) {
      const isReel = canonicalUrl.includes('/reel/') || canonicalUrl.includes('/tv/');
      const hasVideo = Boolean(ogVideoMatch);
      const isVideo = hasVideo || isReel;

      const videoUrl = hasVideo ? this.cleanUrl(ogVideoMatch![1]) : undefined;
      const imageUrl = ogImageMatch ? this.cleanUrl(ogImageMatch[1]) : undefined;
      const downloadUrl = isVideo ? videoUrl : imageUrl;
      const previewUrl = imageUrl || videoUrl;
      const isDownloadable = Boolean(downloadUrl) && !gatingRuling;
      const ext = isVideo ? (isDownloadable ? 'mp4' : 'jpg') : 'jpg';

      const singleItem: MediaItem = {
        id: shortcode,
        postId: shortcode,
        type: isVideo ? 'video' : 'image',
        url: isDownloadable ? downloadUrl : undefined,
        previewUrl,
        thumbnailUrl: previewUrl,
        filename: `${shortcode}.${ext}`,
        provider: this.id,
        downloadable: isDownloadable,
        resolutionStatus: isDownloadable ? 'media_download_available' : 'preview_unavailable'
      };

      const candidateResult: ResolveResult = {
        ok: true,
        status: isDownloadable ? 'media_download_available' : 'live_preview_retrieved',
        provider: this.id,
        shortcode,
        canonicalUrl,
        title,
        author,
        preview: {
          type: 'thumbnail',
          thumbnailUrl: singleItem.previewUrl,
          authorName: author,
          authorUrl: author ? `https://www.instagram.com/${author}/` : undefined,
          title,
          providerName: this.name
        },
        media: [singleItem],
        downloadAvailable: isDownloadable,
        disclaimer: !isDownloadable && isVideo ? 'Video stream is unavailable in public web metadata; displaying thumbnail preview only.' : undefined
      };

      if (isDownloadable) {
        return candidateResult;
      }
      ogPreviewResult = candidateResult;
    }

    // If structured extraction yielded no downloadable stream, attempt embed fallback before failing or returning preview-only
    const embedResult = await this.fetchAndParseEmbed(shortcode, canonicalUrl, signal);
    if (embedResult) {
      return embedResult;
    }

    if (gatingRuling) {
      const gatingDetails = [gatingRuling.title, gatingRuling.description].filter(Boolean).join(': ');
      return {
        ok: false,
        status: 'authentication_required',
        provider: this.id,
        shortcode,
        error: {
          code: 'LOGIN_WALL_ENCOUNTERED',
          message: gatingDetails
            ? `Instagram gated this post (${gatingDetails}) and requires account login to view.`
            : 'Instagram gated this post and requires account authorization to view.'
        }
      };
    }

    if (ogPreviewResult) {
      return ogPreviewResult;
    }

    const isClientShell =
      html.includes('CAAIGLoginHomepage') ||
      html.includes('PolarisLogin') ||
      html.includes('login_page') ||
      html.includes('<title>Login • Instagram</title>');

    if (isClientShell) {
      return {
        ok: false,
        status: 'authentication_required',
        provider: this.id,
        shortcode,
        error: {
          code: 'LOGIN_WALL_ENCOUNTERED',
          message: 'Instagram served an unauthenticated web shell requiring login to view this post. Connect an authorized Meta account or provide an access token.'
        }
      };
    }

    return {
      ok: false,
      status: 'unsupported_content',
      provider: this.id,
      shortcode,
      error: {
        code: 'METADATA_NOT_FOUND',
        message: 'Could not extract media metadata from the public Instagram page.'
      }
    };
  }

  private async fetchAndParseEmbed(
    shortcode: string,
    canonicalUrl: string,
    signal?: AbortSignal
  ): Promise<ResolveResult | null> {
    try {
      const embedUrl = `https://www.instagram.com/p/${shortcode}/embed/captioned/`;
      const safeResponse = await safeHttpsRequest(embedUrl, {
        method: 'GET',
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36',
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
          'Sec-Fetch-Dest': 'iframe',
          'Sec-Fetch-Mode': 'navigate',
          'Sec-Fetch-Site': 'same-origin'
        },
        timeoutMs: this.timeoutMs,
        maxResponseSizeBytes: 5 * 1024 * 1024,
        signal
      });

      if (safeResponse.statusCode !== 200) {
        safeResponse.stream.destroy();
        return null;
      }

      const chunks: Buffer[] = [];
      for await (const chunk of safeResponse.stream) {
        chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
      }
      const html = Buffer.concat(chunks).toString('utf8');

      return this.parseEmbedHtml(html, shortcode, canonicalUrl);
    } catch {
      return null;
    }
  }

  private parseEmbedHtml(html: string, shortcode: string, canonicalUrl: string): ResolveResult | null {
    // 1. Author
    let author: string | undefined;
    const authorMatch =
      html.match(/class="UsernameText"[^>]*>([^<]+)<\/span>/i) ||
      html.match(/alt="Instagram post shared by &#064;([^"]+)"/i) ||
      html.match(/href="\/([^"/]+)\/\?utm_source=ig_embed/i);
    if (authorMatch) {
      author = this.decodeHtmlEntities(authorMatch[1].trim());
    }

    // 2. Caption
    let title: string | undefined;
    const capMatch = html.match(
      /class="Caption">(?:<a class="CaptionUsername"[^>]*>[\s\S]*?<\/a>)?([\s\S]*?)(?:<div class="CaptionComments"|<\/div>\s*<\/div>)/i
    );
    if (capMatch) {
      title = this.decodeHtmlEntities(
        capMatch[1]
          .replace(/<br\s*\/?>/gi, '\n')
          .replace(/<[^>]+>/g, '')
          .trim()
      );
    }

    // 3. Image URL
    const imgMatch =
      html.match(/<img[^>]+class="EmbeddedMediaImage"[^>]+src="([^"]+)"/i) ||
      html.match(/class="EmbeddedMediaImage"[^>]+src="([^"]+)"/i) ||
      html.match(/<img[^>]+src="([^"]+)"[^>]+class="EmbeddedMediaImage"/i);

    const rawImageUrl = imgMatch ? imgMatch[1] : undefined;
    const imageUrl = rawImageUrl ? this.cleanUrl(this.decodeHtmlEntities(rawImageUrl)) : undefined;

    if (!imageUrl) {
      return null;
    }

    const isVideo = html.includes('videoContainer') || html.includes('PlayIcon') || html.includes('video_play');
    const ext = 'jpg';

    const singleItem: MediaItem = {
      id: shortcode,
      postId: shortcode,
      type: isVideo ? 'video' : 'image',
      url: imageUrl,
      previewUrl: imageUrl,
      thumbnailUrl: imageUrl,
      filename: `${shortcode}.${ext}`,
      provider: this.id,
      downloadable: true,
      resolutionStatus: 'media_download_available'
    };

    return {
      ok: true,
      status: 'media_download_available',
      provider: this.id,
      shortcode,
      canonicalUrl,
      title,
      author,
      preview: {
        type: 'thumbnail',
        thumbnailUrl: imageUrl,
        authorName: author,
        authorUrl: author ? `https://www.instagram.com/${author}/` : undefined,
        title,
        providerName: this.name
      },
      media: [singleItem],
      downloadAvailable: true,
      disclaimer: isVideo ? 'Resolved via Instagram embed; highest available video frame preview and thumbnail.' : undefined
    };
  }

  private hasUsablePolarisMedia(polaris: any): boolean {
    if (!polaris || typeof polaris !== 'object') return false;
    return Boolean(
      (Array.isArray(polaris.carousel_media) && polaris.carousel_media.length > 0) ||
      (Array.isArray(polaris.video_versions) && polaris.video_versions.length > 0) ||
      (Array.isArray(polaris.image_versions2?.candidates) && polaris.image_versions2.candidates.length > 0) ||
      polaris.display_url ||
      polaris.display_uri ||
      polaris.video_url
    );
  }

  private findGatingRulingInObject(obj: any): { title?: string; description?: string; gating_type?: number } | null {
    if (!obj || typeof obj !== 'object') return null;
    if (obj.xig_polaris_media?.gating_ruling && !obj.xig_polaris_media.if_not_gated_logged_out) {
      return obj.xig_polaris_media.gating_ruling;
    }
    for (const v of Object.values(obj)) {
      const found = this.findGatingRulingInObject(v);
      if (found) return found;
    }
    return null;
  }

  private findMediaNodeInObject(obj: any): any {
    if (!obj || typeof obj !== 'object') return null;

    if (obj.xig_polaris_media) {
      const polaris = obj.xig_polaris_media;
      if (polaris.if_not_gated_logged_out) {
        const merged = {
          ...polaris,
          ...polaris.if_not_gated_logged_out
        };
        if (this.hasUsablePolarisMedia(merged)) {
          return merged;
        }
      }
      if (this.hasUsablePolarisMedia(polaris)) {
        return polaris;
      }
      return null;
    }
    if (obj.xdt_api__v1__media__shortcode__web_info?.items?.[0]) {
      return obj.xdt_api__v1__media__shortcode__web_info.items[0];
    }
    if (obj.carousel_media || obj.video_versions || (obj.image_versions2 && obj.code)) {
      return obj;
    }
    if (obj.shortcode_media) {
      return obj.shortcode_media;
    }
    if (obj.graphql?.shortcode_media) {
      return obj.graphql.shortcode_media;
    }
    if (obj.media_type && (obj.image_versions2 || obj.video_versions || obj.carousel_media)) {
      return obj;
    }

    for (const v of Object.values(obj)) {
      const found = this.findMediaNodeInObject(v);
      if (found) return found;
    }
    return null;
  }

  private cleanUrl(rawUrl: string): string {
    return rawUrl.replace(/&amp;/g, '&').replace(/\\u0026/g, '&');
  }

  private decodeHtmlEntities(str: string): string {
    return str
      .replace(/&quot;/g, '"')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&#064;/g, '@')
      .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(Number(dec)))
      .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)));
  }

  canDiscoverProfile(urlOrUsername: string): boolean {
    if (!urlOrUsername) return false;
    const clean = urlOrUsername.trim().replace(/^@/, '');
    if (clean.includes('/')) {
      const parsed = parseInstagramUrl(clean);
      return parsed.valid && parsed.contentType === 'profile';
    }
    return USERNAME_REGEX.test(clean);
  }

  async discoverProfile(
    urlOrUsername: string,
    options?: ProfileDiscoveryOptions
  ): Promise<ProfileDiscoveryResult> {
    let username = urlOrUsername.trim();
    if (username.includes('/')) {
      const parsed = parseInstagramUrl(username);
      if (parsed.valid && parsed.username) {
        username = parsed.username;
      } else {
        const parts = username.split('/').filter(Boolean);
        username = parts.pop() || username;
      }
    }
    username = username.replace(/^@/, '');

    if (!USERNAME_REGEX.test(username)) {
      return {
        ok: false,
        provider: this.name,
        error: {
          code: 'INVALID_URL',
          message: `Invalid Instagram username format: '${username}'`
        }
      };
    }

    if (options?.cursor) {
      // Instagram does not support anonymous pagination on public web profiles.
      // Modern web endpoints ignore ?max_id= and require authorized Meta Graph API or session credentials.
      return {
        ok: false,
        provider: this.name,
        error: {
          code: 'UNSUPPORTED_RETRIEVAL_METHOD',
          message: 'Instagram does not support anonymous pagination on public profiles. More results cannot currently be retrieved without an authorized access token.'
        }
      };
    }

    const canonicalProfileUrl = `https://www.instagram.com/${username}/`;
    return this.resilienceManager.executeDiscoverProfile(
      canonicalProfileUrl,
      username,
      async (signal) => this.fetchAndParseProfile(canonicalProfileUrl, username, signal),
      options?.signal
    );
  }

  private async fetchAndParseProfile(
    canonicalProfileUrl: string,
    username: string,
    signal?: AbortSignal
  ): Promise<ProfileDiscoveryResult> {
    try {
      const safeResponse = await safeHttpsRequest(canonicalProfileUrl, {
        method: 'GET',
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36',
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
          'Sec-Fetch-Dest': 'document',
          'Sec-Fetch-Mode': 'navigate',
          'Sec-Fetch-Site': 'none'
        },
        timeoutMs: this.timeoutMs,
        maxResponseSizeBytes: 8 * 1024 * 1024, // 8MB ceiling
        signal
      });

      if (safeResponse.statusCode === 404) {
        safeResponse.stream.destroy();
        return {
          ok: false,
          provider: this.name,
          error: {
            code: 'POST_NOT_FOUND',
            message: `Instagram profile '@${username}' was not found or has been removed.`
          }
        };
      }

      if (safeResponse.statusCode === 429) {
        safeResponse.stream.destroy();
        const retryHeader = safeResponse.headers['retry-after'];
        const retrySeconds = parseRetryAfter(retryHeader);
        const message = formatRateLimitMessage(retrySeconds);
        return {
          ok: false,
          provider: this.name,
          error: {
            code: 'UPSTREAM_RATE_LIMITED',
            message,
            ...(retrySeconds && retrySeconds > 0 ? { retryAfterSeconds: retrySeconds } : {})
          }
        };
      }

      const chunks: Buffer[] = [];
      for await (const chunk of safeResponse.stream) {
        chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
      }
      const html = Buffer.concat(chunks).toString('utf-8');

      // Check for login wall before attempting HTML extraction
      const hasProfileData =
        html.includes('edge_owner_to_timeline_media') ||
        html.includes('ProfilePage') ||
        html.includes('"biography":');

      const isLoginWall =
        !hasProfileData &&
        (safeResponse.finalUrl.includes('/accounts/login') ||
          html.includes('<title>Login • Instagram</title>') ||
          html.includes('"require_login":true') ||
          html.includes('CAAIGLoginHomepage') ||
          html.includes('login-box'));

      if (isLoginWall) {
        return {
          ok: false,
          provider: this.name,
          error: {
            code: 'LOGIN_WALL_ENCOUNTERED',
            message: 'Instagram requires account authorization to view profile timelines anonymously. Connect your Meta account or provide an access token to discover all media.'
          }
        };
      }

      const extracted = this.extractProfileFromHtml(html, username);
      if (extracted) {
        return extracted;
      }

      return {
        ok: false,
        provider: this.name,
        error: {
          code: 'CONTENT_UNAVAILABLE',
          message: `Unable to read media timeline for '@${username}'. The account may be restricted or private.`
        }
      };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Public profile discovery failure';
      return {
        ok: false,
        provider: this.name,
        error: {
          code: 'PROVIDER_ERROR',
          message: `Failed to load profile for '@${username}': ${msg}`
        }
      };
    }
  }

  private extractProfileFromHtml(html: string, fallbackUsername: string): ProfileDiscoveryResult | null {
    // Attempt parsing JSON data blobs embedded in Instagram HTML
    const jsonMatches = html.match(/<script type="application\/json"[^>]*>([\s\S]*?)<\/script>/gi) || [];

    for (const tag of jsonMatches) {
      const content = tag.replace(/^<script[^>]*>/i, '').replace(/<\/script>$/i, '').trim();
      if (!content.includes('edge_owner_to_timeline_media') && !content.includes('ProfilePage')) {
        continue;
      }

      try {
        const parsed = JSON.parse(content);
        const user = this.findUserNodeInObject(parsed, fallbackUsername);
        if (user) {
          // Strictly reject any node whose username does not match the requested username
          if (user.username && user.username.toLowerCase().trim() !== fallbackUsername.toLowerCase().trim()) {
            continue;
          }

          if (user.is_private && !user.edge_owner_to_timeline_media?.edges?.length) {
            return {
              ok: false,
              provider: this.name,
              error: {
                code: 'PRIVATE_ACCOUNT',
                message: `The Instagram account '@${fallbackUsername}' is private.`
              }
            };
          }

          const timeline = user.edge_owner_to_timeline_media;
          const edges = timeline?.edges || [];
          const items: ProfileMediaItem[] = [];

          for (const edge of edges) {
            const node = edge.node;
            if (!node || !node.shortcode) continue;

            const isVideo = !!node.is_video;
            const isCarousel = node.__typename === 'GraphSidecar' || !!node.edge_sidecar_to_children;
            const type: 'image' | 'video' | 'carousel' = isCarousel ? 'carousel' : isVideo ? 'video' : 'image';

            const item: ProfileMediaItem = {
              id: node.id || `post_${node.shortcode}`,
              shortcode: node.shortcode,
              url: `https://www.instagram.com/p/${node.shortcode}/`,
              type,
              thumbnailUrl: node.thumbnail_src || node.display_url || '',
              displayUrl: node.display_url || '',
              caption: node.edge_media_to_caption?.edges?.[0]?.node?.text,
              likesCount: node.edge_media_preview_like?.count ?? node.edge_liked_by?.count,
              commentsCount: node.edge_media_to_comment?.count,
              timestamp: node.taken_at_timestamp ? node.taken_at_timestamp * 1000 : undefined
            };

            if (isCarousel && node.edge_sidecar_to_children?.edges) {
              item.carouselMedia = node.edge_sidecar_to_children.edges.map((cEdge: any, idx: number) => {
                const cNode = cEdge.node;
                return {
                  id: cNode.id || `${item.id}_${idx}`,
                  type: cNode.is_video ? 'video' : 'image',
                  url: cNode.video_url || cNode.display_url,
                  thumbnailUrl: cNode.display_url,
                  width: cNode.dimensions?.width,
                  height: cNode.dimensions?.height
                };
              });
            }

            items.push(item);
          }

          const profileInfo: ProfileInfo = {
            username: fallbackUsername,
            profileUrl: `https://www.instagram.com/${fallbackUsername}/`,
            fullName: user.full_name || fallbackUsername,
            biography: user.biography,
            avatarUrl: user.profile_pic_url_hd || user.profile_pic_url,
            isPrivate: !!user.is_private,
            isVerified: !!user.is_verified,
            postsCount: timeline?.count ?? items.length,
            followersCount: user.edge_followed_by?.count,
            followingCount: user.edge_follow?.count
          };

          const pageInfo = timeline?.page_info;
          return {
            ok: true,
            provider: this.name,
            profile: profileInfo,
            items,
            pagination: {
              hasMore: !!pageInfo?.has_next_page,
              nextCursor: pageInfo?.end_cursor,
              totalLoaded: items.length
            }
          };
        }
      } catch {
        // Skip unparseable JSON blocks
      }
    }

    return null;
  }

  private findUserNodeInObject(obj: any, targetUsername: string): any {
    if (!obj || typeof obj !== 'object') return null;

    const cleanTarget = targetUsername.toLowerCase().trim();

    // Check if this object represents the target user with timeline media
    if (obj.edge_owner_to_timeline_media) {
      const nodeUsername = typeof obj.username === 'string' ? obj.username.toLowerCase().trim() : '';
      if (!nodeUsername || nodeUsername === cleanTarget) {
        return obj;
      }
    }

    // Check if object matches target user with profile details
    if (obj.username && typeof obj.username === 'string' && obj.username.toLowerCase().trim() === cleanTarget) {
      if (obj.profile_pic_url || obj.edge_owner_to_timeline_media || obj.is_private !== undefined) {
        return obj;
      }
    }

    for (const val of Object.values(obj)) {
      const found = this.findUserNodeInObject(val, targetUsername);
      if (found) return found;
    }
    return null;
  }
}
