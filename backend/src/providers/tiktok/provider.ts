import {
  IMediaProvider,
  PlatformId,
  ProviderCapabilities,
  ResolveOptions,
  ResolveResult,
  ResolveFailure
} from '../types.js';
import {
  isAllowedTikTokHost,
  TikTokUrlParser,
  tiktokUrlParser
} from './urlParser.js';
import { TikTokOEmbedClient, tiktokOEmbedClient } from './oembedClient.js';
import { TikTokMetadataNormalizer, tiktokMetadataNormalizer } from './normalizer.js';
import { mapTikTokError } from './errorMapper.js';

export interface TikTokMediaProviderDependencies {
  urlParser?: TikTokUrlParser;
  oembedClient?: TikTokOEmbedClient;
  normalizer?: TikTokMetadataNormalizer;
}

export class TikTokMediaProvider implements IMediaProvider {
  readonly id = 'tiktok';
  readonly name = 'TikTok Media Provider';
  readonly platformId: PlatformId = 'tiktok';

  private readonly urlParser: TikTokUrlParser;
  private readonly oembedClient: TikTokOEmbedClient;
  private readonly normalizer: TikTokMetadataNormalizer;

  constructor(deps?: TikTokMediaProviderDependencies) {
    this.urlParser = deps?.urlParser || tiktokUrlParser;
    this.oembedClient = deps?.oembedClient || tiktokOEmbedClient;
    this.normalizer = deps?.normalizer || tiktokMetadataNormalizer;
  }

  getCapabilities(): ProviderCapabilities {
    return {
      supportsPreview: true,
      supportsMetadata: true,
      supportsOriginalDownload: false, // Strict non-circumvention: no stream ripping or watermark stripping
      supportsCarousel: false,
      requiresAuthentication: false,
      requiresConfiguration: false,
      supportsDirectDownload: false,
      downloadDisclaimer:
        'TikTok video downloads are not supported. Official player preview, cover thumbnails, and metadata export are available.'
    };
  }

  getAllowedDownloadHosts(): Array<string | RegExp> {
    return [
      /^[a-zA-Z0-9.-]+\.tiktokcdn\.com$/,
      /^[a-zA-Z0-9.-]+\.tiktokcdn-us\.com$/,
      /^[a-zA-Z0-9.-]+\.byteoversea\.com$/,
      /^[a-zA-Z0-9.-]+\.muscdn\.com$/
    ];
  }

  canResolve(url: string): boolean {
    if (!url || typeof url !== 'string') return false;
    try {
      const withProtocol = url.startsWith('http://') || url.startsWith('https://') ? url : `https://${url}`;
      const parsed = new URL(withProtocol);
      if (!isAllowedTikTokHost(parsed.hostname)) {
        return false;
      }
      if (this.urlParser.isShortLink(parsed)) {
        return true;
      }
      return this.urlParser.parseVideoUrl(parsed) !== null;
    } catch {
      return false;
    }
  }

  async resolve(url: string, shortcode: string, options?: ResolveOptions): Promise<ResolveResult> {
    let videoId: string;
    let canonicalUrl: string;

    try {
      const withProtocol = url.startsWith('http://') || url.startsWith('https://') ? url : `https://${url}`;
      const parsed = new URL(withProtocol);

      if (this.urlParser.isShortLink(parsed)) {
        const resolved = await this.urlParser.resolveShortLink(url, { signal: options?.signal });
        videoId = resolved.videoId;
        canonicalUrl = resolved.canonicalUrl;
      } else {
        const parsedVideo = this.urlParser.parseVideoUrl(parsed);
        if (!parsedVideo) {
          return {
            ok: false,
            status: 'invalid_url',
            provider: this.id,
            shortcode,
            error: {
              code: 'INVALID_TIKTOK_ID',
              message:
                'The provided URL is not a recognized TikTok video URL. Expected format: https://www.tiktok.com/@username/video/{id}'
            }
          };
        }
        videoId = parsedVideo.videoId;
        canonicalUrl = parsedVideo.canonicalUrl;
      }
    } catch (urlErr: any) {
      const classified = mapTikTokError(urlErr);
      return {
        ok: false,
        status:
          urlErr?.code === 'SSRF_BLOCKED' || urlErr?.code === 'TIKTOK_REDIRECT_REJECTED'
            ? 'invalid_url'
            : 'provider_error',
        provider: this.id,
        shortcode,
        error: classified
      };
    }

    try {
      const oembed = await this.oembedClient.getVideoMetadata(canonicalUrl, videoId, {
        signal: options?.signal
      });

      const normalized = this.normalizer.normalize({
        videoId,
        canonicalUrl,
        oembed
      });

      return this.normalizer.buildResolveSuccess(normalized);
    } catch (oembedErr: any) {
      const classified = mapTikTokError(oembedErr, oembedErr?.statusCode);
      let status: ResolveFailure['status'] = 'provider_error';
      if (classified.code === 'VIDEO_NOT_FOUND') {
        status = 'invalid_url';
      } else if (classified.code === 'TIKTOK_RATE_LIMITED') {
        status = 'rate_limited';
      } else if (classified.code === 'TIKTOK_OEMBED_DISABLED') {
        status = 'configuration_required';
      }

      return {
        ok: false,
        status,
        provider: this.id,
        shortcode: videoId || shortcode,
        error: classified
      };
    }
  }
}

export const tiktokMediaProvider = new TikTokMediaProvider();
