const test = require('node:test');
const assert = require('node:assert/strict');

const H = require('../server/heuristics');
const { canReuseEnrichment } = require('../server/refresh');
const { isValidGid } = require('../server/cache-store');
const { retryDelayMs, isRetryable } = require('../server/asana');
const { loadConfig } = require('../server/config');

const t0 = '2026-01-01T12:00:00.000Z';
const at = (minutes) => new Date(Date.parse(t0) + minutes * 60_000).toISOString();

test('comments count as activity even when they contain skip words', () => {
  const stories = [
    { created_at: at(0), resource_subtype: 'added_to_project', text: 'added this task to Project' },
    { created_at: at(60), resource_subtype: 'comment_added', type: 'comment', text: 'Not sure what to do with the backlog' },
    { created_at: at(120), resource_subtype: 'assigned', text: 'assigned to Jane' },
  ];
  assert.equal(H.findFirstMeaningfulActivity(stories, t0), at(60));
});

test('system stories with skip words and early section placement are ignored', () => {
  const stories = [
    { created_at: at(1), resource_subtype: 'section_changed', text: 'moved this task from Untitled to Mockup' }, // within 5 min
    { created_at: at(30), resource_subtype: 'section_changed', text: 'moved this task to To Do' },
    { created_at: at(40), resource_subtype: 'due_date_changed', text: 'changed the due date to Jan 5' },
    { created_at: at(50), resource_subtype: 'enum_custom_field_changed', text: 'changed Status to Not Started' },
    { created_at: at(70), resource_subtype: 'section_changed', text: 'moved this task to Development' },
  ];
  assert.equal(H.findFirstMeaningfulActivity(stories, t0), at(70));
  assert.equal(H.findFirstMeaningfulActivity([], t0), null);
});

test('first assignment ignores comments and unassignments', () => {
  const stories = [
    { created_at: at(5), resource_subtype: 'comment_added', type: 'comment', text: 'this should be assigned to Bob' },
    { created_at: at(6), resource_subtype: 'unassigned', text: 'unassigned from Bob' },
    { created_at: at(7), resource_subtype: 'assigned', text: 'assigned to Jane' },
  ];
  assert.equal(H.findFirstAssignment(stories), at(7));
  assert.equal(H.findFirstAssignment(stories.slice(0, 2)), null);
});

test('section is taken from the membership in the current project', () => {
  const task = {
    memberships: [
      { project: { gid: '1' }, section: { name: 'Backlog' } },
      { project: { gid: '2' }, section: { name: 'Mockup Phase' } },
    ],
  };
  assert.equal(H.sectionForProject(task, '2'), 'Mockup Phase');
  assert.equal(H.sectionForProject({}, '2'), null);
});

test('launch task detection', () => {
  for (const yes of ['Site Launch', 'Go Live!', 'go-live checklist done', 'Project Completed', 'Completed']) {
    assert.ok(H.isLaunchName(yes), yes);
  }
  for (const no of ['Onboarding Completed', 'QA completed', 'Checklist completed', 'Homepage comp']) {
    assert.ok(!H.isLaunchName(no), no);
  }
});

test('skip list matching ignores case and extra whitespace', () => {
  assert.ok(H.isSkippedProject('Ticket Requests'));
  assert.ok(H.isSkippedProject('  scrum   BOARD '));
  assert.ok(H.isSkippedProject('Selinsgrove (+Williamsport, Bloomsburg) Station Websites'));
  assert.ok(!H.isSkippedProject('Acme Plumbing'));
});

