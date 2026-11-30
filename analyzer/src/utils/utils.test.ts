import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { formatDate, parseLocalDate } from './dates';
import { mapToRequiredSection, getTaskPhase } from './phases';
import { sortProjectDurations, buildProjectData } from './dashboard';
import { calculateSkewness, calculateStatistics, formatCurrency } from './statistics';
import { computeSectionDuration, computeCondensedProject } from './sectionAnalysis';
import { shouldSkipProject, isWebsiteProject } from './projectFilter';
import type { ProjectDuration, Task } from '../types';

const task = (over: Partial<Task>): Task => ({
  gid: Math.random().toString(),
  name: 'Task',
  created_at: '2026-01-01T12:00:00.000Z',
  completed: true,
  completed_at: '2026-01-05T12:00:00.000Z',
  ...over,
});

describe('dates', () => {
  it('keeps calendar dates as-is instead of shifting them through UTC', () => {
    assert.equal(formatDate('2026-11-15'), '2026-11-15');
    assert.equal(formatDate(null), 'N/A');
    assert.equal(formatDate('garbage'), 'N/A');
  });
  it('parses date inputs as local days, with an inclusive end', () => {
    const end = parseLocalDate('2026-03-10', true)!;
    assert.equal(end.getDate(), 10);
    assert.equal(end.getHours(), 23);
    assert.equal(parseLocalDate('2026-03-10')!.getHours(), 0);
  });
});

describe('phases', () => {
  it('maps section names to phases', () => {
    assert.equal(mapToRequiredSection('Mockup Phase'), 'Mockup Phase');
    assert.equal(mapToRequiredSection('Website Build'), 'Development Phase'); // "build" used to hit the "ui" keyword
    assert.equal(mapToRequiredSection('UI review'), 'Mockup Phase');
    assert.equal(mapToRequiredSection('Phase 3'), 'Development Phase'); // used to read the "a" in "phase"
    assert.equal(mapToRequiredSection('Client Requests'), null);
  });
  it('uses the real Asana section and excludes non-phase sections', () => {
    assert.equal(getTaskPhase(task({ name: 'Homepage comp', section: 'Mockup Phase' })), 'Mockup Phase');
    assert.equal(getTaskPhase(task({ name: 'Kickoff call', section: 'Client Requests' })), null);
    // legacy cache without section info falls back to name inference
    assert.equal(getTaskPhase(task({ name: 'Site launch' })), 'Launch');
    assert.equal(getTaskPhase(task({ name: 'Something else' })), 'Onboarding Phase');
  });
});

describe('sorting', () => {
  const p = (name: string, over: Partial<ProjectDuration> = {}): ProjectDuration => ({
    name,
    duration: 10,
    created: '2026-01-01T00:00:00Z',
    completed: '',
    ...over,
  });
  it('puts projects without a completion date last in both directions', () => {
    const list = [p('wip'), p('old', { completed: '2026-02-01T00:00:00Z' }), p('new', { completed: '2026-03-01T00:00:00Z' })];
    assert.deepEqual(sortProjectDurations(list, 'completed-asc').map((x) => x.name), ['old', 'new', 'wip']);
    assert.deepEqual(sortProjectDurations(list, 'completed-desc').map((x) => x.name), ['new', 'old', 'wip']);
  });
  it('puts unpriced projects last', () => {
    const list = [p('na', { salePrice: 'N/A' }), p('cheap', { salePrice: 100 }), p('pricey', { salePrice: 900 })];
    assert.deepEqual(sortProjectDurations(list, 'price-desc').map((x) => x.name), ['pricey', 'cheap', 'na']);
    assert.deepEqual(sortProjectDurations(list, 'price-asc').map((x) => x.name), ['cheap', 'pricey', 'na']);
  });
  it('returns a copy', () => {
    const list = [p('b'), p('a')];
    sortProjectDurations(list, 'alpha-asc');
    assert.deepEqual(list.map((x) => x.name), ['b', 'a']);
  });
});

describe('statistics', () => {
  it('skewness matches Excel SKEW()', () => {
    // =SKEW(1,2,3,10) -> 1.763633... in Excel / Google Sheets
    assert.ok(Math.abs((calculateSkewness([1, 2, 3, 10])) - 1.7636) < 10 ** -3);
    assert.equal(calculateStatistics([]).count, 0);
  });
  it('formats currency without NaN', () => {
    assert.equal(formatCurrency(4500.4), '$4,500');
    assert.equal(formatCurrency('N/A'), 'N/A');
  });
});

describe('section analysis', () => {
  const project: ProjectDuration = { name: 'P', gid: '1', duration: 60, created: '2026-01-01T00:00:00.000Z', completed: '2026-03-01T00:00:00.000Z' };
  const tasks = [
    task({ section: 'Onboarding Phase', created_at: '2026-01-01T00:00:00Z', completed_at: '2026-01-10T00:00:00Z', first_activity_at: '2026-01-02T00:00:00Z' }),
    task({ section: 'Mockup Phase', created_at: '2026-01-01T00:00:00Z', completed_at: '2026-01-31T00:00:00Z', first_activity_at: '2026-01-11T00:00:00Z' }),
    task({ section: 'Development Phase', created_at: '2026-01-01T00:00:00Z', completed_at: '2026-02-20T00:00:00Z' }), // no activity dates
    task({ section: 'Launch', name: 'Site Launch', created_at: '2026-01-01T00:00:00Z', completed_at: '2026-03-01T00:00:00Z', first_activity_at: '2026-02-25T00:00:00Z' }),
  ];
  it('measures each phase from its first activity to its last completion', () => {
    assert.equal(computeSectionDuration(project, tasks, 'Onboarding Phase')?.durationDays, 8);
    assert.equal(computeSectionDuration(project, tasks, 'Mockup Phase')?.durationDays, 20);
    // falls back to the previous phase's last completion
    assert.equal(computeSectionDuration(project, tasks, 'Development Phase')?.durationDays, 20);
  });
  it('returns null when the project has no tasks in that phase', () => {
    assert.equal(computeSectionDuration(project, tasks.slice(0, 1), 'Launch'), null);
  });
  it('builds a four-phase timeline for the condensed view', () => {
    const row = computeCondensedProject(project, tasks)!;
    assert.deepEqual(row.sections.map((s) => s.section), ['Onboarding Phase', 'Mockup Phase', 'Development Phase', 'Launch']);
    assert.equal(row.overallEnd.toISOString(), '2026-03-01T00:00:00.000Z');
  });
});

describe('project filters', () => {
  it('skip list is shared with the server and case-insensitive', () => {
    assert.equal(shouldSkipProject('ticket requests'), true);
    assert.equal(shouldSkipProject('Acme'), false);
  });
  it('website filter', () => {
    assert.equal(isWebsiteProject({ type: 'Logo/Branding' }), false);
    assert.equal(isWebsiteProject({ type: 'Small Website' }), true);
  });
});

describe('project dashboard data', () => {
  it('keeps raw timestamps for the task table', () => {
    const data = buildProjectData([task({ created_at: '2026-01-01T12:00:00.000Z' })]);
    assert.equal(data.taskTableData[0]?.created_at, '2026-01-01T12:00:00.000Z');
    assert.equal(data.stats.completedTasks, 1);
  });
});
