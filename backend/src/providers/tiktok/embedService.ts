import { TIKTOK_VIDEO_ID_REGEX } from './urlParser.js';

export const APPROVED_TIKTOK_EMBED_HOST = 'www.tiktok.com';
export const TIKTOK_REQUIRED_IFRAME_SANDBOX = 'allow-scripts allow-same-origin allow-popups allow-presentation';

export interface ValidatedTikTokEmbed {
  embedUrl: string;
  isEmbeddable?: boolean;
  embeddingAllowed?: boolean;
  embedStatus: 'allowed' | 'disabled' | 'unknown';
  requiredSandbox: string;
}

export class TikTokEmbedService {
  /**
   * Constructs the canonical TikTok Player v1 embed URL for a verified video ID.
   */
  buildEmbedUrl(videoId: string): string {
    if (!TIKTOK_VIDEO_ID_REGEX.test(videoId)) {
      throw new Error(`INVALID_TIKTOK_ID: Cannot build embed URL for invalid video ID '${videoId}'`);
    }
    return `https://${APPROVED_TIKTOK_EMBED_HOST}/player/v1/${videoId}`;
  }

  /**
   * Validates that an embed URL strictly points to TikTok's official player/embed endpoints.
   */
  validateEmbedUrl(urlStr: string, expectedVideoId?: string): boolean {
    if (!urlStr || typeof urlStr !== 'string') {
      return false;
    }

    let parsed: URL;
    try {
      parsed = new URL(urlStr);
    } catch {
      return false;
    }

    if (parsed.protocol !== 'https:') {
      return false;
    }

    const hostname = parsed.hostname.toLowerCase().replace(/\.+$/, '');
    if (hostname !== APPROVED_TIKTOK_EMBED_HOST && hostname !== 'tiktok.com') {
      return false;
    }

    const match = parsed.pathname.match(/^\/(?:player\/v1|embed\/v2)\/(\d+)$/);
    if (!match) {
      return false;
    }

    const videoId = match[1];
    if (!TIKTOK_VIDEO_ID_REGEX.test(videoId)) {
      return false;
    }

    if (expectedVideoId && videoId !== expectedVideoId) {
      return false;
    }

    return true;
  }

  resolveEmbedUrl(html?: string | null, videoId?: string): ValidatedTikTokEmbed {
    if (videoId && !TIKTOK_VIDEO_ID_REGEX.test(videoId)) {
      throw new Error(`INVALID_TIKTOK_ID: Invalid TikTok video ID '${videoId}'`);
    }

    let extractedUrl: string | null = null;
    if (html && typeof html === 'string') {
      const match = html.match(/<iframe\s+[^>]*src=["']([^"']+)["']/i);
      if (match?.[1]) {
        const candidate = match[1].replace(/&amp;/g, '&');
        if (this.validateEmbedUrl(candidate, videoId)) {
          extractedUrl = videoId ? this.buildEmbedUrl(videoId) : candidate;
        }
      }
    }

    return {
      embedUrl: extractedUrl || (videoId ? this.buildEmbedUrl(videoId) : ''),
      embedStatus: 'unknown',
      isEmbeddable: undefined,
      embeddingAllowed: undefined,
      requiredSandbox: TIKTOK_REQUIRED_IFRAME_SANDBOX
    };
  }
}

export const tiktokEmbedService = new TikTokEmbedService();
