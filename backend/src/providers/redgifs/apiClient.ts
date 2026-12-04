import { safeHttpsRequest } from '../../utils/ssrfClient.js';
import { parseRetryAfter } from '../../utils/errors.js';
import { config } from '../../config/index.js';
import { RedGifsApiResponse, RedGifsGifPayload, RedGifsTempToken } from './types.js';

export const REDGIFS_API_BASE = 'https://api.redgifs.com/v2';
export const REDGIFS_MAX_RESPONSE_BYTES = 524288; // 512KB
export const REDGIFS_TOKEN_TTL_MS = 8 * 60 * 1000; // Refresh comfortably before ~10m upstream expiry

/**
 * RedGIFs binds temporary tokens to the exact User-Agent string used at
 * /v2/auth/temporary. Keeping one constant User-Agent prevents 401 WrongSender errors.
 */
export const REDGIFS_FIXED_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export interface RedGifsClientOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
}

export class RedGifsApiClient {
  private cachedToken: RedGifsTempToken | null = null;
  private pendingTokenPromise: Promise<string> | null = null;

  clearTokenCache(): void {
    this.cachedToken = null;
    this.pendingTokenPromise = null;
  }

  private async readJsonBody(stream: NodeJS.ReadableStream, maxBytes: number): Promise<string> {
    const chunks: Buffer[] = [];
    let totalBytes = 0;

    for await (const chunk of stream) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.length;
      if (totalBytes > maxBytes) {
        const err = new Error('REDGIFS_INVALID_RESPONSE: Upstream response exceeded maximum size limit');
        (err as any).code = 'REDGIFS_INVALID_RESPONSE';
        throw err;
      }
      chunks.push(buf);
    }

