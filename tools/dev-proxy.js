import { randomBytes, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { isIP } from 'node:net';
import express from 'express';
import { createProxyMiddleware } from 'http-proxy-middleware';
import { GlobalSearchError, createGlobalSearch } from '../server/global-search.ts';
import { createGoWorker } from '../server/go-worker.ts';
import { createLibraryDiscover, readDiscoverQuery } from '../server/library-discover.ts';
import { MediaProviderError } from '../server/media-providers.ts';
import { createMonitoring } from '../server/monitoring.ts';
import { QbittorrentLiveError, createQbittorrentLive } from '../server/qbittorrent-live.ts';
import { readQwbConfig } from '../server/runtime-config.ts';

const loopback = '127.0.0.1';
const ipv6Loopback = '::1';
const staticMode = process.argv.includes('--static');
const workerMode = process.argv.includes('--go-worker');
const internalMcpHeader = 'x-qwb-mcp-internal';

function readSeconds(settings, name, defaultSeconds) {
  const seconds = Number(settings[name]?.trim() || defaultSeconds);
  const milliseconds = seconds * 1000;
  if (!Number.isInteger(seconds) || seconds < 1 || milliseconds > 2147483647) {
    throw new Error(`${name} must be a positive number of whole seconds within the timer limit.`);
  }
  return milliseconds;
}

function sendDiscoverError(res, error, message) {
  if (error instanceof MediaProviderError && error.status === 429) {
    res.set('Retry-After', String(Math.ceil((error.retryAfterMs ?? 60_000) / 1000)));
    return res.status(429).json({ error: 'TMDB is temporarily rate limiting requests. Try again shortly.' });
  }
  return res.status(502).json({ error: message });
}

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
  const worker = workerMode ? createGoWorker(process.env) : undefined;
  if (worker) delete process.env.QWB_GO_WORKER_TOKEN;
  const { settings, loadedPath } = readQwbConfig();
  if (loadedPath) console.log(`Loaded QWB configuration from ${loadedPath}`);

  const configuredBindHost = settings.QWB_BIND_HOST?.trim();
  const host = configuredBindHost || loopback;
  const urlHost = isIP(host) === 6 ? `[${host}]` : host;
  const port = Number(settings.QWB_PORT ?? 5173);
  if (!Number.isInteger(port) || port < 1 || port > (staticMode || worker ? 65535 : 65534)) {
    throw new Error('QWB_PORT must be a valid port');
  }
  const origin = URL.parse(settings.QWB_ORIGIN?.trim() || `http://localhost:${port}`);
  if (!origin || !['https:', 'http:'].includes(origin.protocol) || origin.href !== `${origin.origin}/`) {
    throw new Error('QWB_ORIGIN must be an HTTP or HTTPS origin');
  }

  const target = URL.parse(settings.QBITTORRENT_INSTANCE_URL?.trim() || '');
  if (!target || !['http:', 'https:'].includes(target.protocol) || target.username || target.password || target.search || target.hash) {
    throw new Error('QBITTORRENT_INSTANCE_URL must be an HTTP or HTTPS URL');
  }
  const apiKey = settings.QBITTORRENT_API_TOKEN?.trim();
  if (!apiKey) throw new Error('QBITTORRENT_API_TOKEN is required to connect QWB to qBittorrent');
  const intervalMs = readSeconds(settings, 'QWB_QBITTORRENT_POLL_INTERVAL_SECONDS', 1);
  const idleIntervalMs = readSeconds(settings, 'QWB_QBITTORRENT_IDLE_POLL_INTERVAL_SECONDS', 60);
  const activeWindowMs = readSeconds(settings, 'QWB_QBITTORRENT_ACTIVE_WINDOW_SECONDS', 30);

  const mcpToken = settings.QWB_MCP_HTTP_TOKEN?.trim();
  // Authenticate the MCP server's own API requests independently of the browser origin checks.
  const internalMcpToken = mcpToken && !worker ? Buffer.from(randomBytes(32).toString('hex')) : undefined;
  const app = express();
  let authentication;
  let requireQwbSession;
  if (worker) {
    app.use((req, res, next) => {
      if (!worker.authorize(req)) return res.sendStatus(401);
      next();
    });
    requireQwbSession = (_req, _res, next) => next();
  } else {
    const [{ fromNodeHeaders }, { createQwbAuthentication }] = await Promise.all([
      import('better-auth/node'),
      import('../server/auth.ts'),
    ]);
    authentication = await createQwbAuthentication({ origin: origin.origin, env: settings });
    requireQwbSession = async (req, res, next) => {
      if (authorizeInternalMcp(req, internalMcpToken)) return next();
      if (!isAllowedBrowserRequest(req, origin)) return res.sendStatus(403);
      const session = await authentication.getSession(fromNodeHeaders(req.headers));
      if (!session) return res.sendStatus(401);
      next();
    };
  }
  const localBrowserOrigin = !worker && origin.protocol === 'http:' && origin.hostname === 'localhost';
  if (localBrowserOrigin) {
    const suffix = origin.port ? `:${origin.port}` : '';
    const literalHosts = new Set([`${loopback}${suffix}`, `[${ipv6Loopback}]${suffix}`]);
    app.get(['/', '/index.html'], (req, res, next) => {
      if (!literalHosts.has(req.get('host'))) return next();
      res.set('Cache-Control', 'no-store').redirect(307, `${origin.origin}${req.originalUrl}`);
    });
  }
  app.get('/healthz', (_req, res) => res.sendStatus(200));
  if (authentication) {
    app.all('/api/auth/{*path}', (req, res) => {
      if (!isAllowedBrowserRequest(req, origin)) {
        return res.status(403).json({ code: 'WRONG_ORIGIN', message: `Open QWB at ${origin.origin} to check your session.` });
      }
      return authentication.handler(req, res);
    });
  }

  let library;
  if (settings.QWB_LIBRARY_ENABLED === '1') {
    const { createLibraryService } = await import('../server/library-service.ts');
    library = createLibraryService(target, apiKey, settings);
  }

  let monitoring;
  try {
    monitoring = createMonitoring({
      env: settings,
      getUnassociated: () => library?.unassociatedTotals() ?? null,
      maxSampleGapMs: Math.max(intervalMs, idleIntervalMs) + 5000,
    });
  } catch (error) {
    console.error('[monitoring] Could not open monitoring storage:', error);
  }
  let sampleRejected = false;
  function recordMonitoring(action) {
    try {
      action();
      sampleRejected = false;
    } catch (error) {
      if (!sampleRejected) console.error('[monitoring] Could not record sample:', error);
      sampleRejected = true;
    }
  }
  const live = createQbittorrentLive({
    target,
    apiKey,
    intervalMs,
    idleIntervalMs,
    activeWindowMs,
    onSnapshot(_data, time, upstream) {
      recordMonitoring(() => monitoring?.observe(upstream, time));
    },
    onDisconnected() {
      recordMonitoring(() => monitoring?.markDisconnected());
    },
  });

  function noteProxyActivity(_req, _res, next) {
    live.activity();
    next();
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

  const globalSearch = createGlobalSearch({ library: library?.searchEntries, torrents: () => live.read(0) });
  app.get('/api/search/v1', requireQwbSession, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const disconnected = new AbortController();
    const onClose = () => disconnected.abort();
    res.once('close', onClose);
    try {
      const results = await globalSearch(req.query.q ?? '', disconnected.signal);
      if (!disconnected.signal.aborted) return res.json(results);
    } catch (error) {
      if (disconnected.signal.aborted) return;
      if (error instanceof GlobalSearchError) return res.status(error.status).json({ error: error.message });
      console.error('[search] Could not search QWB:', error);
      return res.status(500).json({ error: 'Could not search QWB.' });
    } finally {
      res.off('close', onClose);
    }
  });

  const discover = createLibraryDiscover(settings);
  app.get('/api/discover/v1/regions', requireQwbSession, async (_req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      return res.json(await discover.regions());
    } catch (error) {
      return sendDiscoverError(res, error, 'Could not load regions from TMDB.');
    }
  });

  app.get('/api/discover/v1', requireQwbSession, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    let query;
    try {
      query = readDiscoverQuery(req.query);
    } catch (error) {
      return res.status(400).json({ error: error.message });
    }
    const disconnected = new AbortController();
    const onClose = () => disconnected.abort();
    res.once('close', onClose);
    try {
      const page = await discover.browse(query);
      if (disconnected.signal.aborted) return;
      const memberships = library && page.items.length > 0
        ? await library.discoverMembership(query.kind, page.items.map(({ id }) => id), disconnected.signal)
        : undefined;
      if (disconnected.signal.aborted) return;
      return res.json({
        ...page,
        watchlistAvailable: library?.discoverWatchlistAvailable(query.kind) ?? false,
        items: page.items.map((item) => ({ ...item, membership: memberships?.get(item.id) ?? null })),
      });
    } catch (error) {
      if (disconnected.signal.aborted) return;
      return sendDiscoverError(res, error, 'Could not load this list from TMDB.');
    } finally {
      res.off('close', onClose);
    }
  });

  app.put('/api/discover/v1/watchlist/:kind/:id', requireQwbSession, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const { kind, id: rawId } = req.params;
    const id = Number(rawId);
    if ((kind !== 'movie' && kind !== 'show') || !/^[1-9]\d*$/.test(rawId) || !Number.isSafeInteger(id)) {
      return res.status(400).json({ error: 'Select a valid TMDB movie or TV show.' });
    }
    if (!library?.discoverWatchlistAvailable(kind)) {
      return res.status(503).json({ error: 'The watchlist for this type of media is unavailable.' });
    }
    try {
      const membership = await library.addDiscoverToWatchlist(kind, id);
      return res.json({ membership });
    } catch (error) {
      const { MediaCatalogError } = await import('../server/media-catalog.ts');
      if (error instanceof MediaCatalogError) return res.status(error.status).json({ error: error.message });
      return res.status(502).json({ error: 'Could not add this title to the watchlist.' });
    }
  });

  app.get('/api/monitoring/v1', requireQwbSession, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const period = req.query.period ?? 'minute';
    if (period !== 'minute' && period !== 'hour' && period !== 'day') {
      return res.status(400).json({ error: 'Choose minute, hour, or day.' });
    }
    if (!monitoring) {
      return res.status(503).json({ error: 'Monitoring storage is unavailable. Check the QWB server logs.' });
    }
    try {
      return res.json(await monitoring.report(period, live.status()));
    } catch (error) {
      console.error('[monitoring] Could not load metrics:', error);
      return res.status(503).json({ error: 'Could not load monitoring data. Check the QWB server logs.' });
    }
  });

  app.use('/api/v2/auth', (_req, res) => res.sendStatus(404));
  app.get('/api/v2/sync/maindata', requireQwbSession, noteProxyActivity, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const rid = typeof req.query.rid === 'string' ? Number(req.query.rid) : 0;
    try {
      return res.json(await live.read(Number.isSafeInteger(rid) && rid > 0 ? rid : 0));
    } catch (error) {
      if (error instanceof QbittorrentLiveError) return res.status(error.status).json({ error: error.message });
      throw error;
    }
  });
  app.use('/api/v2', requireQwbSession, noteProxyActivity, apiProxy);

  if (mcpToken) {
    const [{ createQwbClient }, { createQwbMcpHttpHandler }] = await Promise.all([
      import('../server/mcp/client.ts'),
      import('../server/mcp/http.ts'),
    ]);
    const internalHost = host === '0.0.0.0' ? loopback : host === '::' ? '[::1]' : urlHost;
    const client = createQwbClient(worker ? {
      baseUrl: worker.baseUrl,
      fetch: worker.fetch,
    } : {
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

  if (staticMode && !worker) {
    const { fileURLToPath } = await import('node:url');
    app.use(express.static(fileURLToPath(new URL('../dist/', import.meta.url))));
  } else if (!worker) {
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

  const bindings = worker ? [worker.listen(createServer(app))] : [listen(app, port, host)];
  if (!configuredBindHost && localBrowserOrigin) {
    bindings.push(listen(app, port, ipv6Loopback, true));
  }
  const servers = (await Promise.all(bindings)).filter(Boolean);
  console.log(worker ? 'QWB compatibility worker listening on its private socket' : `QWB running at ${origin.origin}`);
  console.log(`Forwarding /api/v2 requests to ${target.origin}${target.pathname}`);
  console.log(`qBittorrent polling: ${intervalMs / 1000}s active, ${idleIntervalMs / 1000}s idle after ${activeWindowMs / 1000}s without proxy requests`);
  if (mcpToken) console.log('MCP Streamable HTTP enabled at /mcp');
  library?.start();
  live.start();

  Promise.all(servers.map((server) => once(server, 'close'))).then(async () => {
    live.close();
    authentication?.close();
    try {
      monitoring?.close();
    } finally {
      await library?.close();
    }
  }).catch((error) => {
    console.error('Failed to close QWB:', error);
    process.exitCode = 1;
  });
  if (staticMode || worker) {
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
