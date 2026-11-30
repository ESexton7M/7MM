/**
 * Client for the dashboard server's API (/api/auth/*, /api/cache/*).
 *
 * The server is the only thing that talks to Asana; the browser just reads
 * the cache. Project task lists are memoized per page load so switching tabs
 * doesn't re-download every project's tasks.
 */

import type { CacheStatus, Project, ProjectDuration, Session, SessionUser, Task } from '../types';

// API base URL - defaults to same origin, can be overridden via environment
const API_BASE = import.meta.env.VITE_API_BASE || '';

export class UnauthorizedError extends Error {
  constructor() {
    super('Your session has expired. Please sign in again.');
    this.name = 'UnauthorizedError';
  }
}

let onUnauthorized: (() => void) | null = null;

/** Called whenever the server rejects a request because the session is missing/expired. */
export function setUnauthorizedHandler(handler: (() => void) | null): void {
  onUnauthorized = handler;
}

async function readError(response: Response): Promise<string> {
  const body = await response.json().catch(() => null) as { error?: string } | null;
  return body?.error || `${response.status} ${response.statusText}`.trim();
}

/** fetch() wrapper: same-origin cookies, 401 handling. Returns null on 404. */
async function apiFetch(path: string, init?: RequestInit): Promise<Response | null> {
  const response = await fetch(`${API_BASE}${path}`, { credentials: 'same-origin', ...init });
  if (response.status === 401) {
    const message = await readError(response);
    if (message === 'authentication required') {
      onUnauthorized?.();
      throw new UnauthorizedError();
    }
    throw new Error(message);
  }
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(await readError(response));
  return response;
}

async function getJson<T>(path: string): Promise<T | null> {
  const response = await apiFetch(path);
  return response ? ((await response.json()) as T) : null;
}

// ---------- auth ----------

export async function getSession(): Promise<Session> {
  const session = await getJson<Session>('/api/auth/session');
  // Older servers have no auth endpoints: treat as "auth not enforced".
  return session ?? { authRequired: false, authenticated: true, user: null, googleClientId: null };
}

export async function signInWithGoogle(credential: string): Promise<SessionUser> {
  const response = await fetch(`${API_BASE}/api/auth/google`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ credential }),
  });
  if (!response.ok) throw new Error(await readError(response));
  const body = (await response.json()) as { user: SessionUser };
  return body.user;
}

export async function signOut(): Promise<void> {
  await fetch(`${API_BASE}/api/auth/logout`, { method: 'POST', credentials: 'same-origin' });
}

// ---------- cache reads ----------

const EMPTY_STATUS: CacheStatus = {
  hasData: false,
  lastUpdated: null,
  projectCount: 0,
  expiresIn: null,
  isExpired: false,
};

export async function getCacheStatus(): Promise<CacheStatus> {
  return (await getJson<CacheStatus>('/api/cache/status')) ?? EMPTY_STATUS;
}

/** Cached project list, or null when the server has no cache yet. */
export function getCachedProjects(): Promise<Project[] | null> {
  return getJson<Project[]>('/api/cache/projects');
}

/** Server-computed duration analysis, or null when not available. */
export function getCachedAnalyzedData(): Promise<ProjectDuration[] | null> {
  return getJson<ProjectDuration[]>('/api/cache/analyzed');
}

const taskMemo = new Map<string, Promise<Task[] | null>>();

/** Cached tasks for one project (memoized until clearTaskMemo()). */
export function getCachedProjectTasks(projectId: string): Promise<Task[] | null> {
  let pending = taskMemo.get(projectId);
  if (!pending) {
    pending = getJson<Task[]>(`/api/cache/project/${encodeURIComponent(projectId)}/tasks`);
    // Don't memoize failures - let the next call retry.
    pending.catch(() => taskMemo.delete(projectId));
    taskMemo.set(projectId, pending);
  }
  return pending;
}

/** Forget memoized task lists (after a refresh / reload). */
export function clearTaskMemo(): void {
  taskMemo.clear();
}

/**
 * Load tasks for many projects with bounded parallelism. Projects whose
 * tasks can't be loaded are left out of the result.
 */
export async function loadTasksForProjects(
  projectGids: string[],
  concurrency = 6
): Promise<Record<string, Task[]>> {
  const result: Record<string, Task[]> = {};
  let cursor = 0;
  const worker = async () => {
    while (cursor < projectGids.length) {
      const gid = projectGids[cursor++];
      if (!gid) continue;
      try {
        const tasks = await getCachedProjectTasks(gid);
        if (tasks && tasks.length) result[gid] = tasks;
      } catch (err) {
        if (err instanceof UnauthorizedError) throw err;
        console.warn(`Failed to load cached tasks for project ${gid}:`, err);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, projectGids.length) }, worker));
  return result;
}

// ---------- refresh ----------

/** Ask the server to pull fresh data from Asana. */
export async function startServerRefresh(): Promise<'started' | 'already-running'> {
  const response = await fetch(`${API_BASE}/api/cache/refresh`, { method: 'POST', credentials: 'same-origin' });
  if (response.status === 202) return 'started';
  if (response.status === 409) return 'already-running';
  const message = await readError(response);
  if (response.status === 401) {
    if (message === 'authentication required') {
      onUnauthorized?.();
      throw new UnauthorizedError();
    }
    throw new Error('The server requires REFRESH_SECRET for refreshes. Sign-in (GOOGLE_CLIENT_ID) lets signed-in users refresh from the dashboard.');
  }
  throw new Error(message || `Refresh request failed (${response.status})`);
}
