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
  embedUrl?: string;
  isEmbeddable?: boolean;
  embeddingAllowed?: boolean;
  embedStatus: 'allowed' | 'disabled' | 'unknown';
  metadataCapability: 'BASIC_METADATA' | 'EMBED_ONLY' | 'UNAVAILABLE';
  metadataFetchedAt: string;
  metadataExpiresAt: string;
  thumbnails: TikTokThumbnailItem[];
  isExpired?: boolean;
}

export interface TikTokWorkspaceRecord {
  id: string;
  url: string;
  canonicalUrl: string;
  videoId: string;
  data: TikTokResolvedData;
  notes?: string;
  tags?: string[];
  collections?: string[];
  createdAt: number;
  updatedAt: number;
}

export type TikTokResolutionStatus =
  | 'idle'
  | 'validating'
  | 'resolving'
  | 'resolved'
  | 'failed'
  | 'cancelled';

export interface TikTokResolutionError {
  code: string;
  message: string;
  retryAfterSeconds?: number;
}
