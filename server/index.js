/**
 * Express application: auth, cache-backed read API, refresh triggers and
 * static hosting of the built frontend.
 */

const fs = require('fs');
const path = require('path');
const express = require('express');
const compression = require('compression');
const cors = require('cors');

const { createCacheStore, isValidGid } = require('./cache-store');
const { createRefresher } = require('./refresh');
const { createAuth } = require('./auth');

function formatDuration(ms) {
  const abs = Math.abs(ms);
  const hours = Math.floor(abs / 3_600_000);
  const minutes = Math.floor((abs % 3_600_000) / 60_000);
  return `${hours}h ${minutes}m`;
}

const iso = (ms) => (ms > 0 ? new Date(ms).toISOString() : null);

function createServer(config, { log = console, verifyIdToken, clientFactory } = {}) {
  const store = createCacheStore(config.cacheDir);
  const refresher = createRefresher({ config, store, log, clientFactory });
  const auth = createAuth({ authConfig: config.auth, cacheDir: config.cacheDir, log, verifyIdToken });

  // A cache is "stale" once it is older than the refresh interval plus a
  // grace period (a refresh takes a while to run). Stale data is still
  // served - an old dashboard beats an empty one - and flagged in /status.
  const staleAfterMs = config.refreshIntervalMs + Math.max(60 * 60_000, config.refreshIntervalMs * 0.1);

  const app = express();
  app.disable('x-powered-by');
  // Plesk/nginx terminates TLS in front of us; trust X-Forwarded-Proto so
  // req.secure (and therefore the Secure cookie flag) reflects the real scheme.
  app.set('trust proxy', true);

  app.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'X-Frame-Options': 'DENY',
    });
    next();
  });
  app.use(compression());
  if (config.corsOrigins.length) {
    app.use('/api', cors({ origin: config.corsOrigins, credentials: true }));
  }
  app.use(auth.attachUser);

  // ---------- auth ----------
  app.use('/api/auth', auth.router);

  // Refresh/clear may be triggered by a signed-in user or by a script that
  // knows REFRESH_SECRET. With neither auth nor a secret configured they stay
  // open, as before.
  function requireRefreshAuth(req, res, next) {
    if (config.refreshSecret && req.get('x-refresh-secret') === config.refreshSecret) return next();
    if (auth.enabled) {
      return req.user ? next() : res.status(401).json({ error: 'authentication required' });
    }
    if (config.refreshSecret) return res.status(401).json({ error: 'invalid refresh secret' });
    return next();
  }

  // ---------- health (public, no project data) ----------
  app.get('/api/health', async (req, res) => {
    try {
      const md = await store.getMetadata();
      const lock = await store.readLock();
      res.set('Cache-Control', 'no-store');
      res.json({
        status: 'healthy',
        timestamp: new Date().toISOString(),
        server: {
          uptimeSeconds: Math.floor(process.uptime()),
          environment: config.nodeEnv,
          nodeVersion: process.version,
        },
        config: {
          hasAsanaToken: Boolean(config.asanaToken),
          refreshIntervalHours: config.refreshIntervalHours,
          refreshSecretRequired: Boolean(config.refreshSecret),
          enrichConcurrency: config.enrichConcurrency,
          authEnabled: auth.enabled,
          authAllowlistConfigured: auth.hasAllowlist,
        },
        cache: {
          projectCount: md.projectCount || 0,
          lastUpdate: iso(md.projectsTimestamp),
          isStale: !md.projectsTimestamp || Date.now() - md.projectsTimestamp > staleAfterMs,
        },
        refresh: {
          inProgress: Boolean(lock),
          startedAt: lock ? iso(lock.startedAt) : null,
          lastError: md.lastError || null,
          lastErrorAt: iso(md.lastErrorAt),
          lastResult: md.lastResult || null,
          lastTrigger: md.lastRefreshTrigger || null,
        },
      });
    } catch (err) {
      log.error('[health] error:', err);
      res.status(500).json({ status: 'unhealthy', error: err.message });
    }
  });

  // ---------- cache API (requires sign-in when auth is enabled) ----------
  const cacheApi = express.Router();
  cacheApi.use(auth.requireAuth);
  cacheApi.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  cacheApi.get('/status', async (req, res) => {
    try {
      const md = await store.getMetadata();
      const lock = await store.readLock();
      const now = Date.now();
      const ts = md.projectsTimestamp || 0;
      const hasData = ts > 0;
      const isStale = hasData && now - ts > staleAfterMs;
      let expiresIn = null;
      if (hasData) {
        const remaining = config.refreshIntervalMs - (now - ts);
        expiresIn = remaining < 0 ? `Overdue by ${formatDuration(remaining)}` : formatDuration(remaining);
      }
      res.json({
        hasData,
        lastUpdated: iso(ts),
        lastRefresh: iso(md.lastRefresh),
        nextRefreshAt: hasData ? iso((md.lastSuccessStartedAt || ts) + config.refreshIntervalMs) : null,
        projectCount: md.projectCount || 0,
        expiresIn,
        isStale,
        isExpired: isStale, // kept for older frontends
        projectsValid: hasData,
        analyzedValid: (md.analyzedTimestamp || 0) > 0,
        refreshInProgress: Boolean(lock),
        refreshStartedAt: lock ? iso(lock.startedAt) : null,
        refreshError: md.lastError || null,
        hasToken: Boolean(config.asanaToken),
      });
    } catch (err) {
      log.error('[status] error:', err);
      res.status(500).json({ error: 'Failed to get cache status', message: err.message });
    }
  });

  async function sendCacheFile(res, file, notFoundMessage) {
    const raw = await store.readRaw(file);
    if (!raw) return res.status(404).json({ error: notFoundMessage });
    res.type('application/json').send(raw);
  }

  cacheApi.get('/projects', async (req, res, next) => {
    sendCacheFile(res, store.files.projects, 'Cache not found').catch(next);
  });

  cacheApi.get('/analyzed', async (req, res, next) => {
    sendCacheFile(res, store.files.analyzed, 'Cache not found').catch(next);
  });

  cacheApi.get('/project/:projectId/tasks', async (req, res, next) => {
    const gid = req.params.projectId;
    if (!isValidGid(gid)) return res.status(400).json({ error: 'invalid project id' });
    sendCacheFile(res, store.taskFile(gid), 'Project tasks cache not found').catch(next);
  });

  // Write endpoints: mounted ahead of the read router so a script holding
  // REFRESH_SECRET doesn't also need a browser session.
  const cacheWriteApi = express.Router();
  cacheWriteApi.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  cacheWriteApi.post('/refresh', requireRefreshAuth, async (req, res) => {
    if (!config.asanaToken) {
      return res.status(500).json({ error: 'ASANA_TOKEN is not configured on the server' });
    }
    try {
      const full = req.query.full === '1' || req.query.full === 'true';
      const r = await refresher.start({ trigger: req.user ? `manual:${req.user.email}` : 'manual', full });
      if (!r.started) return res.status(409).json({ error: 'Refresh already in progress' });
      r.done.catch(() => {}); // outcome is reported via /status
      res.status(202).json({ accepted: true, message: 'refresh started', startedAt: iso(r.startedAt), full });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  cacheWriteApi.delete('/clear', requireRefreshAuth, async (req, res) => {
    try {
      if (await store.readLock()) return res.status(409).json({ error: 'Refresh in progress' });
      for (const file of [store.files.projects, store.files.analyzed]) {
        await fs.promises.unlink(file).catch(() => {});
      }
      for (const gid of await store.listTaskFileGids()) await store.removeProjectTasks(gid);
      await store.writeJson(store.files.metadata, {});
      res.json({ success: true });
    } catch (err) {
      log.error('[clear] error:', err);
      res.status(500).json({ error: 'Failed to clear cache' });
    }
  });

  app.use('/api/cache', cacheWriteApi);
  app.use('/api/cache', cacheApi);

  // Unknown API routes get a JSON 404 instead of the SPA's index.html.
  app.use('/api', (req, res) => res.status(404).json({ error: 'not found' }));

  // ---------- frontend ----------
  const indexHtml = path.join(config.distDir, 'index.html');
  app.use(
    express.static(config.distDir, {
      index: false,
      setHeaders(res, filePath) {
        // Vite fingerprints everything under assets/, so it can be cached forever.
        if (filePath.includes(`${path.sep}assets${path.sep}`)) {
          res.set('Cache-Control', 'public, max-age=31536000, immutable');
        } else {
          res.set('Cache-Control', 'no-cache');
        }
      },
    })
  );
  app.get('*', (req, res) => {
    if (!fs.existsSync(indexHtml)) {
      return res.status(503).type('text').send('Frontend not built. Run `npm run build`.');
    }
    res.set('Cache-Control', 'no-cache');
    res.sendFile(indexHtml);
  });

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, _next) => {
    log.error('[server] unhandled error:', err);
    res.status(500).json({ error: 'internal error' });
  });

  return { app, store, refresher, auth };
}

module.exports = { createServer };
