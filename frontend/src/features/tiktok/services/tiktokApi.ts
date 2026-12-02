import { TikTokResolvedData, TikTokResolutionError } from '../types.js';
import { calculateMetadataExpiration } from '../../../utils/retention.js';

export interface ResolveTikTokResult {
  ok: boolean;
  data?: TikTokResolvedData;
  error?: TikTokResolutionError;
}

export function mapTikTokBackendError(code: string, rawMessage?: string): string {
  switch (code) {
    case 'INVALID_TIKTOK_ID':
    case 'UNSUPPORTED_URL':
      return (
        rawMessage ||
        'Please enter a direct public TikTok video URL (tiktok.com/@user/video/..., vm.tiktok.com/..., or /t/...).'
      );
    case 'VIDEO_NOT_FOUND':
    case 'POST_NOT_FOUND':
      return 'The requested TikTok video could not be found. It may be private or deleted.';
    case 'TIKTOK_REDIRECT_REJECTED':
    case 'SSRF_BLOCKED':
      return 'This TikTok shortlink could not be safely verified or redirected to an unsupported destination.';
    case 'TIKTOK_RATE_LIMITED':
    case 'RATE_LIMITED':
    case 'UPSTREAM_RATE_LIMITED':
    case 'LOCAL_RATE_LIMITED':
      return 'TikTok request limit reached. Please wait a moment before trying again.';
    case 'TIKTOK_OEMBED_DISABLED':
      return 'TikTok oEmbed discovery is currently disabled on the server.';
    case 'TIKTOK_TIMEOUT':
    case 'TIMEOUT':
      return 'The request to TikTok took too long to complete. Please try again.';
    case 'TIKTOK_UNAVAILABLE':
    case 'PAGE_FETCH_FAILED':
    case 'NETWORK_ERROR':
      return 'Unable to reach TikTok services from this network right now.';
    default:
      return rawMessage || 'Failed to retrieve public video metadata from TikTok.';
  }
}

export async function resolveTikTokVideo(
  url: string,
  options?: { signal?: AbortSignal; apiBaseUrl?: string }
): Promise<ResolveTikTokResult> {
  const baseUrl = (options?.apiBaseUrl !== undefined
    ? options.apiBaseUrl
    : (import.meta.env.VITE_API_BASE_URL || import.meta.env.VITE_API_URL || '')
  ).replace(/\/+$/, '');

  try {
    const response = await fetch(`${baseUrl}/api/resolve`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ url }),
      signal: options?.signal
    });

    const json = await response.json().catch(() => null);

    if (!response.ok || !json || !json.ok) {
      const code = json?.error?.code || (response.status === 429 ? 'TIKTOK_RATE_LIMITED' : 'PROVIDER_ERROR');
      const message = mapTikTokBackendError(code, json?.error?.message);
      const retryAfterSeconds = json?.error?.retryAfterSeconds;

      return {
        ok: false,
        error: {
          code,
          message,
          retryAfterSeconds
        }
      };
    }

    const videoId = String(json.contentId || json.shortcode || '');
    const canonicalUrl = json.canonicalUrl || url;

    const rawThumbnails: any[] = json.preview?.thumbnails || json.thumbnails || [];
    const thumbnails = rawThumbnails.map((t) => ({
      resolution: t.resolution || 'cover',
      url: t.url,
      width: t.width,
      height: t.height,
      verified: t.verified === true
    }));

    if (thumbnails.length === 0 && json.preview?.thumbnailUrl) {
      thumbnails.push({
        resolution: 'cover',
        url: json.preview.thumbnailUrl,
        width: json.preview.thumbnailWidth,
        height: json.preview.thumbnailHeight,
        verified: false
      });
    }

    const fallbackTimestamps = calculateMetadataExpiration();

    return {
      ok: true,
      data: {
        videoId,
        canonicalUrl,
        title: json.title || json.preview?.title || `TikTok Video ${videoId}`,
        author: json.author || json.preview?.authorName,
        authorUrl: json.authorUrl || json.preview?.authorUrl,
        embedUrl: json.embedUrl || json.preview?.embedUrl,
        isEmbeddable: json.isEmbeddable ?? json.preview?.isEmbeddable,
        embeddingAllowed: json.embeddingAllowed ?? json.preview?.embeddingAllowed,
        embedStatus: json.embedStatus || json.preview?.embedStatus || 'unknown',
        metadataCapability: json.metadataCapability || json.preview?.metadataCapability || 'BASIC_METADATA',
        metadataFetchedAt: json.metadataFetchedAt || fallbackTimestamps.metadataFetchedAt,
        metadataExpiresAt: json.metadataExpiresAt || fallbackTimestamps.metadataExpiresAt,
        thumbnails,
        isExpired: false
      }
    };
  } catch (err: unknown) {
    if ((err as { name?: string })?.name === 'AbortError') {
      return {
        ok: false,
        error: {
          code: 'CANCELLED',
          message: 'Resolution request was cancelled.'
        }
      };
    }

    return {
      ok: false,
      error: {
        code: 'NETWORK_ERROR',
        message: 'Network error while connecting to Snapora backend.'
      }
    };
  }
}
