/**
 * Minimal in-process Asana API mock for the integration tests.
 * Emulates /workspaces, /projects, /tasks?project=, /tasks/:gid/stories with
 * opt_fields projection, offset pagination and optional 429 injection.
 */
const http = require('http');
const { URL } = require('url');

const DAY = 86400000;
const SECTIONS = ['Onboarding Phase', 'Mockup Phase', 'Development Phase', 'Launch'];
const TASK_NAMES = {
  'Onboarding Phase': ['Kickoff call', 'Collect client assets'],
  'Mockup Phase': ['Homepage comp', 'Client feedback'],
  'Development Phase': ['Theme setup', 'Contact form'],
  Launch: ['DNS cutover', 'Site Launch'],
};

function buildData({ now = Date.parse('2026-11-16T15:00:00Z') } = {}) {
  let gidCounter = 5000;
  const gid = () => String(++gidCounter);
  const projects = [];
  const tasksByProject = {};
  const storiesByTask = {};

  const specs = [
    { name: 'Acme Plumbing', type: 'Small Website', price: 4500, launched: true },
    { name: 'Bald Eagle Dental', type: 'Large Website', price: '$12,000', launched: true, repeat: 15 }, // >100 tasks
    { name: 'Centre Hall Bakery', type: 'Landing Page', price: null, launched: false },
    { name: 'Ticket Requests', type: 'Small Website', price: 1, launched: true }, // skip list
    { name: '  scrum   BOARD ', type: 'Small Website', price: 1, launched: true }, // skip list, case/space
    { name: 'Selinsgrove (+Williamsport, Bloomsburg) Station Websites', type: 'Small Website', price: 1, launched: true },
    { name: 'Archived Co', type: 'Small Website', price: 1, launched: true, archived: true },
  ];

  specs.forEach((spec, i) => {
    const p = {
      gid: gid(),
      name: spec.name,
      archived: Boolean(spec.archived),
      custom_fields: [
        { gid: '1', name: 'Type', display_value: spec.type },
        typeof spec.price === 'number'
          ? { gid: '2', name: 'Sale Price', number_value: spec.price, display_value: String(spec.price) }
          : { gid: '2', name: 'Sale Price', number_value: null, display_value: spec.price },
        { gid: '3', name: 'E-commerce', display_value: 'No' },
      ],
    };
    projects.push(p);
    const start = now - (100 + i * 10) * DAY;
    const tasks = [];
    SECTIONS.forEach((section, si) => {
      for (let r = 0; r < (spec.repeat || 1); r++) {
        for (const tn of TASK_NAMES[section]) {
          const created = start + si * 14 * DAY + r * 1000;
          const done = spec.launched || si < 2;
          const completed = done ? created + 10 * DAY : null;
          const t = {
            gid: gid(),
            name: spec.repeat ? `${tn} ${r}` : tn,
            created_at: new Date(created).toISOString(),
            completed: done,
            completed_at: completed ? new Date(completed).toISOString() : null,
            due_on: null,
            start_at: null,
            start_on: null,
            custom_fields: [{ gid: '9', name: 'Big', enum_options: new Array(20).fill({ name: 'x' }) }],
            projects: [{ gid: p.gid, name: p.name }],
            memberships: [
              { project: { gid: '999', name: 'Other project' }, section: { name: 'Backlog' } },
              { project: { gid: p.gid, name: p.name }, section: { name: section } },
            ],
          };
          tasks.push(t);
          const iso = (ms) => new Date(ms).toISOString();
          storiesByTask[t.gid] = [
            { created_at: iso(created), resource_subtype: 'added_to_project', type: 'system', text: 'added this task to X' },
            { created_at: iso(created + DAY), resource_subtype: 'comment_added', type: 'comment', text: 'Not sure what to do here yet' },
            { created_at: iso(created + 2 * DAY), resource_subtype: 'assigned', type: 'system', text: 'assigned to Jane' },
            ...(completed ? [{ created_at: iso(completed), resource_subtype: 'marked_complete', type: 'system', text: 'marked this task complete' }] : []),
          ];
        }
      }
    });
    tasksByProject[p.gid] = tasks;
  });
  return { projects, tasksByProject, storiesByTask };
}

function project(obj, optFields) {
  if (!optFields) return { gid: obj.gid, name: obj.name };
  const top = new Set(optFields.split(',').map((f) => f.split('.')[0]));
  const out = { gid: obj.gid };
  for (const k of top) if (k in obj) out[k] = obj[k];
  return out;
}

function startMockAsana({ token = 'test-token', rateLimitEvery = 0 } = {}) {
  const data = buildData();
  const stats = { requests: 0, byRoute: {}, rateLimited: 0 };
  const state = { rateLimitEvery, failAll: false };
  let n = 0;

  const server = http.createServer((req, res) => {
    stats.requests++;
    const u = new URL(req.url, 'http://x');
    const route = u.pathname.replace(/\d+/g, ':id');
    stats.byRoute[route] = (stats.byRoute[route] || 0) + 1;
    const q = Object.fromEntries(u.searchParams);
    const send = (code, body, headers = {}) => {
      res.writeHead(code, { 'content-type': 'application/json', ...headers });
      res.end(JSON.stringify(body));
    };
    if (state.failAll) return send(503, { errors: [{ message: 'down' }] });
    if (req.headers.authorization !== `Bearer ${token}`) return send(401, { errors: [{ message: 'Not Authorized' }] });
    if (state.rateLimitEvery && ++n % state.rateLimitEvery === 0) {
      stats.rateLimited++;
      return send(429, { errors: [{ message: 'Rate Limited' }] }, { 'retry-after': '0' });
    }
    const paginate = (list) => {
      const limit = q.limit ? Math.min(100, +q.limit) : null;
      if (!limit && list.length > 100) return send(400, { errors: [{ message: 'The result is too large. You should use pagination' }] });
      const off = q.offset ? +Buffer.from(q.offset, 'base64').toString() : 0;
      const slice = (limit ? list.slice(off, off + limit) : list).map((o) => project(o, q.opt_fields));
      const next = limit && off + limit < list.length ? { offset: Buffer.from(String(off + limit)).toString('base64') } : null;
      return send(200, { data: slice, next_page: next });
    };
    if (u.pathname === '/workspaces') return paginate([{ gid: '1', name: 'WS' }]);
    if (u.pathname === '/projects') return paginate(q.workspace === '1' ? data.projects : []);
    if (u.pathname === '/tasks' && q.project) {
      const list = data.tasksByProject[q.project];
      return list ? paginate(list) : send(404, { errors: [{ message: 'not found' }] });
    }
    const m = u.pathname.match(/^\/tasks\/(\d+)\/stories$/);
    if (m && data.storiesByTask[m[1]]) return paginate(data.storiesByTask[m[1]]);
    return send(404, { errors: [{ message: 'no route' }] });
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ url: `http://127.0.0.1:${port}`, data, stats, state, close: () => new Promise((r) => server.close(r)) });
    });
  });
}

module.exports = { startMockAsana, buildData };
