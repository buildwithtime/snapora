import { PinterestResolvedData, PinterestResolutionError } from '../types.js';
import { calculateMetadataExpiration } from '../../../utils/retention.js';

export interface ResolvePinterestResult {
  ok: boolean;
  data?: PinterestResolvedData;
  error?: PinterestResolutionError;
}

export function mapPinterestBackendError(code: string, rawMessage?: string): string {
  switch (code) {
    case 'INVALID_PIN_ID':
    case 'UNSUPPORTED_URL':
      return (
        rawMessage ||
        'Please enter a direct public Pinterest Pin URL (pinterest.com/pin/...) or pin.it shortlink. Boards and profiles are unsupported.'
      );
    case 'PIN_NOT_FOUND':
    case 'POST_NOT_FOUND':
      return 'The requested Pinterest Pin could not be found. It may be private or deleted.';
    case 'PINTEREST_REDIRECT_REJECTED':
    case 'SSRF_BLOCKED':
      return 'This Pinterest shortlink could not be safely verified or redirected to an unsupported destination.';
    case 'PINTEREST_RATE_LIMITED':
    case 'RATE_LIMITED':
    case 'UPSTREAM_RATE_LIMITED':
    case 'LOCAL_RATE_LIMITED':
      return 'Pinterest request limit reached. Please wait a moment before trying again.';
    case 'PINTEREST_OEMBED_DISABLED':
      return 'Pinterest oEmbed discovery is currently disabled on the server.';
    case 'PINTEREST_TIMEOUT':
    case 'TIMEOUT':
      return 'The request to Pinterest took too long to complete. Please try again.';
    case 'PINTEREST_UNAVAILABLE':
    case 'PAGE_FETCH_FAILED':
    case 'NETWORK_ERROR':
      return 'Unable to reach Pinterest upstream services right now. Please try again shortly.';
    default:
      return rawMessage || 'Failed to retrieve public Pin metadata from Pinterest.';
  }
}

export async function resolvePinterestPin(
  url: string,
  options?: { signal?: AbortSignal; apiBaseUrl?: string }
): Promise<ResolvePinterestResult> {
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
      const code = json?.error?.code || (response.status === 429 ? 'PINTEREST_RATE_LIMITED' : 'PROVIDER_ERROR');
      const message = mapPinterestBackendError(code, json?.error?.message);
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

    const pinId = String(json.contentId || json.shortcode || '');
    const canonicalUrl = json.canonicalUrl || (pinId ? `https://www.pinterest.com/pin/${pinId}/` : url);

    const rawThumbnails: any[] = json.preview?.thumbnails || json.thumbnails || [];
    const thumbnails = rawThumbnails.map((t) => ({
      resolution: t.resolution || '236x',
      url: t.url,
      width: t.width,
      height: t.height,
      verified: t.verified === true
    }));

    if (thumbnails.length === 0 && Array.isArray(json.media)) {
      json.media.forEach((m: any) => {
        if (m.thumbnailUrl || m.url) {
          thumbnails.push({
            resolution: m.resolution || '236x',
            url: m.thumbnailUrl || m.url,
            width: m.width,
            height: m.height,
            verified: false
          });
        }
      });
    }

    if (thumbnails.length === 0 && json.preview?.thumbnailUrl) {
      thumbnails.push({
        resolution: '236x',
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
        pinId,
        canonicalUrl,
        title: json.title || json.preview?.title || `Pinterest Pin ${pinId}`,
        author: json.author || json.preview?.authorName,
        authorUrl: json.authorUrl || json.preview?.authorUrl,
        description: json.description,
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
