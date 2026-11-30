import type { Task } from '../types';

/**
 * The four project phases the comparison views report on. These match the
 * section names in the Asana project template.
 */
export const REQUIRED_SECTIONS = ['Onboarding Phase', 'Mockup Phase', 'Development Phase', 'Launch'] as const;
export type Phase = (typeof REQUIRED_SECTIONS)[number];

export const ONBOARDING_SECTION: Phase = 'Onboarding Phase';

const hasWord = (text: string, word: string) => new RegExp(`\\b${word}\\b`).test(text);

/**
 * Maps a section (or task) name to one of the four phases, or null when it
 * doesn't look like any of them.
 */
export function mapToRequiredSection(sectionName: string): Phase | null {
  if ((REQUIRED_SECTIONS as readonly string[]).includes(sectionName)) return sectionName as Phase;

  const s = sectionName.toLowerCase();

  if (
    s.includes('onboard') ||
    s.includes('discovery') ||
    s.includes('planning') ||
    s.includes('requirements') ||
    s.includes('concept') ||
    s.includes('kickoff') ||
    s.includes('research')
  ) {
    return 'Onboarding Phase';
  }
  if (
    s.includes('mock') ||
    s.includes('design') ||
    s.includes('wireframe') ||
    s.includes('prototype') ||
    // whole words only: "build", "guide", "quiz" contain "ui"
    hasWord(s, 'ui') ||
    hasWord(s, 'ux') ||
    s.includes('visual') ||
    s.includes('purchase') ||
    s.includes('domain')
  ) {
    return 'Mockup Phase';
  }
  if (
    s.includes('dev') ||
    s.includes('implement') ||
    s.includes('code') ||
    s.includes('build') ||
    s.includes('construction') ||
    s.includes('programming') ||
    s.includes('integration')
  ) {
    return 'Development Phase';
  }
  if (
    s.includes('launch') ||
    s.includes('deploy') ||
    s.includes('release') ||
    s.includes('go live') ||
    s.includes('publish') ||
    s.includes('production') ||
    s.includes('complete') ||
    s.includes('finished')
  ) {
    return 'Launch';
  }

  const numbered = /^(phase|step|stage|milestone)\s*([1-4a-d])/i.exec(s);
  if (numbered && numbered[2]) {
    const idx = '1234'.indexOf(numbered[2]) >= 0 ? '1234'.indexOf(numbered[2]) : 'abcd'.indexOf(numbered[2]);
    return REQUIRED_SECTIONS[idx] ?? null;
  }
  if (s === 'unsorted') return 'Onboarding Phase';
  return null;
}

/**
 * Legacy inference for caches written before the server recorded each
 * task's Asana section: guess from "Section: Task" / "[Section] Task" name
 * prefixes or keywords, defaulting to Onboarding.
 */
function inferPhaseFromName(task: Task): Phase {
  const name = task.name || '';
  const prefix = /^([^:]+):/.exec(name)?.[1] ?? /^\[([^\]]+)\]/.exec(name)?.[1];
  if (prefix) {
    const mapped = mapToRequiredSection(prefix.trim());
    if (mapped) return mapped;
  }
  return mapToRequiredSection(name) ?? ONBOARDING_SECTION;
}

/**
 * Phase a task belongs to. Uses the task's real Asana section when the
 * server provided one; tasks in sections that aren't one of the four phases
 * are excluded (null) instead of being lumped into Onboarding.
 */
export function getTaskPhase(task: Task): Phase | null {
  if (typeof task.section === 'string' && task.section.trim()) {
    return mapToRequiredSection(task.section.trim());
  }
  return inferPhaseFromName(task);
}
