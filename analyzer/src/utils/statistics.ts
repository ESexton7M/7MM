/**
 * Utility functions for statistical calculations and time conversions
 */

/** Days -> weeks, unrounded (use for chart values and averages). */
export function toWeeks(days: number): number {
  return days / 7;
}

/**
 * Convert days to weeks, rounded
 * @param days Number of days
 * @returns Number of weeks (rounded)
 */
export function daysToWeeks(days: number): number {
  return Math.round(days / 7);
}

/**
 * Format duration in weeks with proper pluralization
 * @param days Number of days
 * @returns Formatted string (e.g., "32 weeks", "1 week")
 */
export function formatDurationInWeeks(days: number): string {
  const weeks = daysToWeeks(days);
  return weeks === 1 ? '1 week' : `${weeks} weeks`;
}

/**
 * Calculate mean (average) of an array of numbers
 */
export function calculateMean(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

/**
 * Calculate median of an array of numbers
 */
export function calculateMedian(values: number[]): number {
  if (values.length === 0) return 0;

  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);

  if (sorted.length % 2 === 0) {
    return ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
  }
  return sorted[middle] ?? 0;
}

/**
 * Calculate range (max - min) of an array of numbers
 */
export function calculateRange(values: number[]): number {
  if (values.length === 0) return 0;
  return Math.max(...values) - Math.min(...values);
}

/**
 * Population standard deviation
 */
export function calculateStandardDeviation(values: number[]): number {
  if (values.length === 0) return 0;
  const mean = calculateMean(values);
  return Math.sqrt(calculateMean(values.map((value) => (value - mean) ** 2)));
}

/**
 * Adjusted Fisher-Pearson sample skewness (what Excel's SKEW() returns).
 * Negative = left-skewed, positive = right-skewed. Undefined for n < 3.
 */
export function calculateSkewness(values: number[]): number {
  const n = values.length;
  if (n < 3) return 0;

  const mean = calculateMean(values);
  // This formula needs the *sample* standard deviation (n - 1); using the
  // population one overstated skewness for small samples.
  const sampleSd = Math.sqrt(values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / (n - 1));
  if (sampleSd === 0) return 0;

  const skewSum = values.reduce((sum, value) => sum + ((value - mean) / sampleSd) ** 3, 0);
  return (n / ((n - 1) * (n - 2))) * skewSum;
}

/**
 * Calculate comprehensive statistics for an array of values
 */
export function calculateStatistics(values: number[]) {
  if (values.length === 0) {
    return { mean: 0, median: 0, range: 0, skewness: 0, standardDeviation: 0, min: 0, max: 0, count: 0 };
  }

  const min = Math.min(...values);
  const max = Math.max(...values);

  return {
    mean: calculateMean(values),
    median: calculateMedian(values),
    range: max - min,
    skewness: calculateSkewness(values),
    standardDeviation: calculateStandardDeviation(values),
    min,
    max,
    count: values.length,
  };
}

/**
 * Format a number to at most `decimals` decimal places (trailing zeros dropped)
 */
export function formatNumber(value: number, decimals: number = 1): string {
  if (!Number.isFinite(value)) return '0';
  return Number(value.toFixed(decimals)).toString();
}

/** "$12,345" - whole dollars, or "N/A" for non-numeric values. */
export function formatCurrency(value: number | string | undefined | null): string {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return `$${Math.round(value).toLocaleString('en-US')}`;
  }
  return 'N/A';
}
