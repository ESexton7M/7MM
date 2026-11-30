import { useState, useEffect, useCallback, useMemo, useRef } from 'react';

import LoadingSpinner from './components/LoadingSpinner';
import ErrorDisplay from './components/ErrorDisplay';
import DashboardView from './components/DashboardView';
import Header from './components/Header';
import CacheStatusIndicator from './components/CacheStatusIndicator';
import { ComparisonTabs } from './components/ComparisonTabs';
import { AnimatedSection } from './hooks/useAnimations';
import { calculateStatistics, formatNumber, toWeeks } from './utils/statistics';
import { buildProjectData, sortProjectDurations } from './utils/dashboard';
import { parseLocalDate, toLocalDateString } from './utils/dates';
import { filterSkippedProjects, isWebsiteProject } from './utils/projectFilter';
import {
  clearTaskMemo,
  getCacheStatus,
  getCachedAnalyzedData,
  getCachedProjects,
  getCachedProjectTasks,
  startServerRefresh,
  UnauthorizedError,
} from './utils/serverCache';

import type { CacheStatus, Project, ProjectData, ProjectDuration, SessionUser } from './types';

// All Asana fetching happens server-side (see app.js / server/). The
// frontend reads the server cache via /api/cache/* and never holds a token.

const STATUS_POLL_MS = 30_000;
const REFRESH_POLL_MS = 3_000;
const REFRESH_TIMEOUT_MS = 30 * 60 * 1000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const errorMessage = (err: unknown, fallback: string) => (err instanceof Error && err.message ? err.message : fallback);

function defaultDateRange() {
  const start = new Date();
  start.setFullYear(start.getFullYear() - 5);
  const end = new Date();
  end.setFullYear(end.getFullYear() + 1);
  return { start: toLocalDateString(start), end: toLocalDateString(end) };
}

const uniqueSorted = (values: string[]) => Array.from(new Set(values)).sort((a, b) => a.localeCompare(b));

const inputClass =
  'w-full h-10 bg-[#1e1e1e] text-gray-200 rounded-md px-3 border border-gray-700 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-transparent transition-all duration-300';

interface AppProps {
  user?: SessionUser | null;
  onSignOut?: () => void;
}

