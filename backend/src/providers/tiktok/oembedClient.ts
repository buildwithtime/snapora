import { safeHttpsRequest } from '../../utils/ssrfClient.js';
import { parseRetryAfter } from '../../utils/errors.js';
import { config } from '../../config/index.js';
import { TikTokOEmbedResponse } from './types.js';

export const TIKTOK_OEMBED_ENDPOINT = 'https://www.tiktok.com/oembed';
export const TIKTOK_OEMBED_MAX_RESPONSE_BYTES = 524288; // 512KB

export interface TikTokOEmbedOptions {
  timeoutMs?: number;
  enabled?: boolean;
  signal?: AbortSignal;
}

export class TikTokOEmbedClient {
  private readonly enabled: boolean;

  constructor(options?: TikTokOEmbedOptions) {
    this.enabled = options?.enabled !== undefined ? options.enabled : (config.tiktokOembedEnabled ?? true);
  }

  /**
   * Fetches official zero-auth oEmbed metadata for a canonical TikTok video URL.
   */
  async getVideoMetadata(
    canonicalUrl: string,
    expectedVideoId?: string,
    options?: TikTokOEmbedOptions
  ): Promise<TikTokOEmbedResponse> {
    const isEnabled = options?.enabled !== undefined ? options.enabled : this.enabled;
    if (!isEnabled) {
      const err = new Error('TIKTOK_OEMBED_DISABLED: TikTok oEmbed resolution is disabled by server configuration');
      (err as any).code = 'TIKTOK_OEMBED_DISABLED';
      throw err;
    }

    const timeoutMs = options?.timeoutMs || config.resolverTimeoutMs || 10000;
    const requestUrl = `${TIKTOK_OEMBED_ENDPOINT}?url=${encodeURIComponent(canonicalUrl)}`;

    let safeResponse;
    try {
      safeResponse = await safeHttpsRequest(requestUrl, {
        method: 'GET',
        headers: {
          'User-Agent': 'Snapora-Universal-Media-Workspace/1.0',
          'Accept': 'application/json'
        },
        timeoutMs,
        signal: options?.signal,
        maxResponseSizeBytes: TIKTOK_OEMBED_MAX_RESPONSE_BYTES,
        allowedHostsValidator: (h) => h === 'www.tiktok.com' || h === 'tiktok.com'
      });
    } catch (netErr: any) {
      if (netErr.code === 'TIMEOUT') {
        const err = new Error(`TIKTOK_TIMEOUT: Request to TikTok oEmbed endpoint timed out after ${timeoutMs}ms`);
        (err as any).code = 'TIKTOK_TIMEOUT';
        throw err;
      }
      if (netErr.code === 'SSRF_BLOCKED') {
        throw netErr;
      }
      const err = new Error(`TIKTOK_UNAVAILABLE: Network error connecting to TikTok oEmbed: ${netErr.message}`);
      (err as any).code = 'TIKTOK_UNAVAILABLE';
      throw err;
    }

    const statusCode = safeResponse.statusCode;

    if (statusCode === 429) {
      safeResponse.stream.destroy();
      const retryAfter = parseRetryAfter(safeResponse.headers['retry-after']);
      const err = new Error('TIKTOK_RATE_LIMITED: TikTok oEmbed rate limit encountered');
      (err as any).code = 'TIKTOK_RATE_LIMITED';
      if (retryAfter) {
        (err as any).retryAfterSeconds = retryAfter;
      }
      throw err;
    }

    if (statusCode === 400 || statusCode === 404) {
      safeResponse.stream.destroy();
      const err = new Error(`VIDEO_NOT_FOUND: TikTok video was not found or is private (HTTP ${statusCode})`);
      (err as any).code = 'VIDEO_NOT_FOUND';
      throw err;
    }

    if (statusCode >= 500) {
      safeResponse.stream.destroy();
      const err = new Error(`TIKTOK_UNAVAILABLE: TikTok oEmbed service returned HTTP status ${statusCode}`);
      (err as any).code = 'TIKTOK_UNAVAILABLE';
      throw err;
    }

    if (statusCode !== 200) {
      safeResponse.stream.destroy();
      const err = new Error(`TIKTOK_INVALID_RESPONSE: Unexpected HTTP response ${statusCode} from TikTok oEmbed`);
      (err as any).code = 'TIKTOK_INVALID_RESPONSE';
      throw err;
    }

    const contentType = safeResponse.headers['content-type'];
    if (!contentType || !contentType.toLowerCase().includes('application/json')) {
      safeResponse.stream.destroy();
      const err = new Error(`TIKTOK_INVALID_RESPONSE: Expected application/json from TikTok oEmbed, received '${contentType}'`);
      (err as any).code = 'TIKTOK_INVALID_RESPONSE';
      throw err;
    }

    const chunks: Buffer[] = [];
    let totalBytes = 0;

    await new Promise<void>((resolve, reject) => {
      safeResponse.stream.on('data', (chunk: Buffer) => {
        totalBytes += chunk.length;
        if (totalBytes > TIKTOK_OEMBED_MAX_RESPONSE_BYTES) {
          safeResponse.stream.destroy();
          const err = new Error('TIKTOK_INVALID_RESPONSE: TikTok oEmbed response exceeded 512KB limit');
          (err as any).code = 'TIKTOK_INVALID_RESPONSE';
          reject(err);
          return;
        }
        chunks.push(chunk);
      });
      safeResponse.stream.on('end', () => resolve());
      safeResponse.stream.on('error', (err) => reject(err));
    });

    const bodyText = Buffer.concat(chunks).toString('utf-8');
    let parsed: TikTokOEmbedResponse;
    try {
      parsed = JSON.parse(bodyText);
    } catch {
      const err = new Error('TIKTOK_INVALID_RESPONSE: Failed to parse TikTok oEmbed JSON payload');
      (err as any).code = 'TIKTOK_INVALID_RESPONSE';
      throw err;
    }

    if (!parsed || typeof parsed !== 'object' || parsed.provider_name?.toLowerCase() !== 'tiktok') {
      const err = new Error('TIKTOK_INVALID_RESPONSE: Payload does not appear to originate from TikTok');
      (err as any).code = 'TIKTOK_INVALID_RESPONSE';
      throw err;
    }

    if (expectedVideoId && parsed.embed_product_id && String(parsed.embed_product_id) !== expectedVideoId) {
      const err = new Error(
        `TIKTOK_INVALID_RESPONSE: Returned embed_product_id '${parsed.embed_product_id}' does not match expected '${expectedVideoId}'`
      );
      (err as any).code = 'TIKTOK_INVALID_RESPONSE';
      throw err;
    }

    return parsed;
  }
}

export const tiktokOEmbedClient = new TikTokOEmbedClient();
