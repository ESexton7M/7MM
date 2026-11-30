/**
 * Colors for the four project phases (see utils/phases.ts).
 */

const PHASE_COLORS: Record<string, { base: string; light: string }> = {
  onboarding: { base: '#3b82f6', light: '#60a5fa' }, // blue
  mockup: { base: '#8b5cf6', light: '#a78bfa' }, // purple
  design: { base: '#8b5cf6', light: '#a78bfa' },
  development: { base: '#10b981', light: '#34d399' }, // emerald
  launch: { base: '#f59e0b', light: '#fcd34d' }, // amber
};

const OTHER = { base: '#6b7280', light: '#9ca3af' };

/**
 * Returns a color for a phase / section name ("Onboarding Phase",
 * "mockup", "Launch", ...). Unknown names get gray.
 */
export function getSectionCategoryColor(category: string, isInProgress?: boolean): string {
  const key = category.trim().toLowerCase().replace(/\s+phase$/, '');
  const color = PHASE_COLORS[key] ?? OTHER;
  return isInProgress ? color.light : color.base;
}
