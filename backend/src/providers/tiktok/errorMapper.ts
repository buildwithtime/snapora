import { ErrorCode } from '../../utils/errors.js';

export interface MappedTikTokError {
  code: ErrorCode;
  message: string;
  retryAfterSeconds?: number;
}

export function mapTikTokError(err: any, statusCode?: number): MappedTikTokError {
  const code = err?.code;
  const retryAfterSeconds = typeof err?.retryAfterSeconds === 'number' ? err.retryAfterSeconds : undefined;

  if (code === 'INVALID_TIKTOK_ID' || code === 'INVALID_URL' || code === 'UNSUPPORTED_URL') {
    return {
      code: code === 'INVALID_TIKTOK_ID' ? 'INVALID_TIKTOK_ID' : 'UNSUPPORTED_URL',
      message: err?.message || 'Invalid TikTok video URL.'
    };
  }

  if (code === 'SSRF_BLOCKED') {
    return {
      code: 'SSRF_BLOCKED',
      message: err?.message || 'Blocked unsafe destination URL.'
    };
  }

  if (code === 'TIKTOK_REDIRECT_REJECTED') {
    return {
      code: 'TIKTOK_REDIRECT_REJECTED',
      message: err?.message || 'TikTok shortlink redirected to an unsupported destination.'
    };
  }

  if (code === 'TIKTOK_OEMBED_DISABLED') {
    return {
      code: 'TIKTOK_OEMBED_DISABLED',
      message: err?.message || 'TikTok resolution is disabled by server configuration.'
    };
  }

  if (code === 'VIDEO_NOT_FOUND' || statusCode === 404 || statusCode === 400) {
    return {
      code: 'VIDEO_NOT_FOUND',
      message: err?.message || 'TikTok video could not be found or is unavailable.'
    };
  }

  if (code === 'TIKTOK_RATE_LIMITED' || statusCode === 429) {
    return {
      code: 'TIKTOK_RATE_LIMITED',
      message: err?.message || 'TikTok rate limit exceeded. Please try again later.',
      retryAfterSeconds
    };
  }

  if (code === 'TIKTOK_TIMEOUT' || code === 'TIMEOUT') {
    return {
      code: 'TIKTOK_TIMEOUT',
      message: err?.message || 'TikTok request timed out.'
    };
  }

  if (code === 'TIKTOK_INVALID_RESPONSE') {
    return {
      code: 'TIKTOK_INVALID_RESPONSE',
      message: err?.message || 'Received invalid metadata from TikTok.'
    };
  }

  return {
    code: 'TIKTOK_UNAVAILABLE',
    message: err?.message || 'TikTok metadata service is temporarily unavailable.'
  };
}