export default function App({ user, onSignOut }: AppProps) {
  // Dataset (from the server cache)
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectDurations, setProjectDurations] = useState<ProjectDuration[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string>('');
  const [analysisError, setAnalysisError] = useState('');
  const [dataVersion, setDataVersion] = useState(0);
  const [cacheStatus, setCacheStatus] = useState<CacheStatus | null>(null);

  // Server refresh
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [refreshMessage, setRefreshMessage] = useState<string>('');

  // Selected project
  const [selectedProjectGid, setSelectedProjectGid] = useState<string>('');
  const [projectData, setProjectData] = useState<ProjectData | null>(null);
  const [projectLoading, setProjectLoading] = useState(false);
  const [projectError, setProjectError] = useState('');

  // Sorting and filtering state for project comparison
  const [projectSort, setProjectSort] = useState<string>('duration-asc');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [highlightQuery, setHighlightQuery] = useState<string>('');
  const [typeFilter, setTypeFilter] = useState<string>('all');
  const [ecommerceFilter, setEcommerceFilter] = useState<string>('all');
  const [showCompletedOnly, setShowCompletedOnly] = useState<boolean>(true);
  const [dateRange, setDateRange] = useState(defaultDateRange);
  const [dateFilterMode, setDateFilterMode] = useState<'started' | 'completed' | 'either'>('either');

  const projectSelectRef = useRef<HTMLDivElement>(null);

  // ---------- data loading ----------

  const refreshStatus = useCallback(async () => {
    try {
      setCacheStatus(await getCacheStatus());
    } catch (err) {
      if (!(err instanceof UnauthorizedError)) console.warn('Failed to fetch cache status:', err);
    }
  }, []);

  /** (Re)load the project list and the server-computed analysis. */
  const loadData = useCallback(async () => {
    setLoading(true);
    setError('');
    setAnalysisError('');
    clearTaskMemo();
    try {
      const [cachedProjects, analyzed] = await Promise.all([getCachedProjects(), getCachedAnalyzedData()]);
      if (!cachedProjects || cachedProjects.length === 0) {
        setProjects([]);
        setProjectDurations([]);
        setError('The server cache is empty. Click "Refresh from Asana" to populate it.');
        return;
      }
      const visible = filterSkippedProjects(cachedProjects).sort((a, b) => a.name.localeCompare(b.name));
      setProjects(visible);
      // Keep the current selection if the project still exists.
      setSelectedProjectGid((prev) => (visible.some((p) => p.gid === prev) ? prev : visible[0]?.gid ?? ''));
      setProjectDurations(analyzed ?? []);
      if (!analyzed || analyzed.length === 0) {
        setAnalysisError('No analyzed project data yet. Click "Refresh from Asana" to build it.');
      }
    } catch (err) {
      if (!(err instanceof UnauthorizedError)) setError(errorMessage(err, 'Failed to load data from the server.'));
    } finally {
      setDataVersion((v) => v + 1);
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
    refreshStatus();
    const id = setInterval(refreshStatus, STATUS_POLL_MS);
    return () => clearInterval(id);
  }, [loadData, refreshStatus]);

  // Load the selected project's tasks (re-runs after every reload, even if
  // the selection didn't change - previously "Reload from Cache" cleared the
  // dashboard and never brought it back).
  useEffect(() => {
    if (!selectedProjectGid) {
      setProjectData(null);
      return undefined;
    }
    let cancelled = false;
    setProjectLoading(true);
    setProjectError('');
    getCachedProjectTasks(selectedProjectGid)
      .then((tasks) => {
        if (cancelled) return;
        if (!tasks || tasks.length === 0) {
          setProjectData(null);
          setProjectError('No cached tasks for this project yet. Click "Refresh from Asana" to populate the cache.');
        } else {
          setProjectData(buildProjectData(tasks));
        }
      })
      .catch((err: unknown) => {
        if (!cancelled && !(err instanceof UnauthorizedError)) setProjectError(errorMessage(err, 'Failed to load tasks.'));
      })
      .finally(() => {
        if (!cancelled) setProjectLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedProjectGid, dataVersion]);

  // Ask the server to refresh its Asana cache; poll status until it's done, then reload.
  const handleServerRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    setRefreshMessage('Starting server-side refresh...');
    setError('');
    try {
      await startServerRefresh(); // 'started' or 'already-running' - either way, wait for it
      const startedAt = Date.now();
      while (Date.now() - startedAt < REFRESH_TIMEOUT_MS) {
        await sleep(REFRESH_POLL_MS);
        const status = await getCacheStatus();
        setCacheStatus(status);
        if (!status.refreshInProgress) {
          if (status.refreshError) throw new Error(`Refresh failed: ${status.refreshError}`);
          setRefreshMessage(`Refresh complete - ${status.projectCount} projects cached.`);
          await loadData();
          setTimeout(() => setRefreshMessage(''), 8000);
          return;
        }
        setRefreshMessage(`Refreshing from Asana... (${Math.round((Date.now() - startedAt) / 1000)}s elapsed)`);
      }
      throw new Error('Server-side refresh is taking longer than 30 minutes; check /api/health.');
    } catch (err) {
      setRefreshMessage('');
      if (!(err instanceof UnauthorizedError)) setError(errorMessage(err, 'Refresh failed'));
    } finally {
      setRefreshing(false);
    }
  };

  // ---------- filtering + sorting (pure, no network) ----------

  const typeOptions = useMemo(() => uniqueSorted(projectDurations.map((p) => String(p.type || 'N/A'))), [projectDurations]);
  const ecommerceOptions = useMemo(
    () => uniqueSorted(projectDurations.map((p) => String(p.ecommerce || 'No'))),
    [projectDurations]
  );

  const filteredDurations = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    const start = dateRange.start ? parseLocalDate(dateRange.start) : null;
    const end = dateRange.end ? parseLocalDate(dateRange.end, true) : null; // inclusive end date
    const inRange = (value: string) => {
      if (!value) return false;
      const d = new Date(value);
      if (isNaN(d.getTime())) return false;
      return (!start || d >= start) && (!end || d <= end);
    };

    const filtered = projectDurations.filter((project) => {
      if (query && !project.name.toLowerCase().includes(query)) return false;
      if (typeFilter !== 'all' && String(project.type || 'N/A').toLowerCase() !== typeFilter.toLowerCase()) return false;
      if (ecommerceFilter !== 'all' && String(project.ecommerce || 'No') !== ecommerceFilter) return false;
      if (showCompletedOnly && !(project.completed && project.completed.trim() !== '')) return false;
      if (start || end) {
        if (dateFilterMode === 'started' && !inRange(project.created)) return false;
        if (dateFilterMode === 'completed' && !inRange(project.completed)) return false;
        if (dateFilterMode === 'either' && !inRange(project.created) && !inRange(project.completed)) return false;
      }
      return true;
    });
    return sortProjectDurations(filtered, projectSort);
  }, [projectDurations, searchQuery, dateRange, projectSort, typeFilter, ecommerceFilter, dateFilterMode, showCompletedOnly]);

  const highlightedProjects = useMemo(
    () =>
      highlightQuery
        .toLowerCase()
        .split(',')
        .map((q) => q.trim())
        .filter((q) => q.length > 0),
    [highlightQuery]
  );

  // Stats use the same population as the Project Overview chart (website
  // projects) and only COMPLETED ones: in-progress "days since start" keeps
  // growing and would inflate mean / range / standard deviation.
  const overallStats = useMemo(
    () => calculateStatistics(filteredDurations.filter((p) => !p.inProgress && isWebsiteProject(p)).map((p) => p.duration)),
    [filteredDurations]
  );

  const handleClearFilters = () => {
    setSearchQuery('');
    setHighlightQuery('');
    setTypeFilter('all');
    setEcommerceFilter('all');
    setDateFilterMode('either');
    setShowCompletedOnly(true);
    setDateRange(defaultDateRange());
  };

  // Keep start <= end by moving the other bound.
  const handleDateChange = (field: 'start' | 'end', value: string) => {
    setDateRange((prev) => {
      const next = { ...prev, [field]: value };
      if (next.start && next.end && next.start > next.end) {
        if (field === 'start') next.end = value;
        else next.start = value;
      }
      return next;
    });
  };

  // Clicking a project in the chart selects it and scrolls to the selector.
  const handleProjectClick = useCallback(
    (clicked: ProjectDuration) => {
      const project = projects.find((p) => p.gid === clicked.gid) ?? projects.find((p) => p.name === clicked.name);
      if (!project) return;
      setSelectedProjectGid(project.gid);
      const el = projectSelectRef.current;
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
        el.style.transition = 'box-shadow 0.3s';
        el.style.boxShadow = '0 0 20px 4px rgba(129, 140, 248, 0.6)';
        setTimeout(() => {
          el.style.boxShadow = '';
        }, 1500);
      }
    },
    [projects]
  );

  const weeks = (days: number) => `${formatNumber(toWeeks(days))} weeks`;
  const days = (d: number) => `(${formatNumber(d)} days)`;

  return (
    <div className="min-h-screen bg-gray-900 text-gray-200 p-3 sm:p-4 md:p-6 lg:p-8">
      <div className="max-w-7xl mx-auto space-y-6 md:space-y-8">
        <AnimatedSection delay={0}>
          <Header user={user} onSignOut={onSignOut} />
        </AnimatedSection>

        <div className="space-y-6 md:space-y-8">
          <AnimatedSection delay={100}>
            <div className="card">
              <div className="flex flex-col sm:flex-row justify-between items-center gap-4">
                <div className="flex flex-col sm:flex-row gap-2 flex-grow w-full sm:w-auto">
                  <button
                    onClick={() => loadData()}
                    disabled={loading || refreshing}
                    className="btn-primary w-full sm:w-auto flex-grow flex items-center justify-center"
                  >
                    {loading ? 'Loading...' : 'Reload from Cache'}
                  </button>
                  <button
                    onClick={handleServerRefresh}
                    disabled={refreshing || loading}
                    title="Have the server pull fresh data from Asana now"
                    className="w-full sm:w-auto px-4 py-2 rounded-md font-medium bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 disabled:cursor-not-allowed text-white transition-colors flex items-center justify-center"
                  >
                    {refreshing ? 'Refreshing...' : 'Refresh from Asana'}
                  </button>
                </div>
                <CacheStatusIndicator status={cacheStatus} />
              </div>
              {refreshMessage && <div className="text-center mt-3 text-emerald-300 animate-pulse">{refreshMessage}</div>}
              {error && <ErrorDisplay message={error} />}
            </div>
          </AnimatedSection>

          {/* Cross-Project Duration Comparison Section */}
          <AnimatedSection delay={200}>
            <div className="card mt-6 sm:mt-8">
              <div className="space-y-4 sm:space-y-6">
                <h2 className="text-xl sm:text-2xl font-bold">Project &amp; Section Comparisons</h2>

                <div className="grid grid-cols-1 gap-y-6">
                  <div className="grid grid-cols-1 lg:grid-cols-3 gap-x-6 gap-y-6">
                    {/* Search Projects */}
                    <div className="w-full">
                      <label htmlFor="project-search" className="block text-sm font-medium text-gray-300 mb-2">
                        Search Projects
                      </label>
                      <input
                        id="project-search"
                        type="text"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="Search by project name..."
                        className={inputClass}
                      />
                    </div>

                    {/* Date Range */}
                    <div className="w-full">
                      <span className="block text-sm font-medium text-gray-300 mb-2">Date Range</span>
                      <div className="grid grid-cols-2 gap-x-2">
                        <input
                          type="date"
                          aria-label="Start date"
                          value={dateRange.start}
                          onChange={(e) => handleDateChange('start', e.target.value)}
                          className={inputClass}
                        />
                        <input
                          type="date"
                          aria-label="End date"
                          value={dateRange.end}
                          onChange={(e) => handleDateChange('end', e.target.value)}
                          className={inputClass}
                        />
                      </div>
                      <div className="mt-2 flex flex-wrap gap-3">
                        {(
                          [
                            ['either', 'Started OR Completed', 'text-purple-600 focus:ring-purple-500'],
                            ['started', 'Started', 'text-blue-600 focus:ring-blue-500'],
                            ['completed', 'Completed', 'text-green-600 focus:ring-green-500'],
                          ] as const
                        ).map(([mode, label, colorClasses]) => (
                          <label key={mode} className="flex items-center cursor-pointer">
                            <input
                              type="radio"
                              name="dateFilterMode"
                              checked={dateFilterMode === mode}
                              onChange={() => setDateFilterMode(mode)}
                              className={`w-4 h-4 ${colorClasses} bg-gray-700 border-gray-600 focus:ring-2`}
                            />
                            <span className="ml-2 text-sm text-gray-300">{label}</span>
                          </label>
                        ))}
                      </div>
                    </div>

                    {/* Sort */}
                    <div className="w-full">
                      <label htmlFor="project-sort" className="block text-sm font-medium text-gray-300 mb-2">
                        Sort Projects By
                      </label>
                      <select id="project-sort" value={projectSort} onChange={(e) => setProjectSort(e.target.value)} className={inputClass}>
                        <option value="duration-asc">Shortest Duration</option>
                        <option value="duration-desc">Longest Duration</option>
                        <option value="created-asc">Oldest Creation Date</option>
                        <option value="created-desc">Newest Creation Date</option>
                        <option value="completed-asc">Oldest Completion Date</option>
                        <option value="completed-desc">Newest Completion Date</option>
                        <option value="type-asc">Type (A-Z)</option>
                        <option value="type-desc">Type (Z-A)</option>
                        <option value="price-asc">Price (Low to High)</option>
                        <option value="price-desc">Price (High to Low)</option>
                        <option value="ecommerce-asc">E-commerce (A-Z)</option>
                        <option value="ecommerce-desc">E-commerce (Z-A)</option>
                        <option value="alpha-asc">A-Z</option>
                        <option value="alpha-desc">Z-A</option>
                      </select>
                    </div>

                    {/* Type Filter - options come from the data */}
                    <div className="w-full">
                      <label htmlFor="type-filter" className="block text-sm font-medium text-gray-300 mb-2">
                        Filter by Type
                      </label>
                      <select id="type-filter" value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)} className={inputClass}>
                        <option value="all">All Types</option>
                        {typeOptions.map((t) => (
                          <option key={t} value={t}>
                            {t}
                          </option>
                        ))}
                      </select>
                    </div>

                    {/* E-commerce Filter */}
                    <div className="w-full">
                      <label htmlFor="ecommerce-filter" className="block text-sm font-medium text-gray-300 mb-2">
                        Filter by E-commerce
                      </label>
                      <select
                        id="ecommerce-filter"
                        value={ecommerceFilter}
                        onChange={(e) => setEcommerceFilter(e.target.value)}
                        className={inputClass}
                      >
                        <option value="all">All Projects</option>
                        {ecommerceOptions.map((v) => (
                          <option key={v} value={v}>
                            {v === 'Yes' ? 'E-commerce' : v === 'No' ? 'No E-commerce' : v}
                          </option>
                        ))}
                      </select>
                    </div>

                    {/* Clear Filters Button */}
                    <div className="w-full flex items-end">
                      <button
                        onClick={handleClearFilters}
                        className="w-full h-10 bg-red-600 hover:bg-red-700 text-white font-medium rounded-md px-4 transition-all duration-300 focus:outline-none focus:ring-2 focus:ring-red-500 focus:ring-offset-2 focus:ring-offset-[#0d1117] flex items-center justify-center gap-2"
                      >
                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                        </svg>
                        Clear All Filters
                      </button>
                    </div>
                  </div>

                  {/* Highlight Projects */}
                  <div className="w-full">
                    <label htmlFor="highlight-search" className="block text-sm font-medium text-gray-300 mb-2">
                      Highlight Projects
                      <span className="text-gray-400 text-xs ml-2">(comma-separated)</span>
                    </label>
                    <input
                      id="highlight-search"
                      type="text"
                      value={highlightQuery}
                      onChange={(e) => setHighlightQuery(e.target.value)}
                      placeholder="Project1, Project2, Project3..."
                      className={inputClass}
                    />
                  </div>

                  {/* Show Completed Only Checkbox */}
                  <div className="w-full flex items-center">
                    <label className="flex items-center cursor-pointer space-x-3">
                      <input
                        type="checkbox"
                        checked={showCompletedOnly}
                        onChange={(e) => setShowCompletedOnly(e.target.checked)}
                        className="w-5 h-5 text-indigo-600 bg-gray-700 border-gray-600 rounded focus:ring-indigo-500 focus:ring-2 cursor-pointer"
                      />
                      <span className="text-sm font-medium text-gray-300">Show Completed Projects Only</span>
                    </label>
                  </div>
                </div>

                {analysisError && <p className="text-red-400 mt-4 text-center">{analysisError}</p>}
                {filteredDurations.length > 0 ? (
                  <div className="mt-8">
                    <ComparisonTabs
                      projectDurations={filteredDurations}
                      highlightedProjects={highlightedProjects}
                      sortMethod={projectSort}
                      onProjectClick={handleProjectClick}
                      dataVersion={dataVersion}
                    />

                    {/* Overall Project Statistics */}
                    <div className="mt-8 pt-6 border-t border-gray-700">
                      <h3 className="text-xl font-bold mb-6 text-center">Overall Project Statistics</h3>
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
                        <div className="bg-gray-800/60 p-5 rounded-xl border border-gray-700 text-center">
                          <p className="text-sm font-medium text-gray-400 mb-2">Mean Duration</p>
                          <p className="text-2xl font-bold text-indigo-400">{weeks(overallStats.mean)}</p>
                          <p className="text-xs text-gray-500 mt-1">{days(overallStats.mean)}</p>
                        </div>
                        <div className="bg-gray-800/60 p-5 rounded-xl border border-gray-700 text-center">
                          <p className="text-sm font-medium text-gray-400 mb-2">Median Duration</p>
                          <p className="text-2xl font-bold text-green-400">{weeks(overallStats.median)}</p>
                          <p className="text-xs text-gray-500 mt-1">{days(overallStats.median)}</p>
                        </div>
                        <div className="bg-gray-800/60 p-5 rounded-xl border border-gray-700 text-center">
                          <p className="text-sm font-medium text-gray-400 mb-2">Range Duration</p>
                          <p className="text-2xl font-bold text-purple-400">{weeks(overallStats.range)}</p>
                          <p className="text-xs text-gray-500 mt-1">{days(overallStats.range)}</p>
                        </div>
                        <div className="bg-gray-800/60 p-5 rounded-xl border border-gray-700 text-center">
                          <p className="text-sm font-medium text-gray-400 mb-2">Skewness</p>
                          <p className="text-2xl font-bold text-amber-400">{formatNumber(overallStats.skewness, 2)}</p>
                          <p className="text-xs text-gray-500 mt-1">
                            {overallStats.skewness > 0 ? 'Right-skewed' : overallStats.skewness < 0 ? 'Left-skewed' : 'Symmetric'}
                          </p>
                        </div>
                        <div className="bg-gray-800/60 p-5 rounded-xl border border-gray-700 text-center">
                          <p className="text-sm font-medium text-gray-400 mb-2">Standard Deviation</p>
                          <p className="text-2xl font-bold text-orange-400">{weeks(overallStats.standardDeviation)}</p>
                          <p className="text-xs text-gray-500 mt-1">{days(overallStats.standardDeviation)}</p>
                        </div>
                        <div className="bg-gray-800/60 p-5 rounded-xl border border-gray-700 text-center">
                          <p className="text-sm font-medium text-gray-400 mb-2">Shortest Project</p>
                          <p className="text-2xl font-bold text-cyan-400">{overallStats.count > 0 ? weeks(overallStats.min) : 'N/A'}</p>
                          <p className="text-xs text-gray-500 mt-1">{overallStats.count > 0 ? days(overallStats.min) : ''}</p>
                        </div>
                        <div className="bg-gray-800/60 p-5 rounded-xl border border-gray-700 text-center">
                          <p className="text-sm font-medium text-gray-400 mb-2">Longest Project</p>
                          <p className="text-2xl font-bold text-rose-400">{overallStats.count > 0 ? weeks(overallStats.max) : 'N/A'}</p>
                          <p className="text-xs text-gray-500 mt-1">{overallStats.count > 0 ? days(overallStats.max) : ''}</p>
                        </div>
                        <div className="bg-gray-800/60 p-5 rounded-xl border border-gray-700 text-center">
                          <p className="text-sm font-medium text-gray-400 mb-2">Sample Size</p>
                          <p className="text-2xl font-bold text-gray-200">{overallStats.count} projects</p>
                          <p className="text-xs text-gray-500 mt-1">completed website projects</p>
                        </div>
                      </div>
                    </div>
                  </div>
                ) : (
                  !loading && <p className="text-center text-gray-400 mt-8">No projects found matching your criteria.</p>
                )}
              </div>
            </div>
          </AnimatedSection>

          {projects.length > 0 && (
            <AnimatedSection delay={300}>
              <div ref={projectSelectRef} className="card mt-6 sm:mt-8">
                <label htmlFor="project-select" className="block text-sm font-medium text-gray-300 mb-2">
                  Select a Project
                </label>
                <div className="relative">
                  <select
                    id="project-select"
                    value={selectedProjectGid}
                    onChange={(e) => setSelectedProjectGid(e.target.value)}
                    className="select-field bg-gray-800 text-white text-base sm:text-lg border border-indigo-500 rounded-lg py-3 px-4 focus:outline-none focus:ring-2 focus:ring-indigo-500 w-full"
                    style={{ minWidth: '220px', fontWeight: 600, letterSpacing: '0.02em' }}
                  >
                    {projects.map((p) => (
                      <option key={p.gid} value={p.gid} className="bg-gray-900 text-white">
                        {p.name}
                      </option>
                    ))}
                  </select>
                  <div className="pointer-events-none absolute inset-y-0 right-0 flex items-center px-2 text-gray-400">
                    <svg className="fill-current h-4 w-4" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" aria-hidden="true">
                      <path d="M9.293 12.95l.707.707L15.657 8l-1.414-1.414L10 10.828 5.757 6.586 4.343 8z" />
                    </svg>
                  </div>
                </div>
                {projectLoading && <p className="text-center mt-3 text-indigo-300 animate-pulse">Loading project...</p>}
                {projectError && <ErrorDisplay message={projectError} />}
              </div>
            </AnimatedSection>
          )}

          {loading && projectDurations.length === 0 && (
            <div className="fixed inset-0 z-50 flex items-center justify-center" style={{ background: 'rgba(0,0,0,0.18)' }}>
              <div className="flex flex-col items-center">
                <LoadingSpinner />
                <span className="mt-4 text-lg text-gray-200 font-semibold animate-pulse">Loading...</span>
              </div>
            </div>
          )}
          {projectData && !projectLoading && (
            <AnimatedSection delay={400}>
              <DashboardView projectData={projectData} />
            </AnimatedSection>
          )}
        </div>
      </div>
    </div>
  );
}
