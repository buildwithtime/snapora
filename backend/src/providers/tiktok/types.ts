export interface TikTokOEmbedResponse {
  version: string;
  type: 'video' | 'rich';
  title?: string;
  author_name?: string;
  author_url?: string;
  width?: string | number;
  height?: string | number;
  html?: string;
  thumbnail_url?: string;
  thumbnail_width?: number;
  thumbnail_height?: number;
  provider_name?: string;
  provider_url?: string;
  embed_product_id?: string;
  embed_type?: string;
}

export interface TikTokThumbnailItem {
  resolution: string;
  url: string;
  width?: number;
  height?: number;
  verified?: boolean;
}

export interface TikTokResolvedData {
  videoId: string;
  canonicalUrl: string;
  title: string;
  author?: string;
  authorUrl?: string;
  embedUrl: string;
  embedStatus: 'allowed' | 'disabled' | 'unknown';
  isEmbeddable?: boolean;
  embeddingAllowed?: boolean;
  metadataCapability: 'BASIC_METADATA' | 'EMBED_ONLY' | 'UNAVAILABLE';
  metadataFetchedAt: string;
  metadataExpiresAt: string;
  thumbnails: TikTokThumbnailItem[];
}
