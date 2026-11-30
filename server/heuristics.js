/**
 * Pure data heuristics used during a refresh: activity detection from task
 * stories, launch-task detection, project custom-field extraction and the
 * per-project duration analysis the dashboard displays.
 *
 * Everything here is side-effect free so it can be unit tested directly
 * (see test/heuristics.test.js).
 */

const SKIP_LIST = require('../analyzer/src/config/projectSkipList.json');

// Bump when the activity heuristics change so the incremental refresh knows
// it must re-derive first_activity_at / assigned_at from stories instead of
// reusing values computed by an older version.
const ENRICH_VERSION = 2;

const CREATION_WINDOW_MS = 5 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const WEEKLY_REVENUE_MIN_DAYS = 14;

function normalizeName(name) {
  return String(name || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

const SKIP_SET = new Set(SKIP_LIST.map(normalizeName));

function isSkippedProject(name) {
  return SKIP_SET.has(normalizeName(name));
}

// =================== activity detection ===================

function isComment(story) {
  return story.resource_subtype === 'comment_added' || story.type === 'comment';
}

/**
 * Returns the created_at of the first story that represents real work on the
 * task, or null. Stories are expected in chronological order (Asana's order).
 *
 * Human activity (comments, completing the task) always counts. The text
 * filters below are only meant for system stories - previously they ran
 * first, so a comment like "not sure what to do here" was discarded because
 * it contains "to do".
 */
function findFirstMeaningfulActivity(stories, taskCreatedAt) {
  const taskCreationTime = taskCreatedAt ? new Date(taskCreatedAt).getTime() : 0;
  for (const story of stories || []) {
    if (!story || !story.created_at) continue;
    const subtype = story.resource_subtype || '';

    if (isComment(story)) return story.created_at;
    if (subtype === 'marked_complete' || subtype === 'marked_incomplete') return story.created_at;

    const storyTime = new Date(story.created_at).getTime();
    const text = (story.text || '').toLowerCase();
    const isWithinCreationWindow =
      taskCreationTime > 0 && storyTime - taskCreationTime < CREATION_WINDOW_MS;

    // Skip non-meaningful system stories
    if (subtype === 'added_to_project') continue;
    if (text.includes('created this task')) continue;
    if (text.includes('added this task')) continue;
    if (subtype === 'unassigned' || text.includes('unassigned') || text.includes('removed assignee')) continue;
    if (text.includes('removed from')) continue;
    if (text.includes('not started')) continue;
    if (text.includes('to do')) continue;
    if (text.includes('backlog')) continue;
    if (subtype === 'due_date_changed') continue;
    if (text.includes('changed the due date')) continue;
    if (text.includes('set the due date')) continue;
    if (subtype === 'name_changed' || subtype === 'description_changed' || subtype === 'notes_changed') continue;

    if (subtype === 'assigned' || text.includes('assigned to') || text.includes('assigned this task')) {
      return story.created_at;
    }
    if (subtype === 'enum_custom_field_changed') {
      if (
        text.includes('in progress') ||
        text.includes('in review') ||
        text.includes('working') ||
        text.includes('started') ||
        text.includes('active')
      ) {
        return story.created_at;
      }
      continue;
    }
    if (subtype === 'section_changed' || text.includes('moved this task') || text.includes('moved to')) {
      if (text.includes('inbox')) continue;
      if (isWithinCreationWindow) continue;
      return story.created_at;
    }
    if (subtype === 'attachment_added' || text.includes('attached')) return story.created_at;
    // Everything else (subtask activity, likes, etc.) is ignored.
  }
  return null;
}

/** First time the task was assigned to someone (system stories only). */
function findFirstAssignment(stories) {
  for (const story of stories || []) {
    if (!story || !story.created_at || isComment(story)) continue;
    const subtype = story.resource_subtype || '';
    if (subtype === 'assigned') return story.created_at;
    if (subtype) continue; // a different, known subtype (e.g. 'unassigned')
    const text = (story.text || '').toLowerCase();
    if (text.includes('unassigned')) continue;
    if (text.includes('assigned to') || text.includes('assigned this task')) return story.created_at;
  }
  return null;
}

// =================== sections ===================

/** Name of the section this task belongs to *in the given project*. */
function sectionForProject(task, projectGid) {
  const memberships = Array.isArray(task.memberships) ? task.memberships : [];
  const m =
    memberships.find((x) => x && x.project && x.project.gid === projectGid && x.section) ||
    memberships.find((x) => x && x.section);
  return (m && m.section && m.section.name) || null;
}

// =================== project custom fields ===================

function findCustomField(project, fieldName) {
  if (!project.custom_fields || project.custom_fields.length === 0) return null;
  const wanted = fieldName.toLowerCase();
  return project.custom_fields.find((cf) => (cf.name || '').toLowerCase() === wanted) || null;
}

function getWebsiteType(project) {
  const f = findCustomField(project, 'type');
  if (!f) return 'N/A';
  return f.display_value || f.text_value || 'N/A';
}

function getSalePrice(project) {
  const f = findCustomField(project, 'sale price');
  if (!f) return 'N/A';
  if (f.number_value != null) return f.number_value;
  if (f.display_value) {
    const numeric = parseFloat(String(f.display_value).replace(/[,$]/g, ''));
    if (!isNaN(numeric)) return numeric;
    return f.display_value;
  }
  return f.text_value || 'N/A';
}

function getEcommerce(project) {
  const f = findCustomField(project, 'e-commerce');
  if (!f) return 'No';
  return f.display_value || f.text_value || 'No';
}

// =================== launch detection + durations ===================

function isLaunchName(name) {
  const n = (name || '').toLowerCase();
  if (n.includes('launch')) return true;
  if (n.includes('go live') || n.includes('go-live') || n.includes('golive')) return true;
  if (n.includes('project completed') || n.includes('site completed')) return true;
  return (
    /(^|\s)completed(\s|$)/.test(n) &&
    !/\b(form|qa|onboarding|checklist|review)\s+completed\b/.test(n)
  );
}

function computeProjectDurations(projects, tasksByGid, { now = Date.now() } = {}) {
  const durations = [];

  for (const project of projects) {
    if (isSkippedProject(project.name)) continue;
    const tasks = tasksByGid[project.gid];
    if (!Array.isArray(tasks) || tasks.length === 0) continue;

    // Skip projects whose first task lists it under "Video and Photo Projects".
    const firstTaskProjects = tasks[0] && tasks[0].projects;
    if (Array.isArray(firstTaskProjects)) {
      const inVideoPhoto = firstTaskProjects.some(
        (p) => p.name && p.name.toLowerCase() === 'video and photo projects'
      );
      if (inVideoPhoto) continue;
    }

    // Launch task: tightened keyword match, LATEST completed_at wins.
    let launchTime = -Infinity;
    for (const t of tasks) {
      if (!t.completed || !t.completed_at || !t.name) continue;
      if (!isLaunchName(t.name)) continue;
      const time = new Date(t.completed_at).getTime();
      if (!isNaN(time) && time > launchTime) launchTime = time;
    }

    let startTime = Infinity;
    for (const t of tasks) {
      const time = t.created_at ? new Date(t.created_at).getTime() : NaN;
      if (!isNaN(time) && time < startTime) startTime = time;
    }
    if (startTime === Infinity) continue;

    const type = getWebsiteType(project);
    const salePrice = getSalePrice(project);
    const ecommerce = getEcommerce(project);
    const weeklyRevenueFor = (durationDays) => {
      if (typeof salePrice !== 'number' || salePrice <= 0) return undefined;
      if (durationDays < WEEKLY_REVENUE_MIN_DAYS) return undefined;
      return salePrice / (durationDays / 7);
    };

    const base = {
      name: project.name,
      gid: project.gid,
      created: new Date(startTime).toISOString(),
      type,
      salePrice,
      ecommerce,
    };

    if (launchTime > -Infinity) {
      const duration = Math.round((launchTime - startTime) / DAY_MS);
      if (duration <= 0) continue;
      durations.push({
        ...base,
        duration,
        completed: new Date(launchTime).toISOString(),
        weeklyRevenue: weeklyRevenueFor(duration),
      });
    } else {
      const duration = Math.round((now - startTime) / DAY_MS);
      durations.push({
        ...base,
        duration,
        completed: '',
        inProgress: true,
        weeklyRevenue: weeklyRevenueFor(duration),
      });
    }
  }

  return durations;
}

module.exports = {
  ENRICH_VERSION,
  SKIP_LIST,
  normalizeName,
  isSkippedProject,
  findFirstMeaningfulActivity,
  findFirstAssignment,
  sectionForProject,
  getWebsiteType,
  getSalePrice,
  getEcommerce,
  isLaunchName,
  computeProjectDurations,
};
