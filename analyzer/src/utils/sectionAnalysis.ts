import type { ProjectDuration, Task } from '../types';
import { DAY_MS } from './dates';
import { REQUIRED_SECTIONS, ONBOARDING_SECTION, getTaskPhase, type Phase } from './phases';

const ts = (value?: string | null) => (value ? new Date(value).getTime() : NaN);

const looksLikeSubtask = (name: string) =>
  name.startsWith('-') ||
  name.startsWith('*') ||
  name.startsWith('  ') ||
  name.startsWith('\t') ||
  name.includes('subtask') ||
  name.includes('sub-task');

export interface SectionResult {
  gid: string;
  name: string;
  durationDays: number;
  /** ISO timestamp of the last completed task in the phase */
  completed: string;
  /** ISO timestamp the phase is considered to have started, if known */
  assignedDate?: string;
}

/**
 * How long one phase took in one project.
 *
 * Start = earliest real activity (first_activity_at / assigned_at, derived
 * server-side from Asana stories) among the phase's tasks; if there is none,
 * the previous phase's last completion; for Onboarding, the project start.
 * End = the phase's last task completion.
 */
export function computeSectionDuration(project: ProjectDuration, tasks: Task[], section: Phase): SectionResult | null {
  const done = tasks.filter((t) => t.completed && t.completed_at && t.created_at);
  const sectionTasks = done.filter((t) => getTaskPhase(t) === section);
  if (!sectionTasks.length) return null;
  const mainTasks = sectionTasks.filter((t) => !looksLikeSubtask(t.name || ''));
  const use = mainTasks.length ? mainTasks : sectionTasks;

  const firstCreated = Math.min(...use.map((t) => ts(t.created_at)));
  const lastCompleted = Math.max(...use.map((t) => ts(t.completed_at)));
  if (!Number.isFinite(firstCreated) || !Number.isFinite(lastCompleted)) return null;

  let start: number | null = null;
  for (const t of use) {
    const activity = ts(t.first_activity_at || t.assigned_at);
    if (!isNaN(activity) && (start === null || activity < start)) start = activity;
  }

  if (start === null) {
    const idx = REQUIRED_SECTIONS.indexOf(section);
    const previous = idx > 0 ? REQUIRED_SECTIONS[idx - 1] : undefined;
    if (previous) {
      const prevDone = done
        .filter((t) => getTaskPhase(t) === previous)
        .map((t) => ts(t.completed_at))
        .filter((x) => !isNaN(x));
      if (prevDone.length) start = Math.max(...prevDone);
    }
    if (start === null && section === ONBOARDING_SECTION && !isNaN(ts(project.created))) {
      start = ts(project.created);
    }
  }

  let durationDays = 0;
  if (start !== null) durationDays = Math.max(0, Math.round((lastCompleted - start) / DAY_MS));
  else if (section === ONBOARDING_SECTION) durationDays = Math.max(0, Math.round((lastCompleted - firstCreated) / DAY_MS));

  return {
    gid: project.gid || project.name,
    name: project.name,
    durationDays,
    completed: new Date(lastCompleted).toISOString(),
    assignedDate: start !== null ? new Date(start).toISOString() : undefined,
  };
}

export interface CondensedSection {
  section: Phase;
  startDate: Date;
  endDate: Date;
  /** days, at least 1 */
  duration: number;
}

export interface CondensedProject {
  projectName: string;
  projectGid: string;
  sections: CondensedSection[];
  overallStart: Date;
  overallEnd: Date;
  /** days, at least 1 */
  totalDuration: number;
}

/** All four phases of one project on a shared timeline (Condensed View). */
export function computeCondensedProject(project: ProjectDuration, tasks: Task[]): CondensedProject | null {
  const byPhase = new Map<Phase, Task[]>();
  for (const task of tasks) {
    const phase = getTaskPhase(task);
    if (!phase) continue;
    const list = byPhase.get(phase) ?? [];
    list.push(task);
    byPhase.set(phase, list);
  }

  const sections: CondensedSection[] = [];
  for (const section of REQUIRED_SECTIONS) {
    const phaseTasks = byPhase.get(section);
    if (!phaseTasks?.length) continue;
    let start = Infinity;
    let end = -Infinity;
    for (const task of phaseTasks) {
      const s = ts(task.first_activity_at || task.created_at);
      const e = ts(task.completed_at || task.created_at);
      if (!isNaN(s)) start = Math.min(start, s);
      if (!isNaN(e)) end = Math.max(end, e);
    }
    if (start === Infinity || end === -Infinity) continue;
    sections.push({
      section,
      startDate: new Date(start),
      endDate: new Date(end),
      duration: Math.max(1, (end - start) / DAY_MS),
    });
  }
  if (!sections.length) return null;

  // Sections shouldn't extend past the project launch.
  const launch = sections.find((s) => s.section === 'Launch');
  if (launch) {
    for (const s of sections) {
      if (s === launch || s.endDate <= launch.endDate) continue;
      s.endDate = new Date(launch.endDate);
      if (s.startDate > launch.endDate) s.startDate = new Date(launch.endDate);
      s.duration = Math.max(1, (s.endDate.getTime() - s.startDate.getTime()) / DAY_MS);
    }
  }

  const overallStart = new Date(Math.min(...sections.map((s) => s.startDate.getTime())));
  const overallEnd = new Date(Math.max(...sections.map((s) => s.endDate.getTime())));
  return {
    projectName: project.name,
    projectGid: project.gid || project.name,
    sections,
    overallStart,
    overallEnd,
    totalDuration: Math.max(1, (overallEnd.getTime() - overallStart.getTime()) / DAY_MS),
  };
}

/** True when any two phases of the project overlap in time. */
export function hasOverlappingSections(project: CondensedProject): boolean {
  const s = project.sections;
  for (let i = 0; i < s.length; i++) {
    for (let j = i + 1; j < s.length; j++) {
      const a = s[i];
      const b = s[j];
      if (a && b && a.startDate < b.endDate && b.startDate < a.endDate) return true;
    }
  }
  return false;
}
