import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import net from 'node:net';
import { z } from 'zod';
import { providerRegistry } from '../providers/registry.js';
import { validateMediaBytes } from '../utils/mediaValidator.js';
import { createErrorResponse, parseRetryAfter, formatRateLimitMessage } from '../utils/errors.js';
import { safeHttpsRequest, SafeRequestResponse } from '../utils/ssrfClient.js';
import { isPrivateOrReservedIp } from '../utils/ssrf.js';
import { config } from '../config/index.js';

const DownloadQuerySchema = z.object({
  url: z.string().min(1, 'Media URL is required'),
  filename: z.string().optional(),
  expectedType: z.enum(['image', 'video']).optional()
});

function sanitizeFilename(raw?: string, detectedType?: string): string {
  if (!raw) {
    if (detectedType === 'video/mp4') return 'snapora_media.mp4';
    if (detectedType === 'image/jpeg') return 'snapora_media.jpg';
    if (detectedType === 'image/webp') return 'snapora_media.webp';
    if (detectedType === 'image/gif') return 'snapora_media.gif';
    if (detectedType === 'image/png') return 'snapora_media.png';
    return 'snapora_media.bin';
  }

  // Strip path traversal characters, directory separators, and control characters
  let clean = raw.replace(/[/\\?%*:|"<>]/g, '_').trim();
  if (clean.length === 0) clean = 'snapora_media';

  // Ensure file extension matches verified binary signature
  if (detectedType === 'video/mp4') {
    clean = clean.replace(/\.(jpg|jpeg|webp|gif|png|bin)$/i, '') + (clean.toLowerCase().endsWith('.mp4') ? '' : '.mp4');
  } else if (detectedType === 'image/jpeg') {
    clean = clean.replace(/\.(mp4|webp|gif|png|bin)$/i, '') + (clean.toLowerCase().endsWith('.jpg') || clean.toLowerCase().endsWith('.jpeg') ? '' : '.jpg');
  } else if (detectedType === 'image/webp') {
    clean = clean.replace(/\.(mp4|jpg|jpeg|gif|png|bin)$/i, '') + (clean.toLowerCase().endsWith('.webp') ? '' : '.webp');
  } else if (detectedType === 'image/gif') {
    clean = clean.replace(/\.(mp4|jpg|jpeg|webp|png|bin)$/i, '') + (clean.toLowerCase().endsWith('.gif') ? '' : '.gif');
  } else if (detectedType === 'image/png') {
    clean = clean.replace(/\.(mp4|jpg|jpeg|webp|gif|bin)$/i, '') + (clean.toLowerCase().endsWith('.png') ? '' : '.png');
  }

  return clean;
}

export async function downloadRoutes(app: FastifyInstance) {
  app.get(
    '/api/download',
    async (request: FastifyRequest<{ Querystring: { url: string; filename?: string; expectedType?: 'image' | 'video' } }>, reply: FastifyReply) => {
      const parseResult = DownloadQuerySchema.safeParse(request.query);
      if (!parseResult.success) {
        return reply.status(400).send(
          createErrorResponse('INVALID_REQUEST', parseResult.error.errors[0]?.message || 'Invalid download parameters')
        );
      }

      const { url, filename, expectedType } = parseResult.data;

      let parsedTarget: URL;
      try {
        parsedTarget = new URL(url);
      } catch {
        return reply.status(400).send(createErrorResponse('INVALID_URL', 'Invalid destination URL'));
      }

      // Protocol check: only HTTPS allowed
      if (parsedTarget.protocol !== 'https:') {
        return reply.status(400).send(
          createErrorResponse('SSRF_BLOCKED', 'Only HTTPS destinations are permitted for media downloads')
        );
      }

      // Reject path traversal sequences
      if (url.includes('/../') || url.includes('/..') || url.includes('\\')) {
        return reply.status(400).send(
          createErrorResponse('UNSUPPORTED_URL', 'Path traversal sequences are not permitted')
        );
      }

      // Embedded authentication credentials rejection
      if (parsedTarget.username || parsedTarget.password) {
        return reply.status(400).send(
          createErrorResponse('UNSUPPORTED_URL', 'Embedded authentication credentials are not permitted')
        );
      }

      // Disallow non-standard ports
      if (parsedTarget.port && parsedTarget.port !== '443') {
        return reply.status(400).send(
          createErrorResponse('UNSUPPORTED_URL', 'Non-standard ports are prohibited')
        );
      }

      // Check literal IP address against SSRF private/loopback/cloud metadata
      const hostClean = parsedTarget.hostname.toLowerCase().replace(/\.+$/, '');
      if (net.isIP(hostClean) && isPrivateOrReservedIp(hostClean)) {
        return reply.status(400).send(
          createErrorResponse('SSRF_BLOCKED', `Prohibited destination IP '${hostClean}' resides in a restricted range`)
        );
      }

      // Provider-aware download host validation
      if (!providerRegistry.isAllowedDownloadHost(hostClean)) {
        return reply.status(400).send(
          createErrorResponse('UNSUPPORTED_URL', `Hostname '${hostClean}' is not in the allowed domain list`)
        );
      }

      let safeResponse: SafeRequestResponse | undefined;
      const clientAbortController = new AbortController();
      request.raw.on('close', () => {
        if (!reply.raw.writableEnded) {
          clientAbortController.abort();
          if (safeResponse?.stream && !safeResponse.stream.destroyed) {
            safeResponse.stream.destroy();
          }
        }
      });

      // Execute connection-pinned safe HTTPS request (immune to DNS rebinding & redirect hijacking)
      const isRedGifsCdn = hostClean === 'redgifs.com' || hostClean.endsWith('.redgifs.com');
      try {
        safeResponse = await safeHttpsRequest(url, {
          method: 'GET',
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
            'Accept': '*/*',
            'Accept-Language': 'en-US,en;q=0.9',
            ...(isRedGifsCdn ? { Referer: 'https://www.redgifs.com/', Origin: 'https://www.redgifs.com' } : {}),
            'Sec-Fetch-Dest': expectedType === 'video' ? 'video' : 'image',
            'Sec-Fetch-Mode': 'no-cors',
            'Sec-Fetch-Site': 'cross-site'
          },
          timeoutMs: config.resolverTimeoutMs ? Math.max(config.resolverTimeoutMs, 30000) : 30000,
          maxResponseSizeBytes: config.maxResponseSizeBytes || 157286400,
          signal: clientAbortController.signal,
          allowedHostsValidator: (hostname) => providerRegistry.isAllowedDownloadHost(hostname)
        });
      } catch (err: any) {
        if (err.code === 'SSRF_BLOCKED') {
          return reply.status(400).send(createErrorResponse('SSRF_BLOCKED', err.message));
        }
        if (err.code === 'INVALID_URL') {
          return reply.status(400).send(createErrorResponse('INVALID_URL', err.message));
        }
        if (err.code === 'TIMEOUT') {
          return reply.status(499).send(createErrorResponse('TIMEOUT', err.message));
        }
        const msg = err instanceof Error ? err.message : 'Network fetch failure';
        return reply.status(502).send(createErrorResponse('NETWORK_ERROR', `Failed to connect to media host: ${msg}`));
      }

      if (safeResponse.statusCode === 429) {
        safeResponse.stream.destroy();
        const retryHeader = safeResponse.headers['retry-after'];
        const retrySeconds = parseRetryAfter(retryHeader);
        const message = formatRateLimitMessage(retrySeconds);
        if (retrySeconds && retrySeconds > 0) {
          reply.header('Retry-After', retrySeconds.toString());
        }
        return reply.status(429).send(
          createErrorResponse('RATE_LIMITED', message, undefined, retrySeconds && retrySeconds > 0 ? retrySeconds : undefined)
        );
      }

      if (safeResponse.statusCode === 403 || safeResponse.statusCode === 410) {
        safeResponse.stream.destroy();
        return reply.status(403).send(
          createErrorResponse('EXPIRED_MEDIA_URL', 'The upstream media URL has expired or is forbidden. Please refresh media links.')
        );
      }

      if (safeResponse.statusCode === 404) {
        safeResponse.stream.destroy();
        return reply.status(404).send(
          createErrorResponse('POST_NOT_FOUND', 'The requested media file was not found on the upstream CDN.')
        );
      }

      if (safeResponse.statusCode >= 400) {
        safeResponse.stream.destroy();
        return reply.status(502).send(
          createErrorResponse('PROVIDER_ERROR', `Upstream host returned HTTP status ${safeResponse.statusCode}`)
        );
      }

      // Check Content-Length if supplied
      const contentLengthHeader = safeResponse.headers['content-length'];
      if (contentLengthHeader) {
        const expectedLength = parseInt(contentLengthHeader, 10);
        if (!isNaN(expectedLength) && expectedLength > config.maxResponseSizeBytes) {
          safeResponse.stream.destroy();
          return reply.status(413).send(
            createErrorResponse('FILE_TOO_LARGE', `Media exceeds maximum size of ${config.maxResponseSizeBytes} bytes`)
          );
        }
      }

      // Inspect initial chunks for magic bytes validation
      const stream = safeResponse.stream;
      const initialChunks: Buffer[] = [];
      let initialBytes = 0;

      try {
        await new Promise<void>((resolve, reject) => {
          const onData = (chunk: Buffer) => {
            initialChunks.push(chunk);
            initialBytes += chunk.length;
            if (initialBytes >= 64 || stream.readableEnded) {
              stream.pause();
              cleanup();
              resolve();
            }
          };
          const onEnd = () => {
            cleanup();
            resolve();
          };
          const onError = (err: Error) => {
            cleanup();
            reject(err);
          };

          const cleanup = () => {
            stream.removeListener('data', onData);
            stream.removeListener('end', onEnd);
            stream.removeListener('error', onError);
          };

          stream.on('data', onData);
          stream.on('end', onEnd);
          stream.on('error', onError);
        });
      } catch (readErr) {
        stream.destroy();
        return reply.status(502).send(createErrorResponse('NETWORK_ERROR', 'Failed to read media header chunk'));
      }

      const headerBuffer = Buffer.concat(initialChunks);

      if (headerBuffer.length < 12) {
        stream.destroy();
        return reply.status(422).send(
          createErrorResponse('MEDIA_VALIDATION_FAILED', 'Media response is empty or truncated')
        );
      }

      const magicCheck = validateMediaBytes(headerBuffer);
      if (!magicCheck.valid) {
        stream.destroy();
        return reply.status(422).send(
          createErrorResponse(
            'MEDIA_VALIDATION_FAILED',
            magicCheck.error || 'Corrupted or invalid file signature detected'
          )
        );
      }

      // Enforce strict media type matching (prevent thumbnail spoofing as video)
      if (expectedType === 'video' && magicCheck.detectedType !== 'video/mp4') {
        stream.destroy();
        return reply.status(422).send(
          createErrorResponse(
            'MEDIA_VALIDATION_FAILED',
            `Expected video stream (MP4), but received ${magicCheck.detectedType || 'preview/image'}. Preview images cannot be downloaded as videos.`
          )
        );
      }

      if (expectedType === 'image' && magicCheck.detectedType === 'video/mp4') {
        stream.destroy();
        return reply.status(422).send(
          createErrorResponse(
            'MEDIA_VALIDATION_FAILED',
            'Expected image stream, but received video/mp4 stream.'
          )
        );
      }

      // Stream verified bytes to client with extension synced to verified magic bytes
      const safeFilename = sanitizeFilename(filename, magicCheck.detectedType);
      reply.raw.setHeader('Content-Type', magicCheck.detectedType || 'application/octet-stream');
      reply.raw.setHeader('Content-Disposition', `attachment; filename="${safeFilename}"`);
      reply.raw.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      reply.raw.setHeader('Pragma', 'no-cache');
      reply.raw.setHeader('X-Content-Type-Options', 'nosniff');
      if (contentLengthHeader) {
        reply.raw.setHeader('Content-Length', contentLengthHeader);
      }

      reply.raw.writeHead(200);

      for (const chunk of initialChunks) {
        reply.raw.write(chunk);
      }

      let totalBytes = initialBytes;

      if (stream.readableEnded) {
        reply.raw.end();
      } else {
        stream.on('data', (chunk: Buffer) => {
          totalBytes += chunk.length;
          if (totalBytes > (config.maxResponseSizeBytes || 157286400)) {
            stream.destroy(new Error('File size exceeded limit'));
            reply.raw.destroy(new Error('File size exceeded limit'));
            return;
          }
          reply.raw.write(chunk);
        });

        stream.on('end', () => {
          reply.raw.end();
        });

        stream.on('error', () => {
          if (!reply.raw.writableEnded) {
            reply.raw.destroy();
          }
        });

        stream.resume();
      }

      stream.on('error', () => {
        if (!reply.raw.writableEnded) {
          reply.raw.destroy();
        }
      });
    }
  );
}
