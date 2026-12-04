export const EXACT_ALLOWED_REDGIFS_WEB_HOSTS = new Set([
  'redgifs.com',
  'www.redgifs.com',
  'v3.redgifs.com',
  'gifdeliverynetwork.com',
  'www.gifdeliverynetwork.com'
]);

export const REDGIFS_CDN_HOST_REGEX = /^(media|thumbs\d*|files|cdn\d*|userpic)\.redgifs\.com$/;
export const REDGIFS_ID_REGEX = /^[a-zA-Z0-9_-]{3,80}$/;

export const RESERVED_REDGIFS_PATHS = new Set([
  'watch',
  'ifr',
  'i',
  'gifs',
  'users',
  'browse',
  'explore',
  'niches',
  'tags',
  'creators',
  'search',
  'login',
  'signup',
  'register',
  'settings',
  'privacy',
  'terms',
  'dmca',
  'about',
  'support',
  'about-us'
]);

export function isAllowedRedGifsWebHost(hostname: string): boolean {
  const clean = hostname.toLowerCase().replace(/\.+$/, '');
  return EXACT_ALLOWED_REDGIFS_WEB_HOSTS.has(clean);
}

export function isRedGifsCdnDownloadHost(hostname: string): boolean {
  const clean = hostname.toLowerCase().replace(/\.+$/, '');
  return REDGIFS_CDN_HOST_REGEX.test(clean);
}

export function isAllowedRedGifsInputHost(hostname: string): boolean {
  return isAllowedRedGifsWebHost(hostname) || isRedGifsCdnDownloadHost(hostname);
}

export interface ParsedRedGifsUrl {
  gifId: string;
  canonicalUrl: string;
}

export class RedGifsUrlParser {
  parseGifUrl(parsedUrl: URL): ParsedRedGifsUrl | null {
    if (parsedUrl.protocol !== 'https:') return null;
    if (parsedUrl.username || parsedUrl.password) return null;
    if (parsedUrl.port && parsedUrl.port !== '443') return null;

    const hostname = parsedUrl.hostname.toLowerCase().replace(/\.+$/, '');
    const cleanPath = parsedUrl.pathname.replace(/\/+$/, '') || '/';

    if (isRedGifsCdnDownloadHost(hostname)) {
      const filePart = cleanPath.split('/').filter(Boolean).pop() || '';
      const stripped = filePart
        .replace(/\.(mp4|gif|jpg|jpeg|png|webp)$/i, '')
        .replace(/-(mobile|silent|large|poster|thumb)$/i, '');
      if (!stripped || !REDGIFS_ID_REGEX.test(stripped)) {
        return null;
      }
      const gifId = stripped.toLowerCase();
      return {
        gifId,
        canonicalUrl: `https://www.redgifs.com/watch/${gifId}`
      };
    }

    if (!isAllowedRedGifsWebHost(hostname)) {
      return null;
    }

    if (hostname === 'gifdeliverynetwork.com' || hostname === 'www.gifdeliverynetwork.com') {
      const slug = cleanPath.replace(/^\/+/, '');
      if (!slug || slug.includes('/') || !REDGIFS_ID_REGEX.test(slug) || RESERVED_REDGIFS_PATHS.has(slug.toLowerCase())) {
        return null;
      }
      const gifId = slug.toLowerCase();
      return {
        gifId,
        canonicalUrl: `https://www.redgifs.com/watch/${gifId}`
      };
    }

    const match = cleanPath.match(/^\/(?:watch|ifr|i|gifs\/detail)\/([a-zA-Z0-9_-]+)(?:\/.*)?$/);
    if (!match) {
      return null;
    }

    const rawId = match[1];
    if (!REDGIFS_ID_REGEX.test(rawId)) {
      return null;
    }

    const gifId = rawId.toLowerCase();
    return {
      gifId,
      canonicalUrl: `https://www.redgifs.com/watch/${gifId}`
    };
  }
}

export const redGifsUrlParser = new RedGifsUrlParser();
