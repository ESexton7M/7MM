/**
 * Server-side Google sign-in.
 *
 * The browser gets a Google ID token from Google Identity Services and posts
 * it to /api/auth/google. The server verifies it (signature, audience,
 * expiry), checks the email against ALLOWED_EMAIL_DOMAINS / ALLOWED_EMAILS
 * and issues a signed, httpOnly session cookie. /api/cache/* requires that
 * cookie whenever auth is enabled.
 *
 * Previously the sign-in screen only toggled a React state flag and the
 * data API was open to anyone who knew the URL.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const express = require('express');

const COOKIE_NAME = 'sid';

function b64url(buf) {
  return Buffer.from(buf).toString('base64url');
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const k = part.slice(0, idx).trim();
    if (!k) continue;
    try {
      out[k] = decodeURIComponent(part.slice(idx + 1).trim());
    } catch {
      /* ignore malformed cookie */
    }
  }
  return out;
}

/**
 * Sessions must validate in every app process (Passenger may run several),
 * so a per-process random secret won't do. Use SESSION_SECRET if set;
 * otherwise create one next to the cache and reuse it.
 */
function resolveSessionSecret(configured, cacheDir, log) {
  if (configured) return configured;
  const file = path.join(cacheDir, '.session-secret');
  try {
    return fs.readFileSync(file, 'utf8').trim();
  } catch {
    /* create below */
  }
  fs.mkdirSync(cacheDir, { recursive: true });
  const secret = crypto.randomBytes(32).toString('hex');
  try {
    fs.writeFileSync(file, secret, { flag: 'wx', mode: 0o600 });
    log.warn(`[auth] SESSION_SECRET not set - generated one at ${file}`);
    return secret;
  } catch (err) {
    if (err.code === 'EEXIST') return fs.readFileSync(file, 'utf8').trim(); // another process won the race
    throw err;
  }
}

function defaultVerifier(clientId) {
  // Lazy require so the dependency is only loaded when auth is enabled.
  const { OAuth2Client } = require('google-auth-library');
  const client = new OAuth2Client(clientId);
  return async (idToken) => {
    const ticket = await client.verifyIdToken({ idToken, audience: clientId });
    return ticket.getPayload();
  };
}

function createAuth({ authConfig, cacheDir, log = console, verifyIdToken }) {
  const { googleClientId, allowedDomains, allowedEmails } = authConfig;
  const enabled = Boolean(googleClientId) && !authConfig.disabled;
  const ttlMs = authConfig.sessionTtlHours * 3_600_000;
  const hasAllowlist = allowedDomains.length > 0 || allowedEmails.length > 0;

  if (authConfig.disabled) {
    log.warn('[auth] AUTH_DISABLED is set - the dashboard API is open to anyone who can reach it');
  } else if (!googleClientId) {
    log.warn(
      '[auth] No GOOGLE_CLIENT_ID configured - sign-in is off and the dashboard API is open to anyone who can reach it'
    );
  } else if (!hasAllowlist) {
    log.warn(
      '[auth] ALLOWED_EMAIL_DOMAINS / ALLOWED_EMAILS not set - ANY Google account can sign in. ' +
        'Set ALLOWED_EMAIL_DOMAINS=yourcompany.com to restrict access.'
    );
  }

  const secret = enabled ? resolveSessionSecret(authConfig.sessionSecret, cacheDir, log) : '';
  const verify = enabled ? verifyIdToken || defaultVerifier(googleClientId) : null;

  function sign(payload) {
    const body = b64url(JSON.stringify(payload));
    const mac = b64url(crypto.createHmac('sha256', secret).update(body).digest());
    return `${body}.${mac}`;
  }

  function unsign(token) {
    if (!token || typeof token !== 'string') return null;
    const [body, mac] = token.split('.');
    if (!body || !mac) return null;
    const expected = b64url(crypto.createHmac('sha256', secret).update(body).digest());
    const a = Buffer.from(mac);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    try {
      const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
      if (!payload.exp || payload.exp < Date.now()) return null;
      return payload;
    } catch {
      return null;
    }
  }

  function isAllowed(claims) {
    const email = String(claims.email || '').toLowerCase();
    if (!email || claims.email_verified === false || claims.email_verified === 'false') return false;
    if (!hasAllowlist) return true;
    if (allowedEmails.includes(email)) return true;
    const domain = email.split('@')[1] || '';
    const hd = String(claims.hd || '').toLowerCase();
    return allowedDomains.some((d) => d === domain || d === hd);
  }

  function cookieOptions(req) {
    return {
      httpOnly: true,
      sameSite: 'lax',
      secure: req.secure,
      path: '/',
      maxAge: ttlMs,
    };
  }

  /** Populates req.user from the session cookie (no-op when auth is off). */
  function attachUser(req, _res, next) {
    if (enabled) {
      const session = unsign(parseCookies(req.headers.cookie)[COOKIE_NAME]);
      if (session) req.user = { email: session.email, name: session.name, picture: session.picture };
    }
    next();
  }

  function requireAuth(req, res, next) {
    if (!enabled || req.user) return next();
    return res.status(401).json({ error: 'authentication required' });
  }

  const router = express.Router();

  router.get('/session', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({
      authRequired: enabled,
      authenticated: enabled ? Boolean(req.user) : true,
      user: req.user || null,
      googleClientId: googleClientId || null,
    });
  });

  router.post('/google', express.json({ limit: '16kb' }), async (req, res) => {
    if (!enabled) return res.status(400).json({ error: 'sign-in is not enabled on this server' });
    const credential = req.body && req.body.credential;
    if (!credential || typeof credential !== 'string') {
      return res.status(400).json({ error: 'missing credential' });
    }
    let claims;
    try {
      claims = await verify(credential);
    } catch (err) {
      log.warn(`[auth] rejected Google credential: ${err.message}`);
      return res.status(401).json({ error: 'invalid Google credential' });
    }
    if (!claims || !isAllowed(claims)) {
      log.warn(`[auth] sign-in refused for ${claims && claims.email}`);
      return res.status(403).json({ error: `${(claims && claims.email) || 'This account'} is not allowed to access this dashboard` });
    }
    const user = { email: claims.email, name: claims.name || claims.email, picture: claims.picture || null };
    res.cookie(COOKIE_NAME, sign({ ...user, exp: Date.now() + ttlMs }), cookieOptions(req));
    log.log(`[auth] signed in ${user.email}`);
    res.json({ authenticated: true, user });
  });

  router.post('/logout', (req, res) => {
    const { maxAge: _maxAge, ...opts } = cookieOptions(req);
    res.clearCookie(COOKIE_NAME, opts);
    res.json({ authenticated: false });
  });

  return { enabled, hasAllowlist, attachUser, requireAuth, router, sign, unsign, isAllowed, COOKIE_NAME };
}

module.exports = { createAuth, parseCookies };
