import { MediaItem, MediaResolutionOption, ResolveSuccess } from '../types.js';
import { RedGifsGifPayload } from './types.js';
import { isRedGifsCdnDownloadHost } from './urlParser.js';

function isValidRedGifsCdnUrl(rawUrl?: string): rawUrl is string {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'https:' && isRedGifsCdnDownloadHost(parsed.hostname);
  } catch {
    return false;
  }
}

function inferTypeFromUrl(url: string, quality: string): 'image' | 'video' {
  const clean = url.split('?')[0].toLowerCase();
  if (clean.endsWith('.jpg') || clean.endsWith('.jpeg') || clean.endsWith('.png') || clean.endsWith('.webp') || clean.endsWith('.gif')) {
    return 'image';
  }
  if (quality === 'gif' || quality === 'poster' || quality === 'thumbnail') {
    return 'image';
  }
  return 'video';
}

function inferExtensionFromUrl(url: string, type: 'image' | 'video', quality: string): string {
  const clean = url.split('?')[0].toLowerCase();
  if (clean.endsWith('.mp4')) return 'mp4';
  if (clean.endsWith('.webm')) return 'mp4';
  if (clean.endsWith('.gif')) return 'gif';
  if (clean.endsWith('.png')) return 'png';
  if (clean.endsWith('.webp')) return 'webp';
  if (clean.endsWith('.jpg') || clean.endsWith('.jpeg')) return 'jpg';
  if (quality === 'gif') return 'gif';
  return type === 'video' ? 'mp4' : 'jpg';
}

export function buildRedGifsResolutions(gif: RedGifsGifPayload, gifId: string, authorPrefix: string): MediaResolutionOption[] {
  const candidates: Array<{ quality: string; url?: string; label: string; width?: number; height?: number }> = [
    {
      quality: 'hd',
      url: gif.urls.hd,
      label: gif.width && gif.height ? `HD Best (${gif.width}×${gif.height})` : 'HD Best Quality',
      width: gif.width,
      height: gif.height
    },
    {
      quality: 'sd',
      url: gif.urls.sd,
      label: 'SD Mobile'
    },
    {
      quality: 'silent',
      url: gif.urls.silent,
      label: 'Silent HD'
    },
    {
      quality: 'gif',
      url: gif.urls.gif,
      label: 'Animated GIF'
    },
    {
      quality: 'poster',
      url: gif.urls.poster || gif.urls.thumbnail,
      label: 'Cover Image'
    }
  ];

  const options: MediaResolutionOption[] = [];
  const seenUrls = new Set<string>();

  for (const entry of candidates) {
    if (!isValidRedGifsCdnUrl(entry.url) || seenUrls.has(entry.url)) {
      continue;
    }
    seenUrls.add(entry.url);

    const type = inferTypeFromUrl(entry.url, entry.quality);
    const ext = inferExtensionFromUrl(entry.url, type, entry.quality);
    const suffix = entry.quality === 'hd' ? '' : `_${entry.quality}`;

    options.push({
      quality: entry.quality,
      label: entry.label,
      url: entry.url,
      type,
      filename: `${authorPrefix}_${gifId}${suffix}.${ext}`,
      width: entry.width,
      height: entry.height,
      isDefault: options.length === 0 // Best available (HD prioritized first) is default
    });
  }

  return options;
}

export class RedGifsMetadataNormalizer {
  buildResolveSuccess(gifId: string, canonicalUrl: string, gif: RedGifsGifPayload): ResolveSuccess {
    const author = gif.userName?.trim() || undefined;
    const authorPrefix = (author || 'redgifs').replace(/[^a-zA-Z0-9._-]/g, '_');
    const resolutions = buildRedGifsResolutions(gif, gifId, authorPrefix);
    const primary = resolutions[0];
    const thumbUrl = isValidRedGifsCdnUrl(gif.urls.poster)
      ? gif.urls.poster
      : isValidRedGifsCdnUrl(gif.urls.thumbnail)
      ? gif.urls.thumbnail
      : undefined;

    const tags = Array.isArray(gif.tags) ? gif.tags.filter((t) => typeof t === 'string' && t.trim().length > 0).slice(0, 8) : [];
    const title = gif.description?.trim() || (tags.length > 0 ? tags.slice(0, 4).join(' · ') : `RedGIFs Clip ${gifId}`);
    const takenAt = typeof gif.createDate === 'number' && gif.createDate > 0 ? gif.createDate : undefined;

    const media: MediaItem[] = primary
      ? [
          {
            id: `${gifId}_best`,
            postId: gifId,
            platform: 'redgifs',
            type: primary.type,
            url: primary.url,
            previewUrl: thumbUrl || (primary.type === 'image' ? primary.url : undefined),
            thumbnailUrl: thumbUrl || (primary.type === 'image' ? primary.url : undefined),
            width: primary.width ?? gif.width,
            height: primary.height ?? gif.height,
            filename: primary.filename,
            provider: 'redgifs',
            downloadable: true,
            resolutionStatus: 'media_download_available',
            resolutions,
            takenAt
          }
        ]
      : [];

    return {
      ok: true,
      status: media.length > 0 ? 'media_download_available' : 'preview_unavailable',
      provider: 'redgifs',
      platform: 'redgifs',
      shortcode: gifId,
      contentId: gifId,
      canonicalUrl,
      title,
      author,
      takenAt,
      downloadAvailable: media.length > 0,
      preview: {
        type: 'thumbnail',
        title,
        authorName: author,
        authorUrl: author ? `https://www.redgifs.com/users/${encodeURIComponent(author)}` : undefined,
        providerName: 'RedGIFs',
        thumbnailUrl: thumbUrl,
        durationSeconds: typeof gif.duration === 'number' ? Math.round(gif.duration) : undefined
      },
      media
    };
  }
}

export const redGifsMetadataNormalizer = new RedGifsMetadataNormalizer();
