export interface PinterestThumbnailItem {
  resolution: string;
  url: string;
  width?: number;
  height?: number;
  verified?: boolean;
}

export interface PinterestResolvedData {
  pinId: string;
  canonicalUrl: string;
  title: string;
  author?: string;
  authorUrl?: string;
  description?: string;
  embedUrl?: string;
  isEmbeddable?: boolean;
  embeddingAllowed?: boolean;
  embedStatus: 'allowed' | 'disabled' | 'unknown';
  metadataCapability: 'BASIC_METADATA' | 'EMBED_ONLY' | 'UNAVAILABLE';
  metadataFetchedAt: string;
  metadataExpiresAt: string;
  thumbnails: PinterestThumbnailItem[];
  isExpired?: boolean;
}

export interface PinterestWorkspaceRecord {
  id: string;
  url: string;
  canonicalUrl: string;
  pinId: string;
  data: PinterestResolvedData;
  notes?: string;
  tags?: string[];
  collections?: string[];
  createdAt: number;
  updatedAt: number;
}

export type PinterestResolutionStatus =
  | 'idle'
  | 'validating'
  | 'resolving'
  | 'resolved'
  | 'failed'
  | 'cancelled';

export interface PinterestResolutionError {
  code: string;
  message: string;
  retryAfterSeconds?: number;
}
