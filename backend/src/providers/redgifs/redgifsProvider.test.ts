import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Readable } from 'node:stream';
import * as ssrfClient from '../../utils/ssrfClient.js';
import { buildServer } from '../../server.js';
import { ProviderCapabilityRegistry } from '../registry.js';
import { RedGifsApiClient, REDGIFS_FIXED_USER_AGENT } from './apiClient.js';
import { RedGifsMediaProvider } from './provider.js';
import { redGifsPlatformDetector, UniversalPlatformRegistry } from '../../utils/platformDetector.js';

function createStream(data: string) {
  return Readable.from([Buffer.from(data, 'utf8')]);
}

describe('RedGifsMediaProvider Core & Integration Suite', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('detects standard RedGIFs watch, v3, ifr, gifdeliverynetwork, and CDN URLs cleanly', () => {
    const registry = new UniversalPlatformRegistry();

    const w = registry.detectPlatform('https://www.redgifs.com/watch/SimpleEmptyDaygecko?utm_source=test');
    expect(w.matched).toBe(true);
    expect(w.platformId).toBe('redgifs');
    expect(w.info?.shortcode).toBe('simpleemptydaygecko');
    expect(w.info?.canonicalUrl).toBe('https://www.redgifs.com/watch/simpleemptydaygecko');

    const v3 = registry.detectPlatform('https://v3.redgifs.com/watch/CoolClipSlug');
    expect(v3.matched).toBe(true);
    expect(v3.info?.shortcode).toBe('coolclipslug');

    const ifr = registry.detectPlatform('https://redgifs.com/ifr/EmbedClip99');
    expect(ifr.matched).toBe(true);
    expect(ifr.info?.shortcode).toBe('embedclip99');

    const gdn = registry.detectPlatform('https://gifdeliverynetwork.com/LegacySlug');
    expect(gdn.matched).toBe(true);
    expect(gdn.info?.shortcode).toBe('legacyslug');

    const cdn = registry.detectPlatform('https://thumbs4.redgifs.com/DirectClip-mobile.mp4');
    expect(cdn.matched).toBe(true);
    expect(cdn.info?.shortcode).toBe('directclip');

    expect(redGifsPlatformDetector.isAllowedDownloadHost('thumbs4.redgifs.com')).toBe(true);
    expect(redGifsPlatformDetector.isAllowedDownloadHost('media.redgifs.com')).toBe(true);
    expect(redGifsPlatformDetector.isAllowedDownloadHost('evil.redgifs.com')).toBe(false);
  });

  it('uses identical User-Agent across /v2/auth/temporary and /v2/gifs/{id}, caches token, and refreshes on 401 WrongSender', async () => {
    const client = new RedGifsApiClient();
    const seenHeaders: Array<{ url: string; ua: string }> = [];

    const spy = vi.spyOn(ssrfClient, 'safeHttpsRequest').mockImplementation(async (url: string, opts: any) => {
      seenHeaders.push({ url, ua: opts.headers['User-Agent'] });

      if (url.endsWith('/auth/temporary')) {
        return {
          statusCode: 200,
          headers: {},
          stream: createStream(JSON.stringify({ token: `tok_${seenHeaders.length}` }))
        } as any;
      }

      if (url.includes('/gifs/testclip') && opts.headers.Authorization === 'Bearer tok_1') {
        return { statusCode: 401, headers: {}, stream: createStream('WrongSender') } as any;
      }

      return {
        statusCode: 200,
        headers: {},
        stream: createStream(
          JSON.stringify({
            gif: {
              id: 'testclip',
              userName: 'creator_one',
              width: 1080,
              height: 1920,
              duration: 14.5,
              urls: {
                hd: 'https://thumbs4.redgifs.com/TestClip.mp4',
                sd: 'https://thumbs4.redgifs.com/TestClip-mobile.mp4',
                silent: 'https://thumbs4.redgifs.com/TestClip-silent.mp4',
                gif: 'https://thumbs4.redgifs.com/TestClip.gif',
                poster: 'https://thumbs4.redgifs.com/TestClip-poster.jpg'
              }
            }
          })
        )
      } as any;
    });

    const payload = await client.getGifMetadata('testclip');
    expect(payload.id).toBe('testclip');
    expect(spy).toHaveBeenCalledTimes(4); // auth1 -> 401 -> auth2 -> 200
    expect(seenHeaders.every((h) => h.ua === REDGIFS_FIXED_USER_AGENT)).toBe(true);
  });

  it('resolves HD highest resolution by default while preserving all alternate resolution options', async () => {
    const fakeClient = {
      getGifMetadata: vi.fn().mockResolvedValue({
        id: 'amazingdaygecko',
        userName: 'studio_rg',
        width: 1080,
        height: 1920,
        duration: 18,
        hasAudio: true,
        tags: ['Animation', 'Art'],
        urls: {
          sd: 'https://thumbs4.redgifs.com/AmazingDaygecko-mobile.mp4',
          hd: 'https://thumbs4.redgifs.com/AmazingDaygecko.mp4',
          silent: 'https://thumbs4.redgifs.com/AmazingDaygecko-silent.mp4',
          gif: 'https://thumbs4.redgifs.com/AmazingDaygecko.gif',
          poster: 'https://thumbs4.redgifs.com/AmazingDaygecko-poster.jpg'
        }
      })
    } as unknown as RedGifsApiClient;

    const provider = new RedGifsMediaProvider({ apiClient: fakeClient });
    const res = await provider.resolve('https://www.redgifs.com/watch/AmazingDaygecko', 'amazingdaygecko');

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.provider).toBe('redgifs');
      expect(res.platform).toBe('redgifs');
      expect(res.downloadAvailable).toBe(true);
      expect(res.media?.[0].url).toBe('https://thumbs4.redgifs.com/AmazingDaygecko.mp4');
      expect(res.media?.[0].resolutions?.map((r) => r.quality)).toEqual(['hd', 'sd', 'silent', 'gif', 'poster']);
      expect(res.media?.[0].resolutions?.[0].isDefault).toBe(true);
      expect(res.media?.[0].resolutions?.[0].label).toContain('1080×1920');
      expect(res.media?.[0].resolutions?.[1].url).toBe('https://thumbs4.redgifs.com/AmazingDaygecko-mobile.mp4');
    }
  });

  it('integrates with ProviderCapabilityRegistry and POST /api/resolve cleanly', async () => {
    const registry = new ProviderCapabilityRegistry();
    const selected = registry.selectProviderForUrl('https://www.redgifs.com/watch/SampleClipId');
    expect(selected.id).toBe('redgifs');
    expect(registry.isAllowedDownloadHost('thumbs2.redgifs.com')).toBe(true);

    vi.spyOn(ssrfClient, 'safeHttpsRequest').mockImplementation(async (url: string) => {
      if (url.endsWith('/auth/temporary')) {
        return { statusCode: 200, headers: {}, stream: createStream(JSON.stringify({ token: 'tok_live' })) } as any;
      }
      return {
        statusCode: 200,
        headers: {},
        stream: createStream(
          JSON.stringify({
            gif: {
              id: 'sampleclipid',
              userName: 'creator_two',
              width: 720,
              height: 1280,
              urls: {
                hd: 'https://media.redgifs.com/SampleClipId.mp4',
                sd: 'https://media.redgifs.com/SampleClipId-mobile.mp4',
                poster: 'https://media.redgifs.com/SampleClipId-poster.jpg'
              }
            }
          })
        )
      } as any;
    });

    const app = await buildServer({ logger: false });
    const response = await app.inject({
      method: 'POST',
      url: '/api/resolve',
      payload: { url: 'https://www.redgifs.com/watch/SampleClipId' }
    });

    expect(response.statusCode).toBe(200);
    const json = response.json();
    expect(json.ok).toBe(true);
    expect(json.provider).toBe('redgifs');
    expect(json.media[0].url).toBe('https://media.redgifs.com/SampleClipId.mp4');
    expect(json.media[0].resolutions).toHaveLength(3);
    await app.close();
  });
});
