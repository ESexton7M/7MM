/**
 * Refresh orchestration: pull projects/tasks/stories from Asana, enrich
 * tasks, pre-compute the duration analysis and persist everything to the
 * cache. Also owns the refresh schedule.
 */

const { createAsanaClient } = require('./asana');
const { isValidGid } = require('./cache-store');
const H = require('./heuristics');

// After a failed refresh, wait this long before the scheduler tries again.
const FAILURE_RETRY_MS = 30 * 60_000;

/**
 * Run `fn` over `items` with at most `limit` in flight; results keep order.
 */
async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let cursor = 0;
  const worker = async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      out[idx] = await fn(items[idx], idx);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, Math.max(1, items.length)) }, worker));
  return out;
}

/**
 * Can we keep the activity dates derived last time instead of re-reading
 * the task's stories?  Both values are "first occurrence" timestamps, so new
 * stories can't move them once found. Completed tasks are treated as frozen.
 */
function canReuseEnrichment(prev, task) {
  if (!prev || prev._enrich_v !== H.ENRICH_VERSION) return false;
  if (prev.first_activity_at && prev.assigned_at) return true;
  return Boolean(task.completed && prev.completed && prev.completed_at === task.completed_at);
}

function createRefresher({ config, store, log = console, clientFactory = createAsanaClient }) {
  let running = null; // promise of the refresh running in THIS process
  let lastResult = null;

  async function enrichProjectTasks(client, projectGid, rawTasks, prevTasks, { full }) {
    const prevByGid = new Map((prevTasks || []).map((t) => [t.gid, t]));
    let storyCalls = 0;
    let storyFailures = 0;
    const enriched = await mapLimit(rawTasks, config.enrichConcurrency, async (task) => {
      const { memberships, ...rest } = task;
      const base = { ...rest, section: H.sectionForProject(task, projectGid) };
      const prev = prevByGid.get(task.gid);
      if (!full && canReuseEnrichment(prev, task)) {
        return {
          ...base,
          first_activity_at: prev.first_activity_at,
          assigned_at: prev.assigned_at,
          _enrich_v: H.ENRICH_VERSION,
        };
      }
      try {
        storyCalls++;
        const stories = await client.stories(task.gid);
        return {
          ...base,
          first_activity_at: H.findFirstMeaningfulActivity(stories, task.created_at),
          assigned_at: H.findFirstAssignment(stories),
          _enrich_v: H.ENRICH_VERSION,
        };
      } catch (err) {
        storyFailures++;
        log.warn(`[refresh] stories fetch failed for task ${task.gid}: ${err.message}`);
        // Keep whatever we knew before rather than blanking the dates. No
        // version stamp, so the next refresh retries this task.
        return {
          ...base,
          first_activity_at: prev ? prev.first_activity_at || null : null,
          assigned_at: prev ? prev.assigned_at || null : null,
        };
      }
    });
    return { enriched, storyCalls, storyFailures };
  }

  async function doRefresh({ trigger, full }) {
    const startedAt = Date.now();
    log.log(`[refresh] (${trigger}) starting${full ? ' (full)' : ''} at ${new Date(startedAt).toISOString()}`);
    await store.updateMetadata({ lastAttemptStartedAt: startedAt });

    const client = clientFactory({ token: config.asanaToken, baseURL: config.asanaApiBase, log });

    const workspaces = await client.workspaces();
    const allProjects = [];
    for (const ws of workspaces) {
      // A failed workspace would silently drop all of its projects from the
      // cache, so treat it as a failed refresh and keep the previous data.
      const projects = await client.projects(ws.gid);
      allProjects.push(...projects.filter((p) => !p.archived));
    }
    log.log(`[refresh] ${workspaces.length} workspace(s), ${allProjects.length} non-archived project(s)`);

    // Going from N projects to none almost always means the token lost
    // access, not that every project was deleted. Don't wipe the cache.
    const previous = await store.getMetadata();
    if (allProjects.length === 0 && (previous.projectCount || 0) > 0) {
      throw new Error(
        `Asana returned no projects (previously ${previous.projectCount}); check the ASANA_TOKEN's access. Keeping existing data.`
      );
    }

    let succeeded = 0;
    let failed = 0;
    let keptStale = 0;
    let storyCalls = 0;
    let storyFailures = 0;
    const tasksByGid = {};

    for (const project of allProjects) {
      if (!isValidGid(project.gid)) continue;
      const prevTasks = await store.readProjectTasks(project.gid).catch(() => null);
      try {
        const raw = await client.tasks(project.gid);
        const r = await enrichProjectTasks(client, project.gid, raw, prevTasks, { full });
        storyCalls += r.storyCalls;
        storyFailures += r.storyFailures;
        await store.writeProjectTasks(project.gid, r.enriched);
        tasksByGid[project.gid] = r.enriched;
        succeeded++;
      } catch (err) {
        failed++;
        log.warn(`[refresh] project "${project.name}" failed: ${err.message}`);
        if (Array.isArray(prevTasks)) {
          // Serve last good data for this project instead of dropping it.
          tasksByGid[project.gid] = prevTasks;
          keptStale++;
        }
      }
    }

    // Remove task files for projects that were deleted/archived in Asana.
    const live = new Set(allProjects.map((p) => p.gid));
    for (const gid of await store.listTaskFileGids()) {
      if (!live.has(gid)) await store.removeProjectTasks(gid);
    }

    const analyzed = H.computeProjectDurations(allProjects, tasksByGid);

    // Project list + analysis are written last so readers keep seeing the
    // previous consistent snapshot until the new one is complete.
    await store.writeJson(store.files.analyzed, analyzed);
    await store.writeJson(store.files.projects, allProjects);

    const finishedAt = Date.now();
    const result = {
      ok: true,
      trigger,
      full: Boolean(full),
      projectCount: allProjects.length,
      analyzedCount: analyzed.length,
      succeeded,
      failed,
      keptStale,
      storyCalls,
      storyFailures,
      asanaRequests: client.stats.requests,
      asanaRetries: client.stats.retries,
      durationMs: finishedAt - startedAt,
    };
    await store.updateMetadata({
      projectsTimestamp: finishedAt,
      analyzedTimestamp: finishedAt,
      lastRefresh: finishedAt,
      lastSuccessStartedAt: startedAt,
      lastRefreshTrigger: trigger,
      lastRefreshDurationMs: result.durationMs,
      projectCount: allProjects.length,
      projectTasksSucceeded: succeeded,
      projectTasksFailed: failed,
      lastResult: result,
      lastError: null,
      lastErrorAt: null,
    });
    log.log(
      `[refresh] (${trigger}) done in ${(result.durationMs / 1000).toFixed(1)}s: ` +
        `${succeeded} ok, ${failed} failed (${keptStale} kept previous data), ` +
        `${storyCalls} story fetches, ${client.stats.retries} retries`
    );
    return result;
  }

  /**
   * Try to start a refresh. Resolves once we know whether it started:
   *   { started: true, done }   - `done` settles when the refresh finishes
   *   { started: false, reason } - another refresh is running (here or in
   *                                another process)
   */
  async function start({ trigger = 'manual', full = false } = {}) {
    if (!config.asanaToken) throw new Error('ASANA_TOKEN env var is not set; cannot refresh');
    if (running) return { started: false, reason: 'already running' };
    const lock = await store.acquireLock({ trigger });
    if (!lock) return { started: false, reason: 'already running in another process' };
    if (running) {
      // lost a race with a concurrent start() in this process
      return { started: false, reason: 'already running' };
    }

    running = (async () => {
      try {
        lastResult = await doRefresh({ trigger, full });
        return lastResult;
      } catch (err) {
        const message = err.message || String(err);
        log.error(`[refresh] (${trigger}) FAILED: ${message}`);
        await store.updateMetadata({ lastError: message, lastErrorAt: Date.now() }).catch(() => {});
        throw err;
      } finally {
        await store.releaseLock();
        running = null;
      }
    })();
    return { started: true, startedAt: lock.startedAt, done: running };
  }

  /** start() and wait for completion. Resolves { skipped: true } if not started. */
  async function run(opts) {
    const r = await start(opts);
    if (!r.started) return { skipped: true, reason: r.reason };
    return r.done;
  }

  /**
   * Is a refresh due? Measured from the *start* of the last refresh so the
   * schedule doesn't drift by the refresh duration every cycle.
   */
  async function isDue(slackMs = 0) {
    const md = await store.getMetadata();
    const now = Date.now();
    const anchor = md.lastSuccessStartedAt || md.projectsTimestamp || 0;
    const due = !anchor || now - anchor >= config.refreshIntervalMs - slackMs;
    if (due && md.lastErrorAt && now - md.lastErrorAt < FAILURE_RETRY_MS) return false;
    return due;
  }

  /**
   * Check periodically and refresh when due. Works for any interval (the old
   * cron mapping could only express divisors of 24h or whole days, so e.g.
   * a 5h interval refreshed once a day while the cache "expired" after 5h).
   * Also runs once at startup, which matters under Passenger: it stops idle
   * app processes, so an in-process timer can't be relied on alone.
   */
  function startScheduler({ checkEveryMs } = {}) {
    if (!config.asanaToken) {
      log.warn('[scheduler] ASANA_TOKEN not configured - automatic refresh disabled');
      return () => {};
    }
    const every = checkEveryMs || Math.min(10 * 60_000, Math.max(60_000, config.refreshIntervalMs / 6));
    const tick = async (trigger) => {
      try {
        if (await isDue(every)) {
          await run({ trigger });
        }
      } catch (err) {
        log.error(`[scheduler] ${trigger} refresh failed: ${err.message}`);
      }
    };
    tick('startup');
    const handle = setInterval(() => tick('schedule'), every);
    log.log(
      `[scheduler] refreshing every ${config.refreshIntervalHours}h (checked every ${Math.round(every / 60_000)} min)`
    );
    return () => clearInterval(handle);
  }

  return {
    start,
    run,
    isDue,
    startScheduler,
    isRunningHere: () => Boolean(running),
    lastResult: () => lastResult,
  };
}

module.exports = { createRefresher, canReuseEnrichment, mapLimit };