test('computeProjectDurations: launch, in-progress and weekly revenue', () => {
  const now = Date.parse('2026-06-01T00:00:00Z');
  const projects = [
    { gid: '1', name: 'Done Co', custom_fields: [{ name: 'Sale Price', number_value: 7000 }, { name: 'Type', display_value: 'Small Website' }] },
    { gid: '2', name: 'Wip Co', custom_fields: [{ name: 'Sale Price', display_value: '$3,500' }] },
    { gid: '3', name: 'Ticket Requests', custom_fields: [] },
    { gid: '4', name: 'Quick Co', custom_fields: [{ name: 'Sale Price', number_value: 1000 }] },
  ];
  const tasks = {
    1: [
      { name: 'Kickoff', created_at: '2026-01-01T00:00:00Z', completed: true, completed_at: '2026-01-02T00:00:00Z' },
      { name: 'Pre-launch QA', created_at: '2026-01-05T00:00:00Z', completed: true, completed_at: '2026-02-01T00:00:00Z' },
      { name: 'Site Launch', created_at: '2026-01-05T00:00:00Z', completed: true, completed_at: '2026-03-12T00:00:00Z' },
    ],
    2: [{ name: 'Kickoff', created_at: '2026-05-01T00:00:00Z', completed: false }],
    3: [{ name: 'Site Launch', created_at: '2026-01-01T00:00:00Z', completed: true, completed_at: '2026-02-01T00:00:00Z' }],
    4: [
      { name: 'Kickoff', created_at: '2026-01-01T00:00:00Z', completed: true, completed_at: '2026-01-02T00:00:00Z' },
      { name: 'Launch', created_at: '2026-01-01T00:00:00Z', completed: true, completed_at: '2026-01-08T00:00:00Z' },
    ],
  };
  const out = H.computeProjectDurations(projects, tasks, { now });
  const byName = Object.fromEntries(out.map((p) => [p.name, p]));
  assert.deepEqual(Object.keys(byName).sort(), ['Done Co', 'Quick Co', 'Wip Co']);
  assert.equal(byName['Done Co'].duration, 70); // latest launch-like task wins
  assert.equal(byName['Done Co'].type, 'Small Website');
  assert.equal(byName['Done Co'].weeklyRevenue, 7000 / 10);
  assert.equal(byName['Wip Co'].inProgress, true);
  assert.equal(byName['Wip Co'].duration, 31);
  assert.equal(byName['Wip Co'].salePrice, 3500);
  assert.equal(byName['Quick Co'].weeklyRevenue, undefined); // < 14 days
});

test('incremental enrichment reuse rules', () => {
  const v = H.ENRICH_VERSION;
  assert.ok(canReuseEnrichment({ _enrich_v: v, first_activity_at: 'a', assigned_at: 'b' }, { completed: false }));
  assert.ok(!canReuseEnrichment({ _enrich_v: v - 1, first_activity_at: 'a', assigned_at: 'b' }, { completed: false }));
  assert.ok(!canReuseEnrichment({ _enrich_v: v, first_activity_at: 'a', assigned_at: null }, { completed: false }));
  assert.ok(
    canReuseEnrichment(
      { _enrich_v: v, first_activity_at: 'a', assigned_at: null, completed: true, completed_at: 'x' },
      { completed: true, completed_at: 'x' }
    )
  );
  assert.ok(!canReuseEnrichment(undefined, { completed: true }));
});

test('project gids are validated before touching the filesystem', () => {
  assert.ok(isValidGid('1203456789'));
  for (const bad of ['../../package', '..%2Fx', '', '12a', '1/2', '1.json']) assert.ok(!isValidGid(bad), bad);
});

test('retries honor Retry-After and only retry transient failures', () => {
  const rateLimited = { response: { status: 429, headers: { 'retry-after': '7' } } };
  const delay = retryDelayMs(rateLimited, 0);
  assert.ok(delay >= 7000 && delay < 7300, String(delay));
  assert.ok(isRetryable(rateLimited));
  assert.ok(isRetryable({ response: { status: 503 } }));
  assert.ok(isRetryable({ code: 'ECONNRESET' }));
  assert.ok(!isRetryable({ response: { status: 401 } }));
  assert.ok(!isRetryable({ response: { status: 404 } }));
});

test('config parsing', () => {
  const c = loadConfig({ PORT: '9000', REFRESH_INTERVAL_HOURS: '5', ALLOWED_EMAIL_DOMAINS: 'A.com, b.com' }, { readFrontendEnv: false });
  assert.equal(c.port, 9000); // a number, so it can't turn into "90001"
  assert.equal(c.refreshIntervalMs, 5 * 3600_000);
  assert.deepEqual(c.auth.allowedDomains, ['a.com', 'b.com']);
  assert.equal(loadConfig({}, { readFrontendEnv: false }).refreshIntervalHours, 48);
  assert.equal(loadConfig({ REFRESH_INTERVAL_DAYS: '1' }, { readFrontendEnv: false }).refreshIntervalHours, 24);
});
