/**
 * Integration tests: real Express app + refresh pipeline against an
 * in-process Asana mock, with a temporary cache directory.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { loadConfig } = require('../server/config');
const { createServer } = require('../server');
const { startMockAsana } = require('./fixtures/mock-asana');

const silent = { log() {}, warn() {}, error() {} };

async function setup(t, { env = {}, mockOptions = {} } = {}) {
  const mock = await startMockAsana(mockOptions);
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dash-cache-'));
  const config = loadConfig(
    { ASANA_TOKEN: 'test-token', ASANA_API_BASE: mock.url, CACHE_DIR: cacheDir, ...env },
    { readFrontendEnv: false }
  );
  const verifyIdToken = async (token) => {
    if (token === 'good') return { email: 'erin@example.com', email_verified: true, name: 'Erin' };
    if (token === 'outsider') return { email: 'eve@gmail.com', email_verified: true };
    throw new Error('Invalid token signature');
  };
  const server = createServer(config, { log: silent, verifyIdToken });
  const http = await new Promise((resolve) => {
    const s = server.app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${http.address().port}`;
  t.after(async () => {
    await new Promise((r) => http.close(r));
    await mock.close();
    fs.rmSync(cacheDir, { recursive: true, force: true });
  });
  return { mock, cacheDir, config, server, base };
}

const json = async (res) => ({ status: res.status, body: await res.json().catch(() => null), res });

test('refresh builds the cache with sections, skip list and activity dates', async (t) => {
  const { server, base, mock } = await setup(t);
  const result = await server.refresher.run({ trigger: 'test' });
  assert.equal(result.ok, true);
  assert.equal(result.failed, 0);
  assert.equal(result.projectCount, 6); // archived project excluded

  const analyzed = (await json(await fetch(`${base}/api/cache/analyzed`))).body;
  assert.deepEqual(analyzed.map((p) => p.name).sort(), ['Acme Plumbing', 'Bald Eagle Dental', 'Centre Hall Bakery']);
  const wip = analyzed.find((p) => p.name === 'Centre Hall Bakery');
  assert.equal(wip.inProgress, true);
  assert.equal(analyzed.find((p) => p.name === 'Bald Eagle Dental').salePrice, 12000);

  const big = mock.data.projects.find((p) => p.name === 'Bald Eagle Dental');
  const tasks = (await json(await fetch(`${base}/api/cache/project/${big.gid}/tasks`))).body;
  assert.equal(tasks.length, 120); // paginated past 100
  assert.deepEqual([...new Set(tasks.map((x) => x.section))].sort(), [
    'Development Phase',
    'Launch',
    'Mockup Phase',
    'Onboarding Phase',
  ]);
  const one = tasks[0];
  assert.equal(Date.parse(one.first_activity_at) - Date.parse(one.created_at), 86400000); // the "to do" comment
  assert.equal(Date.parse(one.assigned_at) - Date.parse(one.created_at), 2 * 86400000);
  assert.equal(one.memberships, undefined); // not stored
  assert.equal(one.custom_fields, undefined); // task custom fields not fetched any more
});

test('second refresh reuses enrichment instead of re-reading stories', async (t) => {
  const { server, mock } = await setup(t);
  const first = await server.refresher.run({ trigger: 'test' });
  assert.ok(first.storyCalls > 100);
  const storiesBefore = mock.stats.byRoute['/tasks/:id/stories'];
  const second = await server.refresher.run({ trigger: 'test' });
  assert.equal(second.storyCalls, 0);
  assert.equal(mock.stats.byRoute['/tasks/:id/stories'], storiesBefore);
  const full = await server.refresher.run({ trigger: 'test', full: true });
  assert.equal(full.storyCalls, first.storyCalls);
});

test('rate limiting is retried instead of dropping data', async (t) => {
  const { server, mock } = await setup(t, { mockOptions: { rateLimitEvery: 15 } });
  const result = await server.refresher.run({ trigger: 'test' });
  assert.ok(mock.stats.rateLimited > 5, `rate limited ${mock.stats.rateLimited} times`);
  assert.equal(result.failed, 0);
  assert.equal(result.storyFailures, 0);
  assert.equal(result.asanaRetries, mock.stats.rateLimited);
});

test('a failed refresh keeps serving the previous data and reports the error', async (t) => {
  const { server, base, mock } = await setup(t);
  await server.refresher.run({ trigger: 'test' });
  mock.state.failAll = true;
  await assert.rejects(server.refresher.run({ trigger: 'test' }));
  const status = (await json(await fetch(`${base}/api/cache/status`))).body;
  assert.equal(status.hasData, true);
  assert.match(status.refreshError, /503/);
  assert.equal(status.refreshInProgress, false);
  const analyzed = await fetch(`${base}/api/cache/analyzed`);
  assert.equal(analyzed.status, 200);
  // and the scheduler backs off instead of hammering a failing API
  assert.equal(await server.refresher.isDue(), false);
});

test('only one refresh runs at a time', async (t) => {
  const { server, base } = await setup(t);
  const a = await server.refresher.start({ trigger: 'a' });
  const b = await server.refresher.start({ trigger: 'b' });
  assert.equal(a.started, true);
  assert.equal(b.started, false);
  const conflict = await fetch(`${base}/api/cache/refresh`, { method: 'POST' });
  assert.equal(conflict.status, 409);
  await a.done;
  const status = (await json(await fetch(`${base}/api/cache/status`))).body;
  assert.equal(status.refreshInProgress, false);
});

test('path traversal and unknown API routes are rejected', async (t) => {
  const { server, base } = await setup(t);
  await server.refresher.run({ trigger: 'test' });
  const traversal = await fetch(`${base}/api/cache/project/..%2F..%2F..%2F..%2Fpackage/tasks`);
  assert.equal(traversal.status, 400);
  assert.doesNotMatch(await traversal.text(), /asana-analytics-dashboard/);
  const unknown = await fetch(`${base}/api/nope`);
  assert.equal(unknown.status, 404);
  assert.match(unknown.headers.get('content-type'), /json/);
  // no wildcard CORS
  const cors = await fetch(`${base}/api/cache/analyzed`, { headers: { Origin: 'https://evil.example' } });
  assert.equal(cors.headers.get('access-control-allow-origin'), null);
});

test('with GOOGLE_CLIENT_ID set, the data API requires a verified, allowed sign-in', async (t) => {
  const { server, base } = await setup(t, {
    env: { GOOGLE_CLIENT_ID: 'cid', ALLOWED_EMAIL_DOMAINS: 'example.com', SESSION_SECRET: 'x'.repeat(32), REFRESH_SECRET: 'ops' },
  });
  await server.refresher.run({ trigger: 'test' });

  assert.equal((await fetch(`${base}/api/cache/analyzed`)).status, 401);
  assert.equal((await fetch(`${base}/api/cache/status`)).status, 401);
  assert.equal((await fetch(`${base}/api/health`)).status, 200); // health stays public

  const session0 = (await json(await fetch(`${base}/api/auth/session`))).body;
  assert.deepEqual(session0, { authRequired: true, authenticated: false, user: null, googleClientId: 'cid' });

  const post = (credential) =>
    fetch(`${base}/api/auth/google`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ credential }),
    });
  assert.equal((await post('forged')).status, 401);
  assert.equal((await post('outsider')).status, 403);

  const ok = await post('good');
  assert.equal(ok.status, 200);
  const cookie = ok.headers.get('set-cookie');
  assert.match(cookie, /sid=.*HttpOnly/i);
  assert.match(cookie, /SameSite=Lax/i);
  const sid = cookie.split(';')[0];

  const analyzed = await fetch(`${base}/api/cache/analyzed`, { headers: { cookie: sid } });
  assert.equal(analyzed.status, 200);
  const tampered = await fetch(`${base}/api/cache/analyzed`, { headers: { cookie: `${sid.slice(0, -2)}xx` } });
  assert.equal(tampered.status, 401);

  // refresh: session or REFRESH_SECRET
  assert.equal((await fetch(`${base}/api/cache/refresh`, { method: 'POST' })).status, 401);
  const viaSecret = await fetch(`${base}/api/cache/refresh`, { method: 'POST', headers: { 'x-refresh-secret': 'ops' } });
  assert.equal(viaSecret.status, 202);
  while ((await server.store.readLock())) await new Promise((r) => setTimeout(r, 20));
  const viaSession = await fetch(`${base}/api/cache/refresh`, { method: 'POST', headers: { cookie: sid } });
  assert.equal(viaSession.status, 202);
  while ((await server.store.readLock())) await new Promise((r) => setTimeout(r, 20));

  const out = await fetch(`${base}/api/auth/logout`, { method: 'POST', headers: { cookie: sid } });
  assert.match(out.headers.get('set-cookie'), /sid=;/);
});

test('without auth configured the API stays open (backwards compatible)', async (t) => {
  const { server, base } = await setup(t);
  await server.refresher.run({ trigger: 'test' });
  const session = (await json(await fetch(`${base}/api/auth/session`))).body;
  assert.equal(session.authRequired, false);
  assert.equal((await fetch(`${base}/api/cache/analyzed`)).status, 200);
});

test('an empty project list does not wipe an existing cache', async (t) => {
  const { server, base, mock } = await setup(t);
  await server.refresher.run({ trigger: 'test' });
  const saved = mock.data.projects.splice(0); // Asana suddenly returns nothing
  t.after(() => mock.data.projects.push(...saved));
  await assert.rejects(server.refresher.run({ trigger: 'test' }), /no projects/);
  const analyzed = (await json(await fetch(`${base}/api/cache/analyzed`))).body;
  assert.equal(analyzed.length, 3);
});
