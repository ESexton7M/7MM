import type { ProjectData, ProjectDuration, Stats, Task } from '../types';
import { DAY_MS } from './dates';

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** Per-project stats, day-of-week histogram and task table for the selected project. */
export function buildProjectData(tasks: Task[]): ProjectData {
  let completedCount = 0;
  const completionTimes: number[] = [];
  const tasksCompletedByDay = DAY_NAMES.map((name) => ({ name, completed: 0 }));
  const tasksCreatedByDay = DAY_NAMES.map((name) => ({ name, created: 0 }));

  let earliestCreated = Infinity;
  let latestCompleted = -Infinity;

  for (const task of tasks) {
    const createdAt = new Date(task.created_at).getTime();
    if (isNaN(createdAt)) continue;
    earliestCreated = Math.min(earliestCreated, createdAt);
    const createdDay = tasksCreatedByDay[new Date(createdAt).getDay()];
    if (createdDay) createdDay.created++;

    if (task.completed && task.completed_at) {
      completedCount++;
      const completedAt = new Date(task.completed_at).getTime();
      if (isNaN(completedAt)) continue;
      latestCompleted = Math.max(latestCompleted, completedAt);
      const completedDay = tasksCompletedByDay[new Date(completedAt).getDay()];
      if (completedDay) completedDay.completed++;
      completionTimes.push((completedAt - createdAt) / DAY_MS);
    }
  }

  const projectDurationDays =
    earliestCreated < Infinity && latestCompleted > -Infinity
      ? Math.round((latestCompleted - earliestCreated) / DAY_MS)
      : 0;

  const stats: Stats = {
    totalTasks: tasks.length,
    completedTasks: completedCount,
    pendingTasks: tasks.length - completedCount,
    avgCompletionTimeDays: completionTimes.length
      ? Math.round(completionTimes.reduce((a, b) => a + b, 0) / completionTimes.length)
      : 0,
    totalCompletionTimeDays: projectDurationDays,
  };

  // Keep the original ISO timestamps; TaskTable formats them. (Formatting
  // here with toLocaleDateString() and re-parsing later broke on non-US
  // locales and shifted dates across time zones.)
  const taskTableData = [...tasks].sort(
    (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
  );

  return { stats, taskTableData, tasksCompletedByDay, tasksCreatedByDay };
}

const time = (value?: string) => {
  const t = value ? new Date(value).getTime() : NaN;
  return isNaN(t) ? null : t;
};

/** Compare with missing values always sorted last, regardless of direction. */
function byOptional<T>(get: (item: T) => number | string | null, dir: 1 | -1) {
  return (a: T, b: T) => {
    const va = get(a);
    const vb = get(b);
    if (va === null && vb === null) return 0;
    if (va === null) return 1;
    if (vb === null) return -1;
    if (typeof va === 'string' && typeof vb === 'string') return dir * va.localeCompare(vb);
    return dir * ((va as number) - (vb as number));
  };
}

const DEFAULT_SORT = byOptional<ProjectDuration>((p) => p.duration, 1);

const SORTS: Record<string, (a: ProjectDuration, b: ProjectDuration) => number> = {
  'duration-asc': DEFAULT_SORT,
  'duration-desc': byOptional((p) => p.duration, -1),
  'created-asc': byOptional((p) => time(p.created), 1),
  'created-desc': byOptional((p) => time(p.created), -1),
  'completed-asc': byOptional((p) => time(p.completed), 1),
  'completed-desc': byOptional((p) => time(p.completed), -1),
  'alpha-asc': byOptional((p) => p.name, 1),
  'alpha-desc': byOptional((p) => p.name, -1),
  'type-asc': byOptional((p) => String(p.type || 'N/A'), 1),
  'type-desc': byOptional((p) => String(p.type || 'N/A'), -1),
  'price-asc': byOptional((p) => (typeof p.salePrice === 'number' ? p.salePrice : null), 1),
  'price-desc': byOptional((p) => (typeof p.salePrice === 'number' ? p.salePrice : null), -1),
  'ecommerce-asc': byOptional((p) => String(p.ecommerce || 'No'), 1),
  'ecommerce-desc': byOptional((p) => String(p.ecommerce || 'No'), -1),
};

/** Returns a sorted copy. Unknown methods fall back to shortest duration first. */
export function sortProjectDurations(durations: ProjectDuration[], sortMethod: string): ProjectDuration[] {
  const compare = SORTS[sortMethod] ?? DEFAULT_SORT;
  return [...durations].sort(compare);
}