    return Buffer.concat(chunks).toString('utf8');
  }

  async getTemporaryToken(forceRefresh = false, options?: RedGifsClientOptions): Promise<string> {
    const now = Date.now();
    if (!forceRefresh && this.cachedToken && now < this.cachedToken.expiresAtMs) {
      return this.cachedToken.token;
    }

    if (!forceRefresh && this.pendingTokenPromise) {
      return this.pendingTokenPromise;
    }

    const fetchPromise = (async () => {
      const timeoutMs = options?.timeoutMs || config.resolverTimeoutMs || 10000;
      let safeResponse;

      try {
        safeResponse = await safeHttpsRequest(`${REDGIFS_API_BASE}/auth/temporary`, {
          method: 'GET',
          headers: {
            'User-Agent': REDGIFS_FIXED_USER_AGENT,
            Accept: 'application/json',
            Origin: 'https://www.redgifs.com',
            Referer: 'https://www.redgifs.com/'
          },
          timeoutMs,
          signal: options?.signal,
          maxResponseSizeBytes: REDGIFS_MAX_RESPONSE_BYTES,
          allowedHostsValidator: (h) => h === 'api.redgifs.com'
        });
      } catch (netErr: any) {
        if (netErr.code === 'TIMEOUT') {
          const err = new Error(`REDGIFS_TIMEOUT: Auth request to RedGIFs timed out after ${timeoutMs}ms`);
          (err as any).code = 'REDGIFS_TIMEOUT';
          throw err;
        }
        if (netErr.code === 'SSRF_BLOCKED') {
          throw netErr;
        }
        const err = new Error(`REDGIFS_UNAVAILABLE: Unable to reach RedGIFs auth service: ${netErr.message}`);
        (err as any).code = 'REDGIFS_UNAVAILABLE';
        throw err;
      }

      if (safeResponse.statusCode === 429) {
        safeResponse.stream.destroy();
        const retryAfter = parseRetryAfter(safeResponse.headers['retry-after']);
        const err = new Error('REDGIFS_RATE_LIMITED: RedGIFs temporary auth rate limited');
        (err as any).code = 'REDGIFS_RATE_LIMITED';
        if (retryAfter) (err as any).retryAfterSeconds = retryAfter;
        throw err;
      }

      if (safeResponse.statusCode !== 200) {
        safeResponse.stream.destroy();
        const err = new Error(`REDGIFS_UNAVAILABLE: RedGIFs auth returned HTTP ${safeResponse.statusCode}`);
        (err as any).code = 'REDGIFS_UNAVAILABLE';
        throw err;
      }

      const raw = await this.readJsonBody(safeResponse.stream, REDGIFS_MAX_RESPONSE_BYTES);
      let parsed: any;
      try {
        parsed = JSON.parse(raw);
      } catch {
        const err = new Error('REDGIFS_INVALID_RESPONSE: Malformed JSON from RedGIFs temporary auth endpoint');
        (err as any).code = 'REDGIFS_INVALID_RESPONSE';
        throw err;
      }

      const token = parsed?.token;
      if (!token || typeof token !== 'string') {
        const err = new Error('REDGIFS_INVALID_RESPONSE: RedGIFs auth response missing token');
        (err as any).code = 'REDGIFS_INVALID_RESPONSE';
        throw err;
      }

      const fetchedAtMs = Date.now();
      this.cachedToken = {
        token,
        fetchedAtMs,
        expiresAtMs: fetchedAtMs + REDGIFS_TOKEN_TTL_MS
      };
      return token;
    })();

    this.pendingTokenPromise = fetchPromise;
    try {
      return await fetchPromise;
    } finally {
      this.pendingTokenPromise = null;
    }
  }

  async getGifMetadata(gifId: string, options?: RedGifsClientOptions): Promise<RedGifsGifPayload> {
    const cleanId = gifId.trim().toLowerCase();
    let token = await this.getTemporaryToken(false, options);

    for (let attempt = 0; attempt < 2; attempt++) {
      const timeoutMs = options?.timeoutMs || config.resolverTimeoutMs || 10000;
      let safeResponse;

      try {
        safeResponse = await safeHttpsRequest(`${REDGIFS_API_BASE}/gifs/${encodeURIComponent(cleanId)}`, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${token}`,
            'User-Agent': REDGIFS_FIXED_USER_AGENT,
            Accept: 'application/json',
            Origin: 'https://www.redgifs.com',
            Referer: 'https://www.redgifs.com/'
          },
          timeoutMs,
          signal: options?.signal,
          maxResponseSizeBytes: REDGIFS_MAX_RESPONSE_BYTES,
          allowedHostsValidator: (h) => h === 'api.redgifs.com'
        });
      } catch (netErr: any) {
        if (netErr.code === 'TIMEOUT') {
          const err = new Error(`REDGIFS_TIMEOUT: Metadata request timed out after ${timeoutMs}ms`);
          (err as any).code = 'REDGIFS_TIMEOUT';
          throw err;
        }
        if (netErr.code === 'SSRF_BLOCKED') {
          throw netErr;
        }
        const err = new Error(`REDGIFS_UNAVAILABLE: Unable to connect to RedGIFs API: ${netErr.message}`);
        (err as any).code = 'REDGIFS_UNAVAILABLE';
        throw err;
      }

      const statusCode = safeResponse.statusCode;

      // Retry once with a fresh token on 401 (e.g. token expired or WrongSender)
      if (statusCode === 401 && attempt === 0) {
        safeResponse.stream.destroy();
        this.clearTokenCache();
        token = await this.getTemporaryToken(true, options);
        continue;
      }

      if (statusCode === 429) {
        safeResponse.stream.destroy();
        const retryAfter = parseRetryAfter(safeResponse.headers['retry-after']);
        const err = new Error('REDGIFS_RATE_LIMITED: RedGIFs rate limit encountered');
        (err as any).code = 'REDGIFS_RATE_LIMITED';
        if (retryAfter) (err as any).retryAfterSeconds = retryAfter;
        throw err;
      }

      if (statusCode === 404 || statusCode === 410) {
        safeResponse.stream.destroy();
        const err = new Error(`POST_NOT_FOUND: RedGIFs clip '${cleanId}' was not found or has been removed (HTTP ${statusCode})`);
        (err as any).code = 'POST_NOT_FOUND';
        throw err;
      }

      if (statusCode === 403) {
        safeResponse.stream.destroy();
        const err = new Error('CONTENT_PRIVATE: Access to this RedGIFs item was forbidden by upstream');
        (err as any).code = 'CONTENT_PRIVATE';
        throw err;
      }

      if (statusCode >= 500) {
        safeResponse.stream.destroy();
        const err = new Error(`REDGIFS_UNAVAILABLE: RedGIFs API returned HTTP ${statusCode}`);
        (err as any).code = 'REDGIFS_UNAVAILABLE';
        throw err;
      }

      if (statusCode !== 200) {
        safeResponse.stream.destroy();
        const err = new Error(`REDGIFS_INVALID_RESPONSE: Unexpected HTTP status ${statusCode} from RedGIFs`);
        (err as any).code = 'REDGIFS_INVALID_RESPONSE';
        throw err;
      }

      const raw = await this.readJsonBody(safeResponse.stream, REDGIFS_MAX_RESPONSE_BYTES);
      let parsed: RedGifsApiResponse;
      try {
        parsed = JSON.parse(raw) as RedGifsApiResponse;
      } catch {
        const err = new Error('REDGIFS_INVALID_RESPONSE: Malformed JSON payload from RedGIFs API');
        (err as any).code = 'REDGIFS_INVALID_RESPONSE';
        throw err;
      }

      if (!parsed.gif || !parsed.gif.urls || typeof parsed.gif.urls !== 'object') {
        const err = new Error('REDGIFS_INVALID_RESPONSE: RedGIFs response missing gif media URLs');
        (err as any).code = 'REDGIFS_INVALID_RESPONSE';
        throw err;
      }

      return parsed.gif;
    }

    const err = new Error('REDGIFS_UNAVAILABLE: Failed to authenticate with RedGIFs API');
    (err as any).code = 'REDGIFS_UNAVAILABLE';
    throw err;
  }
}

export const redGifsApiClient = new RedGifsApiClient();
