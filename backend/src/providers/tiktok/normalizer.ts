import { TikTokOEmbedResponse, TikTokResolvedData, TikTokThumbnailItem } from './types.js';
import { ResolveSuccess, MediaItem } from '../types.js';
import { calculateTikTokRetention } from './retention.js';
import { tiktokEmbedService } from './embedService.js';
import { isTikTokCdnDownloadHost } from './urlParser.js';

export interface TikTokNormalizerInput {
  videoId: string;
  canonicalUrl: string;
  oembed?: TikTokOEmbedResponse;
  fetchedAt?: Date;
}

export class TikTokMetadataNormalizer {
  normalize(input: TikTokNormalizerInput): TikTokResolvedData {
    const { fetchedAt, expiresAt } = calculateTikTokRetention(input.fetchedAt);
    const { videoId, canonicalUrl, oembed } = input;

    const embedInfo = tiktokEmbedService.resolveEmbedUrl(oembed?.html, videoId);
    const rawTitle = oembed?.title?.trim();
    const title = rawTitle && rawTitle.length > 0 ? rawTitle : `TikTok Video ${videoId}`;
    const author = oembed?.author_name?.trim() || undefined;
    const authorUrl = oembed?.author_url?.trim() || undefined;

    const thumbnails: TikTokThumbnailItem[] = [];
    if (oembed?.thumbnail_url && typeof oembed.thumbnail_url === 'string') {
      try {
        const parsedThumb = new URL(oembed.thumbnail_url);
        if (parsedThumb.protocol === 'https:' && isTikTokCdnDownloadHost(parsedThumb.hostname)) {
          thumbnails.push({
            resolution: 'cover',
            url: oembed.thumbnail_url,
            width: typeof oembed.thumbnail_width === 'number' ? oembed.thumbnail_width : undefined,
            height: typeof oembed.thumbnail_height === 'number' ? oembed.thumbnail_height : undefined,
            verified: false
          });
        }
      } catch {
        // Ignore invalid thumbnail URL
      }
    }

    const metadataCapability =
      oembed?.title || oembed?.author_name || thumbnails.length > 0 ? 'BASIC_METADATA' : 'EMBED_ONLY';

    return {
      videoId,
      canonicalUrl,
      title,
      author,
      authorUrl,
      embedUrl: embedInfo.embedUrl,
      embedStatus: embedInfo.embedStatus,
      isEmbeddable: embedInfo.isEmbeddable,
      embeddingAllowed: embedInfo.embeddingAllowed,
      metadataCapability,
      metadataFetchedAt: fetchedAt,
      metadataExpiresAt: expiresAt,
      thumbnails
    };
  }

  buildResolveSuccess(normalized: TikTokResolvedData): ResolveSuccess {
    const primaryThumb = normalized.thumbnails[0];

    const media: MediaItem[] = normalized.thumbnails.map((t) => ({
      id: `${normalized.videoId}_${t.resolution}`,
      postId: normalized.videoId,
      platform: 'tiktok',
      type: 'image',
      url: t.url,
      previewUrl: t.url,
      thumbnailUrl: t.url,
      width: t.width,
      height: t.height,
      filename: `tiktok_${normalized.videoId}_${t.resolution}.jpg`,
      provider: 'tiktok',
      downloadable: false,
      resolutionStatus: 'live_metadata_retrieved'
    }));

    return {
      ok: true,
      status: 'live_metadata_retrieved',
      provider: 'tiktok',
      platform: 'tiktok',
      shortcode: normalized.videoId,
      contentId: normalized.videoId,
      canonicalUrl: normalized.canonicalUrl,
      title: normalized.title,
      author: normalized.author,
      authorUrl: normalized.authorUrl,
      embedUrl: normalized.embedUrl,
      isEmbeddable: normalized.isEmbeddable,
      embeddingAllowed: normalized.embeddingAllowed,
      embedStatus: normalized.embedStatus,
      metadataCapability: normalized.metadataCapability,
      metadataFetchedAt: normalized.metadataFetchedAt,
      metadataExpiresAt: normalized.metadataExpiresAt,
      downloadAvailable: false,
      disclaimer:
        'TikTok video downloads are not supported. Official player preview, cover thumbnails, and metadata export are available.',
      preview: {
        type: 'thumbnail',
        title: normalized.title,
        authorName: normalized.author,
        authorUrl: normalized.authorUrl,
        thumbnailUrl: primaryThumb?.url,
        thumbnailWidth: primaryThumb?.width,
        thumbnailHeight: primaryThumb?.height,
        providerName: 'TikTok',
        embedUrl: normalized.embedUrl,
        isEmbeddable: normalized.isEmbeddable,
        embeddingAllowed: normalized.embeddingAllowed,
        embedStatus: normalized.embedStatus,
        metadataCapability: normalized.metadataCapability,
        metadataFetchedAt: normalized.metadataFetchedAt,
        metadataExpiresAt: normalized.metadataExpiresAt,
        thumbnails: normalized.thumbnails
      },
      media
    };
  }
}

export const tiktokMetadataNormalizer = new TikTokMetadataNormalizer();
