import { IMediaProvider, PlatformId, ProviderCapabilities, ResolveOptions, ResolveResult } from '../types.js';
import { REDGIFS_CDN_HOST_REGEX, RedGifsUrlParser, isAllowedRedGifsInputHost, redGifsUrlParser } from './urlParser.js';
import { RedGifsApiClient, redGifsApiClient } from './apiClient.js';
import { RedGifsMetadataNormalizer, redGifsMetadataNormalizer } from './normalizer.js';
import { mapRedGifsError } from './errorMapper.js';

export interface RedGifsProviderDependencies {
  urlParser?: RedGifsUrlParser;
  apiClient?: RedGifsApiClient;
  normalizer?: RedGifsMetadataNormalizer;
}

export class RedGifsMediaProvider implements IMediaProvider {
  readonly id = 'redgifs';
  readonly name = 'RedGIFs Media Provider';
  readonly platformId: PlatformId = 'redgifs';

  private readonly urlParser: RedGifsUrlParser;
  private readonly apiClient: RedGifsApiClient;
  private readonly normalizer: RedGifsMetadataNormalizer;

  constructor(deps?: RedGifsProviderDependencies) {
    this.urlParser = deps?.urlParser || redGifsUrlParser;
    this.apiClient = deps?.apiClient || redGifsApiClient;
    this.normalizer = deps?.normalizer || redGifsMetadataNormalizer;
  }

  getCapabilities(): ProviderCapabilities {
    return {
      supportsPreview: true,
      supportsMetadata: true,
      supportsOriginalDownload: true,
      supportsCarousel: false,
      requiresAuthentication: false,
      requiresConfiguration: false,
      supportsDirectDownload: false
    };
  }

  getAllowedDownloadHosts(): Array<string | RegExp> {
    return [REDGIFS_CDN_HOST_REGEX];
  }

  canResolve(url: string): boolean {
    if (!url || typeof url !== 'string') return false;
    try {
      const withProtocol = url.startsWith('http://') || url.startsWith('https://') ? url : `https://${url}`;
      const parsed = new URL(withProtocol);
      if (!isAllowedRedGifsInputHost(parsed.hostname)) {
        return false;
      }
      return this.urlParser.parseGifUrl(parsed) !== null;
    } catch {
      return false;
    }
  }

  async resolve(url: string, shortcode: string, options?: ResolveOptions): Promise<ResolveResult> {
    let parsedGif;
    try {
      const withProtocol = url.startsWith('http://') || url.startsWith('https://') ? url : `https://${url}`;
      parsedGif = this.urlParser.parseGifUrl(new URL(withProtocol));
    } catch {
      parsedGif = null;
    }

    if (!parsedGif) {
      return {
        ok: false,
        status: 'invalid_url',
        provider: this.id,
        shortcode,
        error: {
          code: 'INVALID_REDGIFS_ID',
          message: 'The provided URL is not a recognized RedGIFs clip URL (e.g. https://www.redgifs.com/watch/<id>).'
        }
      };
    }

    try {
      const gifPayload = await this.apiClient.getGifMetadata(parsedGif.gifId, {
        signal: options?.signal
      });
      return this.normalizer.buildResolveSuccess(parsedGif.gifId, parsedGif.canonicalUrl, gifPayload);
    } catch (err: any) {
      const mapped = mapRedGifsError(err);
      const status =
        mapped.code === 'POST_NOT_FOUND'
          ? 'invalid_url'
          : mapped.code === 'REDGIFS_RATE_LIMITED'
          ? 'rate_limited'
          : mapped.code === 'CONTENT_PRIVATE'
          ? 'authentication_required'
          : 'provider_error';

      return {
        ok: false,
        status,
        provider: this.id,
        shortcode: parsedGif.gifId || shortcode,
        error: mapped
      };
    }
  }
}

export const redGifsMediaProvider = new RedGifsMediaProvider();
