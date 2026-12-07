import { randomBytes, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { isIP } from 'node:net';
import { fromNodeHeaders } from 'better-auth/node';
import { config } from 'dotenv';
import express from 'express';
import { createProxyMiddleware } from 'http-proxy-middleware';
import { createQwbAuthentication } from '../server/auth.ts';

const loopback = '127.0.0.1';
const ipv6Loopback = '::1';
const staticMode = process.argv.includes('--static');
const internalMcpHeader = 'x-qwb-mcp-internal';

function authorizeInternalMcp(req, internalMcpToken) {
  const internalHeader = req.get(internalMcpHeader);
  delete req.headers[internalMcpHeader];
  if (!internalMcpToken || !internalHeader) return false;
  const supplied = Buffer.from(internalHeader);
  return supplied.length === internalMcpToken.length && timingSafeEqual(supplied, internalMcpToken);
}

function isAllowedBrowserRequest(req, origin) {
  const browserOrigin = req.get('origin');
  const referer = req.get('referer');
  const fetchSite = req.get('sec-fetch-site');

  return req.get('host')?.toLowerCase() === origin.host
    && (!browserOrigin || browserOrigin === origin.origin)
    && (!referer || referer.startsWith(`${origin.origin}/`))
    && (!fetchSite || fetchSite === 'same-origin' || fetchSite === 'none');
}

function listen(app, port, address, optional = false) {
  return new Promise((resolve, reject) => {
    const server = app.listen(port, address, (error) => {
      if (!error) return resolve(server);
      if (optional && ['EAFNOSUPPORT', 'EADDRNOTAVAIL'].includes(error.code)) return resolve(null);
      if (error.code === 'EADDRINUSE') {
        return reject(new Error(`QWB port ${port} is already in use on ${address}. Stop the other server or set QWB_PORT.`, { cause: error }));
      }
      reject(error);
    });
  });
}

async function startServer() {
  const { error } = config({ path: new URL('./.env', import.meta.url), quiet: true });
  if (error && error.code !== 'ENOENT') {
    throw error;
  }

  const configuredBindHost = process.env.QWB_BIND_HOST?.trim();
  const host = configuredBindHost || loopback;
  const urlHost = isIP(host) === 6 ? `[${host}]` : host;
  const port = Number(process.env.QWB_PORT ?? 5173);
  if (!Number.isInteger(port) || port < 1 || port > (staticMode ? 65535 : 65534)) {
    throw new Error('QWB_PORT must be a valid port');
  }
  const origin = URL.parse(process.env.QWB_ORIGIN?.trim() || `http://localhost:${port}`);
  if (!origin || !['https:', 'http:'].includes(origin.protocol) || origin.href !== `${origin.origin}/`) {
    throw new Error('QWB_ORIGIN must be an HTTP or HTTPS origin');
  }

  const target = URL.parse(process.env.QBITTORRENT_INSTANCE_URL?.trim() || '');
  if (!target || !['http:', 'https:'].includes(target.protocol) || target.username || target.password || target.search || target.hash) {
    throw new Error('QBITTORRENT_INSTANCE_URL must be an HTTP or HTTPS URL');
  }
  const apiKey = process.env.QBITTORRENT_API_TOKEN?.trim();
  if (!apiKey) throw new Error('QBITTORRENT_API_TOKEN is required to connect QWB to qBittorrent');

  const mcpToken = process.env.QWB_MCP_HTTP_TOKEN?.trim();
  // Authenticate the MCP server's own API requests independently of the browser origin checks.
  const internalMcpToken = mcpToken ? Buffer.from(randomBytes(32).toString('hex')) : undefined;
  const authentication = await createQwbAuthentication({ origin: origin.origin });
  const app = express();
  const localBrowserOrigin = origin.protocol === 'http:' && origin.hostname === 'localhost';
  if (localBrowserOrigin) {
    const suffix = origin.port ? `:${origin.port}` : '';
    const literalHosts = new Set([`${loopback}${suffix}`, `[${ipv6Loopback}]${suffix}`]);
    app.get(['/', '/index.html'], (req, res, next) => {
      if (!literalHosts.has(req.get('host'))) return next();
      res.set('Cache-Control', 'no-store').redirect(307, `${origin.origin}${req.originalUrl}`);
    });
  }
  app.get('/healthz', (_req, res) => res.sendStatus(200));
  app.all('/api/auth/{*path}', (req, res) => {
    if (!isAllowedBrowserRequest(req, origin)) {
      return res.status(403).json({ code: 'WRONG_ORIGIN', message: `Open QWB at ${origin.origin} to check your session.` });
    }
    return authentication.handler(req, res);
  });

  async function requireQwbSession(req, res, next) {
    if (authorizeInternalMcp(req, internalMcpToken)) return next();
    if (!isAllowedBrowserRequest(req, origin)) return res.sendStatus(403);
    const session = await authentication.getSession(fromNodeHeaders(req.headers));
    if (!session) return res.sendStatus(401);
    next();
  }

  let library;
  if (process.env.QWB_LIBRARY_ENABLED === '1') {
    const { createLibraryService } = await import('../server/library-service.ts');
    library = createLibraryService(target, apiKey);
  }

  const apiProxy = createProxyMiddleware({
    target: target.href,
    changeOrigin: true,
    // Express removes the mount path from req.url.
    pathRewrite: (_path, req) => req.originalUrl,
    on: {
      proxyReq(proxyReq) {
        proxyReq.removeHeader('Cookie');
        proxyReq.setHeader('Authorization', `Bearer ${apiKey}`);
      },
      proxyRes(proxyRes) {
        delete proxyRes.headers['set-cookie'];
      },
    },
  });

  app.use('/api/library/v1', requireQwbSession, (req, res) => {
    if (!library) {
      res.sendStatus(404);
      return;
    }
    return library.handle(req, res);
  });

  app.use('/api/v2/auth', (_req, res) => res.sendStatus(404));
  app.use('/api/v2', requireQwbSession, apiProxy);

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
    app.all('/mcp', createQwbMcpHttpHandler({ client, token: mcpToken, allowedOrigins: [origin.origin] }));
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

  const bindings = [listen(app, port, host)];
  if (!configuredBindHost && localBrowserOrigin) {
    bindings.push(listen(app, port, ipv6Loopback, true));
  }
  const servers = (await Promise.all(bindings)).filter(Boolean);
  console.log(`QWB running at ${origin.origin}`);
  console.log(`Forwarding /api/v2 requests to ${target.origin}${target.pathname}`);
  if (mcpToken) console.log('MCP Streamable HTTP enabled at /mcp');
  library?.start();

  Promise.all(servers.map((server) => once(server, 'close'))).then(async () => {
    authentication.close();
    await library?.close();
  }).catch((error) => {
    console.error('Failed to close QWB:', error);
    process.exitCode = 1;
  });
  if (staticMode) {
    const closeServers = () => {
      for (const server of servers) server.close();
    };
    process.once('SIGTERM', closeServers);
    process.once('SIGINT', closeServers);
  }
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
