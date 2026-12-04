import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { z } from 'zod';
import { validateAndSanitizeUrl } from '../utils/ssrf.js';
import { createErrorResponse } from '../utils/errors.js';
import { providerRegistry } from '../providers/registry.js';
import { IMediaProvider } from '../providers/types.js';

const ResolveRequestBody = z.object({
  url: z.string({ required_error: 'URL is required' }).min(1, 'URL cannot be empty'),
  provider: z.string().optional(),
  userAccessToken: z.string().optional()
});

export async function resolveRoutes(app: FastifyInstance, options?: { provider?: IMediaProvider }) {
  // 1. List Providers and Capabilities
  app.get('/api/providers', async (_request: FastifyRequest, reply: FastifyReply) => {
    return reply.status(200).send({
      ok: true,
      defaultProvider: providerRegistry.getDefaultProvider().id,
      providers: providerRegistry.listProviders()
    });
  });

  // 2. Resolve URL
  app.post(
    '/api/resolve',
    async (request: FastifyRequest, reply: FastifyReply) => {
      // Schema validation
      const parseResult = ResolveRequestBody.safeParse(request.body);
      if (!parseResult.success) {
        return reply.status(400).send(
          createErrorResponse('INVALID_REQUEST', parseResult.error.errors[0]?.message || 'Invalid request body')
        );
      }

      const { url, provider: preferredProviderId, userAccessToken: bodyToken } = parseResult.data;
      const authHeader = request.headers.authorization;
      const headerToken = authHeader && authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : undefined;
      const userAccessToken = bodyToken || headerToken;

      // SSRF validation & URL canonicalization
      const validation = validateAndSanitizeUrl(url);
      if (!validation.valid || !validation.normalizedUrl || !validation.shortcode) {
        return reply.status(400).send(
          createErrorResponse('UNSUPPORTED_URL', validation.error || 'The provided URL is unsupported or invalid')
        );
      }

      // Explicitly reject profile URLs at resolve endpoint (must use profile discovery)
      if (validation.mediaType === 'profile') {
        return reply.status(400).send(
          createErrorResponse(
            'INVALID_REQUEST',
            `The provided URL points to an Instagram profile (@${validation.username || 'user'}). Use the /api/profile/discover endpoint for profile gallery discovery.`
          )
        );
      }

      // Provider selection
      const provider = options?.provider || providerRegistry.selectProviderForUrl(validation.normalizedUrl, preferredProviderId);

      try {
        const result = await provider.resolve(validation.normalizedUrl, validation.shortcode, { userAccessToken });

        if (!result.ok) {
          const status =
            result.error.code === 'AUTHENTICATION_REQUIRED' || result.error.code === 'AUTHENTICATION_ERROR'
              ? 401
              : result.error.code === 'CONTENT_PRIVATE' || result.error.code === 'PRIVATE_ACCOUNT' || result.error.code === 'HTTP_403_FORBIDDEN' || result.error.code === 'LOGIN_WALL_ENCOUNTERED' || result.error.code === 'PRIVATE_VIDEO'
              ? 403
              : result.error.code === 'CONTENT_UNAVAILABLE' || result.error.code === 'POST_NOT_FOUND' || result.error.code === 'METADATA_NOT_FOUND' || result.error.code === 'VIDEO_NOT_FOUND' || result.error.code === 'PIN_NOT_FOUND'
              ? 404
              : result.error.code === 'EXPIRED_MEDIA_URL' || result.error.code === 'MEDIA_URL_EXPIRED'
              ? 410
              : result.error.code === 'RATE_LIMITED' ||
                result.error.code === 'HTTP_429_RATE_LIMITED' ||
                result.error.code === 'UPSTREAM_RATE_LIMITED' ||
                result.error.code === 'LOCAL_RATE_LIMITED' || result.error.code === 'QUOTA_EXCEEDED' || result.error.code === 'DAILY_LIMIT_EXCEEDED' || result.error.code === 'PINTEREST_RATE_LIMITED' || result.error.code === 'TIKTOK_RATE_LIMITED' || result.error.code === 'REDGIFS_RATE_LIMITED'
              ? 429
              : result.error.code === 'PAGE_FETCH_FAILED' || result.error.code === 'CDN_REQUEST_FAILED' || result.error.code === 'STREAM_INTERRUPTED' || result.error.code === 'PROVIDER_UNAVAILABLE' || result.error.code === 'PINTEREST_UNAVAILABLE' || result.error.code === 'TIKTOK_UNAVAILABLE' || result.error.code === 'REDGIFS_UNAVAILABLE'
              ? 502
              : result.error.code === 'PROVIDER_NOT_CONFIGURED' || result.error.code === 'CONFIGURATION_REQUIRED' || result.error.code === 'INVALID_API_KEY' || result.error.code === 'API_NOT_ENABLED' || result.error.code === 'PINTEREST_OEMBED_DISABLED' || result.error.code === 'TIKTOK_OEMBED_DISABLED'
              ? 503
              : result.error.code === 'SSRF_BLOCKED' || result.error.code === 'UNSUPPORTED_URL' || result.error.code === 'INVALID_URL' || result.error.code === 'INVALID_PIN_ID' || result.error.code === 'PINTEREST_REDIRECT_REJECTED' || result.error.code === 'INVALID_TIKTOK_ID' || result.error.code === 'TIKTOK_REDIRECT_REJECTED' || result.error.code === 'INVALID_REDGIFS_ID'
              ? 400
              : result.error.code === 'FILE_TOO_LARGE'
              ? 413
              : result.error.code === 'MEDIA_VALIDATION_FAILED' || result.error.code === 'INVALID_RESPONSE' || result.error.code === 'EMBEDDING_DISABLED' || result.error.code === 'PINTEREST_INVALID_RESPONSE' || result.error.code === 'TIKTOK_INVALID_RESPONSE' || result.error.code === 'REDGIFS_INVALID_RESPONSE'
              ? 422
              : result.error.code === 'UPSTREAM_TIMEOUT' || result.error.code === 'TIMEOUT' || result.error.code === 'PINTEREST_TIMEOUT' || result.error.code === 'TIKTOK_TIMEOUT' || result.error.code === 'REDGIFS_TIMEOUT' ? 504 : 502;

          if (status === 429) {
            const isLocal = result.error.code === 'LOCAL_RATE_LIMITED';
            reply.header('X-RateLimit-Source', isLocal ? 'snapora' : 'upstream');
            if (result.error.retryAfterSeconds && result.error.retryAfterSeconds > 0) {
              reply.header('Retry-After', result.error.retryAfterSeconds.toString());
            }
          }

          return reply.status(status).send(result);
        }

        return reply.status(200).send(result);
      } catch (err: unknown) {
        request.log.error(err, 'Provider resolution failure');
        return reply.status(500).send(
          createErrorResponse('PROVIDER_ERROR', 'An unexpected error occurred while resolving the media')
        );
      }
    }
  );
}
