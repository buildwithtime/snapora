import { safeHttpsRequest } from '../../utils/ssrfClient.js';
import {
  isAllowedTikTokHost,
  TIKTOK_VIDEO_ID_REGEX,
  TIKTOK_SHORTCODE_REGEX,
  isTikTokCdnDownloadHost
} from '../../utils/platformDetector.js';

export { isAllowedTikTokHost, TIKTOK_VIDEO_ID_REGEX, TIKTOK_SHORTCODE_REGEX, isTikTokCdnDownloadHost };

export function isAllowedTikTokRedirectHost(hostname: string): boolean {
  return isAllowedTikTokHost(hostname);
}

export interface ParsedTikTokResult {
  videoId: string;
  canonicalUrl: string;
  username?: string;
}

export class TikTokUrlParser {
  /**
   * Deterministically parses a TikTok Video ID and canonical URL from a direct TikTok URL.
   */
  parseVideoUrl(url: string | URL): ParsedTikTokResult | null {
    let parsed: URL;
    try {
      parsed = typeof url === 'string' ? new URL(url) : url;
    } catch {
      return null;
    }

    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }

    if (!isAllowedTikTokHost(parsed.hostname)) {
      return null;
    }

    const cleanPath = parsed.pathname.replace(/\/+$/, '') || '/';

    const userVideoMatch = cleanPath.match(/^\/@([a-zA-Z0-9._-]+)\/video\/(\d+)$/);
    if (userVideoMatch) {
      const username = userVideoMatch[1];
      const videoId = userVideoMatch[2];
      if (!TIKTOK_VIDEO_ID_REGEX.test(videoId)) return null;
      return {
        videoId,
        username,
        canonicalUrl: `https://www.tiktok.com/@${username}/video/${videoId}`
      };
    }

    const genericVideoMatch = cleanPath.match(/^\/(?:video|embed\/v2|player\/v1)\/(\d+)$/);
    if (genericVideoMatch) {
      const videoId = genericVideoMatch[1];
      if (!TIKTOK_VIDEO_ID_REGEX.test(videoId)) return null;
      return {
        videoId,
        canonicalUrl: `https://www.tiktok.com/video/${videoId}`
      };
    }

    return null;
  }

  /**
   * Checks whether a TikTok URL is a shortlink requiring SSRF-safe redirect resolution.
   */
  isShortLink(parsed: URL): boolean {
    const cleanHost = parsed.hostname.toLowerCase().replace(/\.+$/, '');
    if (cleanHost === 'vm.tiktok.com' || cleanHost === 'vt.tiktok.com') {
      return true;
    }
    const cleanPath = parsed.pathname.replace(/\/+$/, '') || '/';
    return /^\/t\/[a-zA-Z0-9_-]+$/.test(cleanPath);
  }

  /**
   * Safely resolves a vm.tiktok.com, vt.tiktok.com, or tiktok.com/t/ shortlink to its canonical video URL.
   */
  async resolveShortLink(
    shortUrl: string,
    options?: { timeoutMs?: number; maxRedirects?: number; signal?: AbortSignal }
  ): Promise<ParsedTikTokResult> {
    let parsed: URL;
    try {
      parsed = new URL(shortUrl);
    } catch {
      const err = new Error('INVALID_URL: Malformed short-link URL');
      (err as any).code = 'INVALID_URL';
      throw err;
    }

    if (parsed.protocol !== 'https:') {
      const err = new Error('SSRF_BLOCKED: Only HTTPS destinations are permitted for shortlink resolution');
      (err as any).code = 'SSRF_BLOCKED';
      throw err;
    }

    if (!isAllowedTikTokHost(parsed.hostname) || !this.isShortLink(parsed)) {
      const err = new Error(`INVALID_URL: URL '${shortUrl}' is not a recognized TikTok shortlink`);
      (err as any).code = 'INVALID_URL';
      throw err;
    }

    const safeResponse = await safeHttpsRequest(shortUrl, {
      method: 'HEAD',
      maxRedirects: options?.maxRedirects ?? 5,
      timeoutMs: options?.timeoutMs ?? 10000,
      signal: options?.signal,
      allowedHostsValidator: isAllowedTikTokRedirectHost
    });

    safeResponse.stream.destroy();

    const finalUrl = safeResponse.finalUrl;
    const parsedVideo = this.parseVideoUrl(finalUrl);

    if (!parsedVideo) {
      const err = new Error(`TIKTOK_REDIRECT_REJECTED: Shortlink resolved to non-video URL: '${finalUrl}'`);
      (err as any).code = 'TIKTOK_REDIRECT_REJECTED';
      throw err;
    }

    return parsedVideo;
  }
}

export const tiktokUrlParser = new TikTokUrlParser();
