import { ErrorCode } from '../../utils/errors.js';

export interface MappedRedGifsError {
  code: ErrorCode;
  message: string;
  retryAfterSeconds?: number;
}

export function mapRedGifsError(err: any): MappedRedGifsError {
  const code = err?.code as ErrorCode | undefined;
  const retryAfterSeconds = typeof err?.retryAfterSeconds === 'number' ? err.retryAfterSeconds : undefined;

  switch (code) {
    case 'INVALID_REDGIFS_ID':
    case 'UNSUPPORTED_URL':
      return {
        code: 'INVALID_REDGIFS_ID',
        message: 'Invalid RedGIFs URL. Please provide a direct link such as https://www.redgifs.com/watch/<id>.'
      };
    case 'POST_NOT_FOUND':
    case 'NOT_FOUND':
      return {
        code: 'POST_NOT_FOUND',
        message: 'The requested RedGIFs video or GIF could not be found or has been removed.'
      };
    case 'CONTENT_PRIVATE':
      return {
        code: 'CONTENT_PRIVATE',
        message: 'Access to this RedGIFs item is restricted by upstream permissions.'
      };
    case 'REDGIFS_RATE_LIMITED':
    case 'RATE_LIMITED':
    case 'UPSTREAM_RATE_LIMITED':
      return {
        code: 'REDGIFS_RATE_LIMITED',
        message: 'RedGIFs rate limit encountered. Please wait a moment and try again.',
        retryAfterSeconds
      };
    case 'REDGIFS_TIMEOUT':
    case 'TIMEOUT':
      return {
        code: 'REDGIFS_TIMEOUT',
        message: 'The request to RedGIFs timed out. Please try again.'
      };
    case 'SSRF_BLOCKED':
      return {
        code: 'SSRF_BLOCKED',
        message: 'Security validation blocked an unsafe RedGIFs destination URL.'
      };
    case 'REDGIFS_INVALID_RESPONSE':
      return {
        code: 'REDGIFS_INVALID_RESPONSE',
        message: 'RedGIFs returned an unexpected or incomplete media payload.'
      };
    case 'REDGIFS_UNAVAILABLE':
    default:
      return {
        code: 'REDGIFS_UNAVAILABLE',
        message: err?.message?.replace(/^[A-Z0-9_]+:\s*/, '') || 'Unable to retrieve media from RedGIFs right now.'
      };
  }
}
