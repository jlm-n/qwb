import { randomBytes, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import { config } from 'dotenv';
import express from 'express';
import { createProxyMiddleware } from 'http-proxy-middleware';

const loopback = '127.0.0.1';
const staticMode = process.argv.includes('--static');
const internalMcpHeader = 'x-qwb-mcp-internal';

function isAllowedRequest(req, allowedOrigins, internalMcpToken) {
  const internalHeader = req.get(internalMcpHeader);
  delete req.headers[internalMcpHeader];
  if (internalMcpToken && internalHeader) {
    const supplied = Buffer.from(internalHeader);
    if (supplied.length === internalMcpToken.length && timingSafeEqual(supplied, internalMcpToken)) return true;
  }
  const origin = allowedOrigins.get(req.get('host'));
  const browserOrigin = req.get('origin');
  const referer = req.get('referer');
  const fetchSite = req.get('sec-fetch-site');

  return Boolean(origin)
    && (!browserOrigin || browserOrigin === origin)
    && (!referer || referer.startsWith(`${origin}/`))
    && (!fetchSite || fetchSite === 'same-origin' || fetchSite === 'none');
}

async function startServer() {
  const { error } = config({ path: new URL('./.env', import.meta.url), quiet: true });
  if (error && error.code !== 'ENOENT') {
    throw error;
  }

  const host = process.env.QWB_BIND_HOST?.trim() || loopback;
  const urlHost = isIP(host) === 6 ? `[${host}]` : host;
  const port = Number(process.env.QWB_PORT ?? 5173);
  if (!Number.isInteger(port) || port < 1 || port > (staticMode ? 65535 : 65534)) {
    throw new Error('QWB_PORT must be a valid port');
  }
  const proxyUrl = `http://${urlHost}:${port}`;
  const allowedOrigins = new Map([
    [`${loopback}:${port}`, `http://${loopback}:${port}`],
    [`localhost:${port}`, `http://localhost:${port}`],
    [`[::1]:${port}`, `http://[::1]:${port}`],
  ]);
  if (process.env.QWB_ORIGIN) {
    const origin = new URL(process.env.QWB_ORIGIN);
    if (!['https:', 'http:'].includes(origin.protocol) || origin.href !== `${origin.origin}/`) {
      throw new Error('QWB_ORIGIN must be an HTTP or HTTPS origin');
    }
    allowedOrigins.set(origin.host, origin.origin);
  }

  const endpoint = process.env.QBITTORRENT_INSTANCE_URL || 'http://172.16.0.20:8080';
  const target = URL.parse(endpoint);
  if (!target || !['http:', 'https:'].includes(target.protocol) || target.username || target.password || target.search || target.hash) {
    throw new Error('QBITTORRENT_INSTANCE_URL must be an HTTP or HTTPS URL');
  }
  const apiKey = process.env.QBITTORRENT_API_TOKEN?.trim();
  const mcpToken = process.env.QWB_MCP_HTTP_TOKEN?.trim();
  // Authenticate the MCP server's own API requests independently of the browser origin checks.
  const internalMcpToken = mcpToken ? Buffer.from(randomBytes(32).toString('hex')) : undefined;
  const app = express();
  app.get('/healthz', (_req, res) => res.sendStatus(200));
  let library;
  if (process.env.QWB_LIBRARY_ENABLED === '1') {
    if (!apiKey) throw new Error('QBITTORRENT_API_TOKEN is required to enable the library');
    const { createLibraryService } = await import('../server/library-service.ts');
    library = createLibraryService(target, apiKey);
  }

  const apiProxy = createProxyMiddleware({
    target: target.href,
    changeOrigin: true,
    // Express removes the mount path from req.url.
    pathRewrite: (_path, req) => req.originalUrl,
    on: {
      proxyReq(proxyReq, req) {
        // The WebAPI auth routes only accept session authentication.
        if (apiKey && !req.originalUrl.startsWith('/api/v2/auth/')) {
          proxyReq.setHeader('Authorization', `Bearer ${apiKey}`);
        }
      },
    },
  });

  app.use('/api/library/v1', (req, res) => {
    if (!library) {
      res.sendStatus(404);
      return;
    }
    if (!isAllowedRequest(req, allowedOrigins, internalMcpToken)) {
      res.sendStatus(403);
      return;
    }
    return library.handle(req, res);
  });

  app.use('/api/v2', (req, res, next) => {
    const allowed = isAllowedRequest(req, allowedOrigins, internalMcpToken);
    // qBittorrent skips its CSRF check for bearer-authenticated requests.
    if (apiKey && !allowed) {
      res.sendStatus(403);
      return;
    }
    next();
  }, apiProxy);

  if (mcpToken && internalMcpToken) {
    const [{ createQwbClient }, { createQwbMcpHttpHandler }] = await Promise.all([
      import('../server/mcp/client.ts'),
      import('../server/mcp/http.ts'),
    ]);
    const internalHost = host === '0.0.0.0' ? loopback : host === '::' ? '[::1]' : urlHost;
    const client = createQwbClient({
      baseUrl: `http://${internalHost}:${port}`,
      fetch: (url, init) => {
        const headers = new Headers(init.headers);
        headers.set(internalMcpHeader, internalMcpToken.toString());
        return fetch(url, { ...init, headers });
      },
    });
    app.all('/mcp', createQwbMcpHttpHandler({ client, token: mcpToken, allowedOrigins: allowedOrigins.values() }));
  } else {
    app.all('/mcp', (_req, res) => res.sendStatus(404));
  }

  if (staticMode) {
    const { fileURLToPath } = await import('node:url');
    app.use(express.static(fileURLToPath(new URL('../dist/', import.meta.url))));
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vitePort = port + 1;
    const vite = await createViteServer({
      server: { host: loopback, port: vitePort, strictPort: true },
      appType: 'spa',
    });
    await vite.listen();
    app.use(createProxyMiddleware({
      target: `http://${loopback}:${vitePort}`,
      changeOrigin: true,
      ws: true,
    }));
  }

  const server = app.listen(port, host, () => {
    console.log(`QWB running at ${proxyUrl}`);
    console.log(`Forwarding /api/v2 requests to ${target.origin}${target.pathname}`);
    if (mcpToken) console.log('MCP Streamable HTTP enabled at /mcp');
    library?.start();
  });
  server.once('close', () => {
    library?.close().catch((error) => {
      console.error('Failed to close the library:', error);
      process.exitCode = 1;
    });
  });
  if (staticMode) {
    process.once('SIGTERM', () => server.close());
    process.once('SIGINT', () => server.close());
  }
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
