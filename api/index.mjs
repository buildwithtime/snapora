import { buildServer } from '../backend/dist/server.js';

let serverPromise;

async function getServer() {
  if (!serverPromise) {
    serverPromise = (async () => {
      const app = await buildServer({ serveStatic: false });
      await app.ready();
      return app;
    })().catch((err) => {
      serverPromise = undefined;
      throw err;
    });
  }
  return serverPromise;
}

/**
 * Vercel Serverless Function entrypoint forwarding /api/* and /health requests
 * into Snapora's Fastify instance while awaiting response completion for streaming.
 */
export default async function handler(req, res) {
  const app = await getServer();
  await new Promise((resolve) => {
    res.once('finish', resolve);
    res.once('close', resolve);
    app.server.emit('request', req, res);
  });
}
