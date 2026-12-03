import { config } from 'dotenv';
import express from 'express';
import { createProxyMiddleware } from 'http-proxy-middleware';
import { createServer as createViteServer } from 'vite';

const host = '127.0.0.1';
const port = 5173;
const vitePort = 5174;
const proxyUrl = `http://${host}:${port}`;

function isLocalRequest(req) {
  const origin = `http://${req.get('host')}`;
  const browserOrigin = req.get('origin');
  const referer = req.get('referer');
  const fetchSite = req.get('sec-fetch-site');

  return (origin === proxyUrl || origin === `http://localhost:${port}`)
    && (!browserOrigin || browserOrigin === origin)
    && (!referer || referer.startsWith(`${origin}/`))
    && (!fetchSite || fetchSite === 'same-origin' || fetchSite === 'none');
}

async function startServer() {
  const { error } = config({ path: new URL('./.env', import.meta.url), quiet: true });
  if (error && error.code !== 'ENOENT') {
    throw error;
  }

  const endpoint = process.env.QBITTORRENT_INSTANCE_URL || 'http://172.16.0.20:8080';
  const target = URL.parse(endpoint);
  if (!target || !['http:', 'https:'].includes(target.protocol)) {
    throw new Error('QBITTORRENT_INSTANCE_URL must be an HTTP or HTTPS URL');
  }
  const apiKey = process.env.QBITTORRENT_API_TOKEN?.trim();
  const app = express();

  const vite = await createViteServer({
    server: { host, port: vitePort, strictPort: true },
    appType: 'spa',
  });
  await vite.listen();

  const apiProxy = createProxyMiddleware({
    target: target.href,
    changeOrigin: true,
    // Express removes the /api mount path from req.url.
    pathRewrite: (_path, req) => req.originalUrl,
    on: {
      proxyReq(proxyReq, req) {
        // The WebAPI auth routes only accept session authentication.
        if (apiKey && req.path.startsWith('/api/v2/') && !req.path.startsWith('/api/v2/auth/')) {
          proxyReq.setHeader('Authorization', `Bearer ${apiKey}`);
        }
      },
    },
  });

  app.use('/api', (req, res, next) => {
    // qBittorrent skips its CSRF check for bearer-authenticated requests.
    if (apiKey && !isLocalRequest(req)) {
      res.sendStatus(403);
      return;
    }
    next();
  }, apiProxy);

  app.use(createProxyMiddleware({
    target: `http://${host}:${vitePort}`,
    changeOrigin: true,
    ws: true,
  }));

  app.listen(port, host, () => {
    console.log(`Dev proxy server running at ${proxyUrl}`);
    console.log(`Forwarding /api requests to ${target.origin}${target.pathname}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
