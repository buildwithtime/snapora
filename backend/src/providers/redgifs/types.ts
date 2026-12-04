export interface RedGifsUrls {
  hd?: string;
  sd?: string;
  silent?: string;
  gif?: string;
  poster?: string;
  thumbnail?: string;
  vthumbnail?: string;
  [key: string]: string | undefined;
}

export interface RedGifsGifPayload {
  id: string;
  userName?: string;
  width?: number;
  height?: number;
  duration?: number;
  hasAudio?: boolean;
  tags?: string[];
  description?: string | null;
  type?: number;
  urls: RedGifsUrls;
  createDate?: number;
}

export interface RedGifsApiResponse {
  gif?: RedGifsGifPayload;
  user?: {
    username?: string;
    name?: string;
    url?: string;
  };
  error?: {
    code?: string;
    description?: string;
    message?: string;
  };
}

export interface RedGifsTempToken {
  token: string;
  fetchedAtMs: number;
  expiresAtMs: number;
}
