/**
 * Asana Analytics Dashboard - server entry point (Plesk/Passenger "main").
 *
 * The server owns the Asana Personal Access Token and the cache:
 * it pulls projects/tasks/stories from Asana on a schedule (and on demand via
 * POST /api/cache/refresh), pre-computes the dashboard analysis, serves it
 * from /api/cache/* behind Google sign-in, and hosts the built frontend.
 * The browser never holds an Asana token and never calls Asana directly.
 *
 * Implementation lives in ./server:
 *   config.js       environment -> config object
 *   asana.js        Asana client (pagination, 429/5xx retries)
 *   heuristics.js   activity/launch detection, duration analysis (pure)
 *   cache-store.js  atomic JSON files + cross-process refresh lock
 *   refresh.js      refresh orchestration + scheduler
 *   auth.js         Google ID-token verification + session cookie
 *   index.js        Express app
 */

const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') });

const { loadConfig } = require('./server/config');
const { createServer } = require('./server');

const config = loadConfig();
const { app, store, refresher } = createServer(config);

module.exports = app;

store
  .ensureDirs()
  .catch((err) => console.error('[cache] init failed:', err))
  .then(() => refresher.startScheduler());

const server = app.listen(config.port, () => {
  console.log(`Asana Analytics Server listening on ${config.port}`);
  console.log(`Static files: ${config.distDir}`);
  console.log(`Cache directory: ${config.cacheDir}`);
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    // Don't silently hop to another port: the Vite dev proxy and any reverse
    // proxy in front of us expect this exact port.
    console.error(`Port ${config.port} is already in use. Stop the other process or set PORT.`);
  } else {
    console.error('Server error:', err);
  }
  process.exit(1);
});
