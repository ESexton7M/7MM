/**
 * On-disk cache: projects.json, analyzed.json, metadata.json and one
 * project_tasks/<gid>.json per project.
 *
 * - Writes are atomic (temp file + rename) so a request that arrives while a
 *   refresh is rewriting a file never reads half a JSON document.
 * - A lock file coordinates refreshes across processes. Plesk/Passenger can
 *   run several app processes; an in-memory flag only protected one of them.
 * - Project GIDs from URLs are validated before they touch the filesystem.
 */

const fsp = require('fs').promises;
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const GID_RE = /^\d{1,32}$/;
const LOCK_STALE_MS = 3 * 60 * 60 * 1000; // a refresh never legitimately takes 3h

function isValidGid(gid) {
  return typeof gid === 'string' && GID_RE.test(gid);
}

function createCacheStore(cacheDir) {
  const tasksDir = path.join(cacheDir, 'project_tasks');
  const files = {
    projects: path.join(cacheDir, 'projects.json'),
    analyzed: path.join(cacheDir, 'analyzed.json'),
    metadata: path.join(cacheDir, 'metadata.json'),
    lock: path.join(cacheDir, 'refresh.lock'),
  };

  async function ensureDirs() {
    await fsp.mkdir(tasksDir, { recursive: true });
  }

  async function writeAtomic(file, contents) {
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    await fsp.writeFile(tmp, contents);
    await fsp.rename(tmp, file);
  }

  const writeJson = (file, value) => writeAtomic(file, JSON.stringify(value));

  async function readJson(file) {
    try {
      return JSON.parse(await fsp.readFile(file, 'utf8'));
    } catch (err) {
      if (err.code === 'ENOENT') return null;
      throw err;
    }
  }

  /** Raw file contents (for streaming straight to the client), or null. */
  async function readRaw(file) {
    try {
      return await fsp.readFile(file);
    } catch (err) {
      if (err.code === 'ENOENT') return null;
      throw err;
    }
  }

  function taskFile(gid) {
    if (!isValidGid(gid)) throw new Error(`invalid project gid: ${gid}`);
    return path.join(tasksDir, `${gid}.json`);
  }

  async function listTaskFileGids() {
    try {
      return (await fsp.readdir(tasksDir))
        .filter((f) => /^\d+\.json$/.test(f))
        .map((f) => f.slice(0, -5));
    } catch {
      return [];
    }
  }

  async function getMetadata() {
    return (await readJson(files.metadata)) || {};
  }

  async function updateMetadata(patch) {
    const current = await getMetadata();
    const next = { ...current, ...patch };
    await writeJson(files.metadata, next);
    return next;
  }

  // ---------- cross-process refresh lock ----------

  function pidAlive(pid) {
    try {
      process.kill(pid, 0);
      return true;
    } catch (err) {
      return err.code === 'EPERM';
    }
  }

  async function readLock() {
    const lock = await readJson(files.lock).catch(() => null);
    if (!lock) return null;
    const age = Date.now() - (lock.startedAt || 0);
    const sameHost = lock.host === os.hostname();
    if (age > LOCK_STALE_MS || (sameHost && !pidAlive(lock.pid))) return null; // stale
    return lock;
  }

  async function acquireLock(info = {}) {
    await ensureDirs();
    const lock = { pid: process.pid, host: os.hostname(), startedAt: Date.now(), ...info };
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const fh = await fsp.open(files.lock, 'wx');
        await fh.writeFile(JSON.stringify(lock));
        await fh.close();
        return lock;
      } catch (err) {
        if (err.code !== 'EEXIST') throw err;
        if (await readLock()) return null; // someone else is refreshing
        await fsp.unlink(files.lock).catch(() => {}); // stale - take it over
      }
    }
    return null;
  }

  async function releaseLock() {
    const lock = await readJson(files.lock).catch(() => null);
    if (lock && lock.pid === process.pid && lock.host === os.hostname()) {
      await fsp.unlink(files.lock).catch(() => {});
    }
  }

  return {
    dir: cacheDir,
    files,
    ensureDirs,
    writeJson,
    readJson,
    readRaw,
    taskFile,
    listTaskFileGids,
    getMetadata,
    updateMetadata,
    readLock,
    acquireLock,
    releaseLock,
    readProjectTasks: (gid) => readJson(taskFile(gid)),
    writeProjectTasks: (gid, tasks) => writeJson(taskFile(gid), tasks),
    removeProjectTasks: (gid) => fsp.unlink(taskFile(gid)).catch(() => {}),
  };
}

module.exports = { createCacheStore, isValidGid };
