/**
 * Thin Asana REST client with pagination and rate-limit aware retries.
 *
 * Asana answers 429 with a Retry-After header when the per-minute budget is
 * exhausted (1500 req/min on paid plans, 150 on free). A full refresh makes
 * one stories request per task, so hitting the limit is normal - the old
 * client treated every 429 as a hard failure and silently dropped data.
 */

const axios = require('axios');

const TASK_FIELDS = [
  'gid',
  'name',
  'created_at',
  'completed',
  'completed_at',
  'due_on',
  'start_at',
  'start_on',
  'projects.gid',
  'projects.name',
  // Section membership drives the Section Comparison and Condensed views.
  'memberships.project.gid',
  'memberships.section.name',
].join(',');

const PROJECT_FIELDS = [
  'name',
  'gid',
  'archived',
  'custom_fields.name',
  'custom_fields.display_value',
  'custom_fields.text_value',
  'custom_fields.number_value',
].join(',');

const STORY_FIELDS = 'created_at,resource_subtype,text,type';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function retryDelayMs(err, attempt) {
  const status = err.response && err.response.status;
  if (status === 429) {
    const header = err.response.headers && err.response.headers['retry-after'];
    const seconds = parseFloat(header);
    return Math.min(120_000, Number.isFinite(seconds) ? seconds * 1000 : 30_000) + Math.random() * 250;
  }
  return Math.min(30_000, 1000 * 2 ** attempt) + Math.random() * 250;
}

function isRetryable(err) {
  if (!err.response) {
    // network-level failure (reset, timeout, DNS blip)
    return ['ECONNRESET', 'ETIMEDOUT', 'ECONNABORTED', 'EAI_AGAIN', 'ECONNREFUSED', 'EPIPE'].includes(err.code);
  }
  const s = err.response.status;
  return s === 429 || s >= 500;
}

function createAsanaClient({ token, baseURL, timeoutMs = 30_000, maxRetries = 6, log = console }) {
  if (!token) throw new Error('ASANA_TOKEN env var is not set on the server');
  const http = axios.create({
    baseURL,
    headers: { Authorization: `Bearer ${token}` },
    timeout: timeoutMs,
  });

  const stats = { requests: 0, retries: 0 };

  async function get(url, params) {
    for (let attempt = 0; ; attempt++) {
      try {
        stats.requests++;
        return await http.get(url, { params });
      } catch (err) {
        if (attempt >= maxRetries || !isRetryable(err)) throw err;
        const delay = retryDelayMs(err, attempt);
        stats.retries++;
        if (attempt === 0 || attempt === maxRetries - 1) {
          const why = err.response ? `HTTP ${err.response.status}` : err.code;
          log.warn(`[asana] ${why} on ${url} - retrying in ${Math.round(delay / 1000)}s`);
        }
        await sleep(delay);
      }
    }
  }

  async function paginated(url, params = {}) {
    const out = [];
    let offset = null;
    do {
      const req = { ...params, limit: params.limit || 100 };
      if (offset) req.offset = offset;
      const resp = await get(url, req);
      const body = resp.data || {};
      out.push(...(body.data || []));
      offset = (body.next_page && body.next_page.offset) || null;
    } while (offset);
    return out;
  }

  return {
    stats,
    workspaces: () => paginated('/workspaces', { opt_fields: 'name,gid' }),
    projects: (workspaceGid) =>
      paginated('/projects', { workspace: workspaceGid, archived: false, opt_fields: PROJECT_FIELDS }),
    tasks: (projectGid) => paginated('/tasks', { project: projectGid, opt_fields: TASK_FIELDS }),
    stories: (taskGid) => paginated(`/tasks/${taskGid}/stories`, { opt_fields: STORY_FIELDS }),
  };
}

module.exports = { createAsanaClient, isRetryable, retryDelayMs };
