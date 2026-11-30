/**
 * Server configuration, read once from environment variables.
 *
 * Everything the server needs is resolved here so the rest of the code can
 * take a plain config object (which also makes it testable without touching
 * process.env).
 */

const path = require('path');
const fs = require('fs');
const dotenv = require('dotenv');

const ROOT_DIR = path.join(__dirname, '..');

function int(value, fallback) {
  const n = parseInt(value, 10);
  return Number.isFinite(n) ? n : fallback;
}

function list(value) {
  return String(value || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

function bool(value) {
  return /^(1|true|yes|on)$/i.test(String(value || '').trim());
}

/**
 * The Google OAuth client ID is public (it ships in the browser bundle), so
 * it is fine to read it from the frontend's analyzer/.env when the server
 * environment doesn't set GOOGLE_CLIENT_ID explicitly. That keeps existing
 * deployments working: if sign-in was configured for the browser, the server
 * now enforces it too.
 */
function readFrontendClientId() {
  try {
    const parsed = dotenv.parse(fs.readFileSync(path.join(ROOT_DIR, 'analyzer', '.env')));
    return parsed.VITE_GOOGLE_CLIENT_ID || '';
  } catch {
    return '';
  }
}

/**
 * @param env      environment variables (defaults to process.env)
 * @param options  { readFrontendEnv } - set false in tests so analyzer/.env
 *                 on the developer's machine doesn't leak into the config
 */
function loadConfig(env = process.env, { readFrontendEnv = true } = {}) {
  const refreshIntervalHours = env.REFRESH_INTERVAL_HOURS
    ? Math.max(1, int(env.REFRESH_INTERVAL_HOURS, 48))
    : Math.max(1, int(env.REFRESH_INTERVAL_DAYS, 2)) * 24;

  const cacheDir = env.CACHE_DIR
    ? path.resolve(env.CACHE_DIR)
    : path.join(ROOT_DIR, 'analyzer', 'server', 'cache');

  const googleClientId =
    env.GOOGLE_CLIENT_ID || env.VITE_GOOGLE_CLIENT_ID || (readFrontendEnv ? readFrontendClientId() : '');

  // PORT may be a number or (under some process managers) a pipe/socket
  // name. Only coerce to a number when it looks like one.
  const rawPort = env.PORT || '8080';
  const port = /^\d+$/.test(rawPort) ? parseInt(rawPort, 10) : rawPort;

  return {
    port,
    nodeEnv: env.NODE_ENV || 'production',

    asanaToken: env.ASANA_TOKEN || '',
    asanaApiBase: env.ASANA_API_BASE || 'https://app.asana.com/api/1.0',
    enrichConcurrency: Math.max(1, int(env.ENRICH_CONCURRENCY, 5)),

    refreshIntervalHours,
    refreshIntervalMs: refreshIntervalHours * 3_600_000,
    refreshSecret: env.REFRESH_SECRET || '',

    cacheDir,
    distDir: path.join(ROOT_DIR, 'analyzer', 'dist'),

    auth: {
      disabled: bool(env.AUTH_DISABLED),
      googleClientId,
      allowedDomains: list(env.ALLOWED_EMAIL_DOMAINS),
      allowedEmails: list(env.ALLOWED_EMAILS),
      sessionSecret: env.SESSION_SECRET || '',
      sessionTtlHours: Math.max(1, int(env.SESSION_TTL_HOURS, 168)),
    },

    corsOrigins: list(env.CORS_ORIGIN),
  };
}

module.exports = { loadConfig, ROOT_DIR };
