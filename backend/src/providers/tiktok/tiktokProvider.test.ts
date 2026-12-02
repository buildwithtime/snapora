import { describe, it, expect, vi, beforeEach } from 'vitest';
import { buildServer } from '../../server.js';
import { universalPlatformRegistry } from '../../utils/platformDetector.js';
import { TikTokMediaProvider } from './provider.js';
import { TikTokUrlParser } from './urlParser.js';
import { TikTokEmbedService } from './embedService.js';
import { TikTokMetadataNormalizer } from './normalizer.js';
import { mapTikTokError } from './errorMapper.js';

describe('TikTokMediaProvider & Detector Core Suite', () => {
  const parser = new TikTokUrlParser();
  const embedService = new TikTokEmbedService();
  const normalizer = new TikTokMetadataNormalizer();

  describe('Platform Detection & URL Parsing', () => {
    it('detects canonical TikTok user video URLs and normalizes them', () => {
      const res = universalPlatformRegistry.detectPlatform(
        'https://www.tiktok.com/@scout2015/video/6718335390845095173?is_from_webapp=1'
      );
      expect(res.matched).toBe(true);
      expect(res.platformId).toBe('tiktok');
      expect(res.info?.contentId).toBe('6718335390845095173');
      expect(res.info?.username).toBe('scout2015');
      expect(res.info?.canonicalUrl).toBe('https://www.tiktok.com/@scout2015/video/6718335390845095173');
    });

    it('detects vm.tiktok.com, vt.tiktok.com, and /t/ shortlinks', () => {
      const vm = universalPlatformRegistry.detectPlatform('https://vm.tiktok.com/ZM8abcdef/');
      expect(vm.matched).toBe(true);
      expect(vm.platformId).toBe('tiktok');
      expect(vm.info?.canonicalUrl).toBe('https://vm.tiktok.com/ZM8abcdef');

      const vt = universalPlatformRegistry.detectPlatform('https://vt.tiktok.com/ZS2xyz123/');
      expect(vt.matched).toBe(true);
      expect(vt.info?.canonicalUrl).toBe('https://vt.tiktok.com/ZS2xyz123');

      const t = universalPlatformRegistry.detectPlatform('https://www.tiktok.com/t/ZP8abcdef/');
      expect(t.matched).toBe(true);
      expect(t.info?.canonicalUrl).toBe('https://www.tiktok.com/t/ZP8abcdef');
    });

    it('rejects TikTok profiles, search feeds, and invalid IDs', () => {
      const prof = universalPlatformRegistry.detectPlatform('https://www.tiktok.com/@tiktok');
      expect(prof.matched).toBe(true);
      expect(prof.error).toContain('profiles are not supported');

      const search = universalPlatformRegistry.detectPlatform('https://www.tiktok.com/search?q=cats');
      expect(search.matched).toBe(true);
      expect(search.error).toContain('feeds');

      const badId = universalPlatformRegistry.detectPlatform('https://www.tiktok.com/@user/video/123');
      expect(badId.matched).toBe(true);
      expect(badId.error).toContain('Invalid TikTok video ID');
    });

    it('authorizes strict TikTok CDN thumbnail hosts only', () => {
      expect(universalPlatformRegistry.isAllowedDownloadHost('p16-sign-sg.tiktokcdn.com')).toBe(true);
      expect(universalPlatformRegistry.isAllowedDownloadHost('p16-sign.tiktokcdn-us.com')).toBe(true);
      expect(universalPlatformRegistry.isAllowedDownloadHost('v16.muscdn.com')).toBe(true);
      expect(universalPlatformRegistry.isAllowedDownloadHost('www.tiktok.com')).toBe(false);
      expect(universalPlatformRegistry.isAllowedDownloadHost('evil-tiktokcdn.com')).toBe(false);
    });
  });

  describe('Embed Service Validation', () => {
    it('constructs and validates official TikTok embed URLs with unknown permission', () => {
      const res = embedService.resolveEmbedUrl(
        '<iframe src="https://www.tiktok.com/player/v1/6718335390845095173"></iframe>',
        '6718335390845095173'
      );
      expect(res.embedUrl).toBe('https://www.tiktok.com/player/v1/6718335390845095173');
      expect(res.embedStatus).toBe('unknown');
      expect(res.isEmbeddable).toBeUndefined();
      expect(res.embeddingAllowed).toBeUndefined();
      expect(res.requiredSandbox).toContain('allow-scripts');

      expect(embedService.validateEmbedUrl('https://evil.com/player/v1/6718335390845095173')).toBe(false);
    });
  });

  describe('Metadata Normalizer & Error Mapper', () => {
    it('normalizes oEmbed metadata with 30-day retention and non-circumvention flags', () => {
      const normalized = normalizer.normalize({
        videoId: '6718335390845095173',
        canonicalUrl: 'https://www.tiktok.com/@scout2015/video/6718335390845095173',
        oembed: {
          version: '1.0',
          type: 'video',
          title: 'Cute golden retriever',
          author_name: 'scout2015',
          author_url: 'https://www.tiktok.com/@scout2015',
          thumbnail_url: 'https://p16-sign.tiktokcdn-us.com/cover.jpg',
          thumbnail_width: 720,
          thumbnail_height: 1280,
          provider_name: 'TikTok',
          embed_product_id: '6718335390845095173'
        }
      });

      const response = normalizer.buildResolveSuccess(normalized);
      expect(response.ok).toBe(true);
      expect(response.provider).toBe('tiktok');
      expect(response.downloadAvailable).toBe(false);
      expect(response.metadataExpiresAt).toBeDefined();
      expect(response.media).toHaveLength(1);
      expect(response.media[0].downloadable).toBe(false);
    });

    it('maps TikTok error codes cleanly', () => {
      expect(mapTikTokError({ code: 'TIKTOK_RATE_LIMITED', retryAfterSeconds: 30 }).retryAfterSeconds).toBe(30);
      expect(mapTikTokError({ code: 'VIDEO_NOT_FOUND' }).code).toBe('VIDEO_NOT_FOUND');
      expect(mapTikTokError({ code: 'TIKTOK_REDIRECT_REJECTED' }).code).toBe('TIKTOK_REDIRECT_REJECTED');
    });
  });

  describe('TikTokMediaProvider & POST /api/resolve Integration', () => {
    let mockOEmbed: any;

    beforeEach(() => {
      mockOEmbed = {
        getVideoMetadata: vi.fn().mockResolvedValue({
          version: '1.0',
          type: 'video',
          title: 'Official TikTok Video',
          author_name: 'scout2015',
          author_url: 'https://www.tiktok.com/@scout2015',
          thumbnail_url: 'https://p16-sign.tiktokcdn-us.com/cover.jpg',
          thumbnail_width: 720,
          thumbnail_height: 1280,
          provider_name: 'TikTok',
          embed_product_id: '6718335390845095173'
        })
      };
    });

    it('resolves canonical TikTok URLs through provider and /api/resolve route', async () => {
      const provider = new TikTokMediaProvider({ urlParser: parser, oembedClient: mockOEmbed, normalizer });
      const app = await buildServer({ provider, enableRateLimit: false });

      const res = await app.inject({
        method: 'POST',
        url: '/api/resolve',
        payload: {
          url: 'https://www.tiktok.com/@scout2015/video/6718335390845095173'
        }
      });

      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.ok).toBe(true);
      expect(body.provider).toBe('tiktok');
      expect(body.contentId).toBe('6718335390845095173');
      expect(body.embedUrl).toBe('https://www.tiktok.com/player/v1/6718335390845095173');
      await app.close();
    });
  });
});
