import projectSkipList from '../config/projectSkipList.json';
import type { ProjectDuration } from '../types';

/**
 * Project name filters shared by the dashboard views.
 *
 * The skip list lives in config/projectSkipList.json and is read by both
 * this file and the server (server/heuristics.js), so the two can no longer
 * drift apart. Matching is case- and whitespace-insensitive.
 */

const normalize = (name: string) => name.trim().replace(/\s+/g, ' ').toLowerCase();
const skipSet = new Set((projectSkipList as string[]).map(normalize));

export function shouldSkipProject(projectName: string): boolean {
  return skipSet.has(normalize(projectName));
}

/** Removes projects on the configured skip list. */
export function filterSkippedProjects<T extends { name: string }>(projects: T[]): T[] {
  return projects.filter((project) => !shouldSkipProject(project.name));
}

/** Internal 7 Mountains projects (excluded from client-facing comparisons). */
export function isInternalProject(projectName: string): boolean {
  const lowerName = projectName.toLowerCase();
  return (
    lowerName.includes('7mm') ||
    lowerName.includes('7 mountain') ||
    lowerName.includes('7mc') ||
    /^7\s*m+/.test(lowerName)
  );
}

const NON_WEBSITE_TYPES = ['video', 'photography', 'n/a', 'logo', 'branding'];

/** True unless the project's Type marks it as a non-website engagement. */
export function isWebsiteProject(project: Pick<ProjectDuration, 'type'>): boolean {
  const type = (project.type || '').toLowerCase();
  return !NON_WEBSITE_TYPES.some((excluded) => type.includes(excluded));
}
