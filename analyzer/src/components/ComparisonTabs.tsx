import React, { useEffect, useMemo, useState } from 'react';
import type { ProjectDuration, Task } from '../types';
import ProjectDurationChart from './ProjectDurationChart';
import MonthlyTimelineView from './MonthlyTimelineView';
import { getSectionCategoryColor } from '../config/sectionPhases';
import { formatDurationInWeeks, calculateStatistics, formatNumber, formatCurrency, toWeeks } from '../utils/statistics';
import { isInternalProject, isWebsiteProject } from '../utils/projectFilter';
import { REQUIRED_SECTIONS, type Phase } from '../utils/phases';
import {
  computeSectionDuration,
  computeCondensedProject,
  hasOverlappingSections,
  type CondensedProject,
} from '../utils/sectionAnalysis';
import { loadTasksForProjects, UnauthorizedError } from '../utils/serverCache';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Cell,
  ScatterChart,
  Scatter,
  ZAxis,
  PieChart,
  Pie,
  Legend,
} from 'recharts';

interface ComparisonTabsProps {
  projectDurations: ProjectDuration[];
  highlightedProjects: string[];
  sortMethod: string;
  onProjectClick?: (project: ProjectDuration) => void;
  /** Bumped by the parent whenever the cache is reloaded. */
  dataVersion: number;
}

type TabId =
  | 'projects'
  | 'sections'
  | 'cost-analysis'
  | 'website-types'
  | 'pricing-efficiency'
  | 'monthly-timeline'
  | 'condensed-view';

const TABS: { id: TabId; label: string }[] = [
  { id: 'cost-analysis', label: 'Revenue Analysis' },
  { id: 'website-types', label: 'Website Types' },
  { id: 'pricing-efficiency', label: 'Pricing Efficiency' },
  { id: 'monthly-timeline', label: 'Monthly Timeline' },
  { id: 'condensed-view', label: 'Condensed View' },
];

const PIE_COLORS = ['#818CF8', '#F59E0B', '#10B981', '#EF4444', '#8B5CF6', '#06B6D4', '#EC4899'];

interface SectionRow {
  gid: string;
  name: string;
  weeks: number;
  days: number;
  completed: string;
  assignedDate?: string;
  highlighted: boolean;
}

const time = (value?: string) => (value ? new Date(value).getTime() : NaN);

function sortSectionRows(rows: SectionRow[], sortMethod: string): SectionRow[] {
  const sorted = [...rows];
  const byCompleted = (dir: 1 | -1) => (a: SectionRow, b: SectionRow) => {
    const ta = time(a.completed);
    const tb = time(b.completed);
    if (isNaN(ta) || isNaN(tb)) return isNaN(ta) ? (isNaN(tb) ? 0 : 1) : -1;
    return dir * (ta - tb);
  };
  switch (sortMethod) {
    case 'created-asc': // sections have no creation date; fall back to A-Z
    case 'alpha-asc':
      return sorted.sort((a, b) => a.name.localeCompare(b.name));
    case 'created-desc':
    case 'alpha-desc':
      return sorted.sort((a, b) => b.name.localeCompare(a.name));
    case 'completed-asc':
      return sorted.sort(byCompleted(1));
    case 'completed-desc':
      return sorted.sort(byCompleted(-1));
    case 'duration-desc':
      return sorted.sort((a, b) => b.days - a.days);
    case 'duration-asc':
    default:
      return sorted.sort((a, b) => a.days - b.days);
  }
}

const formatShortDate = (value?: string) =>
  value ? new Date(value).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : null;

const SectionTooltip: React.FC<{ active?: boolean; payload?: Array<{ payload: SectionRow }>; section: string }> = ({
  active,
  payload,
  section,
}) => {
  const data = active && payload && payload[0] ? payload[0].payload : null;
  if (!data) return null;
  const assigned = formatShortDate(data.assignedDate);
  const completed = formatShortDate(data.completed);
  return (
    <div className="bg-gray-800 p-3 border border-gray-700 rounded-lg shadow-lg">
      <p className="text-gray-200 font-bold mb-1">{data.name}</p>
      <p className="text-cyan-400 text-sm mb-2">{section}</p>
      {assigned ? (
        <p className="text-gray-300 mb-1">
          Started: <span className="text-green-400">{assigned}</span>
        </p>
      ) : (
        <p className="text-orange-400 text-sm mb-1">No start date found</p>
      )}
      {completed && (
        <p className="text-gray-300 mb-2">
          Completed: <span className="text-blue-400">{completed}</span>
        </p>
      )}
      <p className="text-gray-300 mt-2">
        <span className="text-indigo-400 font-semibold">{formatDurationInWeeks(data.days)}</span>
      </p>
      <p className="text-gray-400 text-xs mt-1">({data.days} days)</p>
    </div>
  );
};

interface ScatterRow {
  name: string;
  weeks: number;
  price: number;
  weeklyRevenue: number;
  type: string;
}

const ScatterTooltip: React.FC<{ active?: boolean; payload?: Array<{ payload: ScatterRow }> }> = ({ active, payload }) => {
  const data = active && payload && payload[0] ? payload[0].payload : null;
  if (!data) return null;
  return (
    <div className="bg-gray-800 p-3 border border-gray-700 rounded-lg shadow-lg">
      <p className="text-gray-200 font-bold mb-1">{data.name}</p>
      <p className="text-gray-300 text-sm">
        Duration: <span className="text-indigo-400">{data.weeks.toFixed(1)} weeks</span>
      </p>
      <p className="text-gray-300 text-sm">
        Price: <span className="text-green-400">{formatCurrency(data.price)}</span>
      </p>
      <p className="text-gray-300 text-sm">
        Weekly Revenue:{' '}
        <span className="text-yellow-400 font-semibold">
          {data.weeklyRevenue > 0 ? `${formatCurrency(data.weeklyRevenue)}/week` : 'N/A (under 2 weeks)'}
        </span>
      </p>
      <p className="text-gray-300 text-sm">
        Type: <span className="text-cyan-400">{data.type}</span>
      </p>
    </div>
  );
};

const StatCard: React.FC<{ label: string; value: string; sub?: string; note?: string }> = ({ label, value, sub, note }) => (
  <div className="bg-gray-800 p-4 rounded-md">
    <p className="text-sm text-gray-400">{label}</p>
    <p className="text-2xl font-bold">{value}</p>
    {sub && <p className="text-xs text-gray-500">{sub}</p>}
    {note && <p className="text-xs truncate text-gray-400 mt-1">{note}</p>}
  </div>
);

/**
 * Loads (memoized) cached task lists for the given projects while `enabled`.
 */
function useProjectTasks(gids: string[], enabled: boolean, version: number) {
  const key = gids.join(',');
  const wantedKey = `${version}:${key}`;
  const [state, setState] = useState<{ key: string; tasks: Record<string, Task[]> }>({ key: '', tasks: {} });
  const [error, setError] = useState('');

  useEffect(() => {
    if (!enabled) return undefined;
    let cancelled = false;
    setError('');
    loadTasksForProjects(key ? key.split(',') : [])
      .then((tasks) => {
        if (!cancelled) setState({ key: wantedKey, tasks });
      })
      .catch((err: unknown) => {
        if (!cancelled && !(err instanceof UnauthorizedError)) {
          setError(err instanceof Error ? err.message : 'Failed to load task data');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, key, wantedKey]);

  return {
    tasksByGid: state.tasks,
    loading: enabled && state.key !== wantedKey && !error,
    error,
  };
}

const ComparisonTabs: React.FC<ComparisonTabsProps> = ({
  projectDurations,
  highlightedProjects,
  sortMethod,
  onProjectClick,
  dataVersion,
}) => {
  const [activeTab, setActiveTab] = useState<TabId>('projects');
  const [selectedSection, setSelectedSection] = useState<Phase>(REQUIRED_SECTIONS[0]);

  // All non-Monthly tabs compare website projects only.
  const websiteProjects = useMemo(() => projectDurations.filter(isWebsiteProject), [projectDurations]);
  const completedWebsiteProjects = useMemo(
    () => websiteProjects.filter((p) => !p.inProgress && !isInternalProject(p.name) && p.type?.toLowerCase() !== 'internal'),
    [websiteProjects]
  );

  // Task data is only needed by the Section and Condensed views.
  const needsTasks = activeTab === 'sections' || activeTab === 'condensed-view';
  const taskGids = useMemo(() => websiteProjects.map((p) => p.gid).filter((g): g is string => Boolean(g)), [websiteProjects]);
  const { tasksByGid, loading: tasksLoading, error: tasksError } = useProjectTasks(taskGids, needsTasks, dataVersion);

  // ---------- Section comparison ----------
  const sectionRows = useMemo<SectionRow[]>(() => {
    if (activeTab !== 'sections' || tasksLoading) return [];
    const rows: SectionRow[] = [];
    for (const project of websiteProjects) {
      const tasks = project.gid ? tasksByGid[project.gid] : undefined;
      if (!tasks) continue;
      const result = computeSectionDuration(project, tasks, selectedSection);
      // Projects without data for this phase are left out (they used to
      // fall back to the whole project's duration, which skewed the stats).
      if (!result || result.durationDays <= 0) continue;
      rows.push({
        gid: result.gid,
        name: result.name,
        days: result.durationDays,
        weeks: Number(toWeeks(result.durationDays).toFixed(2)),
        completed: result.completed,
        assignedDate: result.assignedDate,
        highlighted:
          highlightedProjects.length > 0 &&
          highlightedProjects.some((h) => result.name.toLowerCase().includes(h.toLowerCase())),
      });
    }
    return sortSectionRows(rows, sortMethod);
  }, [activeTab, tasksLoading, websiteProjects, tasksByGid, selectedSection, sortMethod, highlightedProjects]);

  // ---------- Condensed view ----------
  const condensedViewData = useMemo<CondensedProject[]>(() => {
    if (activeTab !== 'condensed-view' || tasksLoading) return [];
    const rows: CondensedProject[] = [];
    for (const project of websiteProjects) {
      if (isInternalProject(project.name) || !project.gid) continue;
      const tasks = tasksByGid[project.gid];
      if (!tasks) continue;
      const row = computeCondensedProject(project, tasks);
      if (row) rows.push(row);
    }
    return rows.sort((a, b) => a.totalDuration - b.totalDuration);
  }, [activeTab, tasksLoading, websiteProjects, tasksByGid]);

  const tabButton = (id: TabId, label: string) => (
    <button
      key={id}
      className={`py-2 px-3 sm:px-4 font-medium text-sm sm:text-base ${
        activeTab === id ? 'text-blue-400 border-b-2 border-blue-400' : 'text-gray-400 hover:text-gray-300'
      }`}
      onClick={() => setActiveTab(id)}
    >
      {label}
    </button>
  );

  const loadingBlock = (label: string) => (
    <div className="flex items-center justify-center py-12">
      <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-indigo-500"></div>
      <span className="ml-3 text-gray-400">{label}</span>
    </div>
  );

  return (
    <div className="space-y-4">
      {/* Tabs */}
      <div className="flex flex-wrap border-b border-gray-700">
        {tabButton('projects', 'Project Overview')}

        <div className="relative group">
          <button
            className={`py-2 px-3 sm:px-4 font-medium flex items-center text-sm sm:text-base ${
              activeTab === 'sections' ? 'text-blue-400 border-b-2 border-blue-400' : 'text-gray-400 hover:text-gray-300'
            }`}
            onClick={() => setActiveTab('sections')}
            aria-haspopup="true"
          >
            Section Comparison
            <svg className="w-3 h-3 sm:w-4 sm:h-4 ml-1" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
            </svg>
          </button>

          {/* Hover/focus dropdown for section selection - pt-2 bridges the hover gap */}
          <div className="absolute left-0 hidden z-10 pt-2 w-44 sm:w-48 group-hover:block group-focus-within:block">
            <div className="bg-gray-800 rounded-md shadow-lg border border-gray-700">
              {REQUIRED_SECTIONS.map((section) => (
                <button
                  key={section}
                  className={`block w-full text-left px-3 sm:px-4 py-2 text-xs sm:text-sm ${
                    activeTab === 'sections' && selectedSection === section
                      ? 'bg-gray-700 text-blue-400'
                      : 'text-gray-300 hover:bg-gray-700'
                  }`}
                  onClick={() => {
                    setSelectedSection(section);
                    setActiveTab('sections');
                  }}
                >
                  <div className="flex items-center">
                    <div
                      className="w-2 h-2 sm:w-3 sm:h-3 rounded-sm mr-2"
                      style={{ backgroundColor: getSectionCategoryColor(section) }}
                    />
                    <span className="truncate">{section}</span>
                  </div>
                </button>
              ))}
            </div>
          </div>
        </div>

        {TABS.map((t) => tabButton(t.id, t.label))}
      </div>

      {/* Tab content */}
      <div className="mt-4">
        {activeTab === 'projects' && (
          <div className="mt-8">
            <ProjectDurationChart
              durations={websiteProjects}
              highlightedProjects={highlightedProjects}
              onProjectClick={onProjectClick}
            />
          </div>
        )}

        {tasksError && needsTasks && <p className="text-red-400 text-center my-4">{tasksError}</p>}

        {activeTab === 'sections' && (
          <div className="mt-4">
            <div className="mb-4 flex flex-wrap items-center gap-2">
              <label htmlFor="section-select" className="text-lg font-semibold">
                Comparing section:
              </label>
              {/* A real select so the phase can be changed on touch devices/keyboard too */}
              <div className="flex items-center">
                <div
                  className="w-4 h-4 rounded-sm mr-2"
                  style={{ backgroundColor: getSectionCategoryColor(selectedSection) }}
                />
                <select
                  id="section-select"
                  value={selectedSection}
                  onChange={(e) => setSelectedSection(e.target.value as Phase)}
                  className="h-9 bg-[#1e1e1e] text-gray-200 rounded-md px-2 border border-gray-700 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                >
                  {REQUIRED_SECTIONS.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {tasksLoading ? (
              loadingBlock('Loading section data...')
            ) : sectionRows.length > 0 ? (
              <ResponsiveContainer width="100%" height={300} className="sm:!h-[400px]">
                <BarChart data={sectionRows} margin={{ top: 20, right: 15, left: 10, bottom: 5 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#4A5568" />
                  <XAxis dataKey="name" stroke="#A0AEC0" hide={sectionRows.length > 8} fontSize={12} />
                  <YAxis
                    stroke="#A0AEC0"
                    fontSize={12}
                    label={{
                      value: 'Weeks',
                      angle: -90,
                      position: 'insideLeft',
                      fill: '#E2E8F0',
                      offset: 0,
                      style: { fontWeight: 600, fontSize: 12 },
                    }}
                  />
                  <Tooltip content={<SectionTooltip section={selectedSection} />} />
                  <Bar dataKey="weeks" name={`${selectedSection} Duration`} maxBarSize={40}>
                    {sectionRows.map((entry) => (
                      <Cell
                        key={entry.gid}
                        fill={entry.highlighted ? '#F59E0B' : getSectionCategoryColor(selectedSection)}
                        opacity={highlightedProjects.length > 0 ? (entry.highlighted ? 1 : 0.3) : 1}
                      />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            ) : (
              <div className="text-center py-8">
                <p className="text-gray-400">No projects found with data for {selectedSection}.</p>
              </div>
            )}

            {/* Section statistics */}
            {!tasksLoading && sectionRows.length > 0 && (
              <div className="mt-6 pt-6 border-t border-gray-700">
                <h3 className="text-lg font-semibold mb-4">Statistics for {selectedSection}</h3>
                {(() => {
                  const days = sectionRows.map((d) => d.days);
                  const stats = calculateStatistics(days);
                  const shortest = sectionRows.reduce((a, b) => (b.days < a.days ? b : a));
                  const longest = sectionRows.reduce((a, b) => (b.days > a.days ? b : a));
                  const weeks = (d: number) => `${formatNumber(toWeeks(d))} weeks`;
                  const daysLabel = (d: number) => `(${formatNumber(d)} days)`;
                  return (
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                      <StatCard label="Mean Duration" value={weeks(stats.mean)} sub={daysLabel(stats.mean)} />
                      <StatCard label="Median Duration" value={weeks(stats.median)} sub={daysLabel(stats.median)} />
                      <StatCard label="Range Duration" value={weeks(stats.range)} sub={daysLabel(stats.range)} />
                      <StatCard
                        label="Skewness"
                        value={formatNumber(stats.skewness, 2)}
                        sub={stats.skewness > 0 ? 'Right-skewed' : stats.skewness < 0 ? 'Left-skewed' : 'Symmetric'}
                      />
                      <StatCard
                        label="Standard Deviation"
                        value={weeks(stats.standardDeviation)}
                        sub={daysLabel(stats.standardDeviation)}
                      />
                      <StatCard label="Shortest Duration" value={weeks(stats.min)} sub={daysLabel(stats.min)} note={shortest.name} />
                      <StatCard label="Longest Duration" value={weeks(stats.max)} sub={daysLabel(stats.max)} note={longest.name} />
                      <StatCard label="Sample Size" value={`${stats.count} projects`} sub={`with ${selectedSection} data`} />
                    </div>
                  );
                })()}
              </div>
            )}
          </div>
        )}

        {/* Revenue Analysis Tab */}
        {activeTab === 'cost-analysis' && (
          <div className="mt-4">
            <h3 className="text-xl font-semibold mb-1">Duration vs Price Analysis</h3>
            <p className="text-sm text-gray-400 mb-4">Completed website projects with a sale price.</p>
            {(() => {
              const scatterData: ScatterRow[] = completedWebsiteProjects
                .filter((p) => typeof p.salePrice === 'number' && p.salePrice > 0)
                .map((p) => ({
                  name: p.name,
                  weeks: Number(toWeeks(p.duration).toFixed(2)),
                  price: p.salePrice as number,
                  weeklyRevenue: p.weeklyRevenue || 0,
                  type: p.type || 'Unknown',
                }));

              if (scatterData.length === 0) {
                return (
                  <div className="text-center py-8">
                    <p className="text-gray-400">No projects with valid pricing data found.</p>
                  </div>
                );
              }

              const weeklyRevenues = scatterData.filter((d) => d.weeklyRevenue > 0).map((d) => d.weeklyRevenue);
              const revenueStats = calculateStatistics(weeklyRevenues);
              const priceStats = calculateStatistics(scatterData.map((d) => d.price));

              return (
                <>
                  <ResponsiveContainer width="100%" height={400}>
                    <ScatterChart margin={{ top: 20, right: 20, bottom: 60, left: 70 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#4A5568" />
                      <XAxis
                        type="number"
                        dataKey="weeks"
                        name="Duration"
                        unit=" wk"
                        stroke="#A0AEC0"
                        label={{ value: 'Duration (weeks)', position: 'insideBottom', offset: -10, fill: '#E2E8F0' }}
                      />
                      <YAxis
                        type="number"
                        dataKey="price"
                        name="Price"
                        stroke="#A0AEC0"
                        tickFormatter={(v: number) => `$${v.toLocaleString('en-US')}`}
                        label={{ value: 'Price ($)', angle: -90, position: 'left', offset: 10, fill: '#E2E8F0', style: { textAnchor: 'middle' } }}
                      />
                      <ZAxis type="number" dataKey="weeklyRevenue" range={[50, 400]} name="Weekly Revenue" />
                      <Tooltip content={<ScatterTooltip />} />
                      <Scatter name="Projects" data={scatterData} fill="#818CF8" />
                    </ScatterChart>
                  </ResponsiveContainer>

                  <div className="mt-6 pt-6 border-t border-gray-700">
                    <h4 className="text-lg font-semibold mb-4">Revenue Statistics</h4>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                      {weeklyRevenues.length > 0 && (
                        <>
                          <div className="bg-gray-800 p-4 rounded-md">
                            <p className="text-sm text-gray-400">Avg Weekly Revenue</p>
                            <p className="text-2xl font-bold text-yellow-400">{formatCurrency(revenueStats.mean)}/week</p>
                          </div>
                          <div className="bg-gray-800 p-4 rounded-md">
                            <p className="text-sm text-gray-400">Median Weekly Revenue</p>
                            <p className="text-2xl font-bold text-yellow-400">{formatCurrency(revenueStats.median)}/week</p>
                          </div>
                        </>
                      )}
                      <div className="bg-gray-800 p-4 rounded-md">
                        <p className="text-sm text-gray-400">Avg Project Price</p>
                        <p className="text-2xl font-bold text-green-400">{formatCurrency(priceStats.mean)}</p>
                      </div>
                      <div className="bg-gray-800 p-4 rounded-md">
                        <p className="text-sm text-gray-400">Median Project Price</p>
                        <p className="text-2xl font-bold text-green-400">{formatCurrency(priceStats.median)}</p>
                      </div>
                    </div>
                  </div>
                </>
              );
            })()}
          </div>
        )}

        {/* Website Types Tab */}
        {activeTab === 'website-types' && (
          <div className="mt-4">
            <h3 className="text-xl font-semibold mb-4">Website Type Distribution</h3>
            {(() => {
              const typeCounts: Record<string, number> = {};
              for (const p of websiteProjects) {
                if (isInternalProject(p.name)) continue;
                const type = p.type || 'Unknown';
                if (type === 'N/A' || type === 'Unknown' || type.toLowerCase() === 'internal') continue;
                typeCounts[type] = (typeCounts[type] || 0) + 1;
              }
              const pieData = Object.entries(typeCounts)
                .map(([name, value]) => ({ name, value }))
                .sort((a, b) => b.value - a.value);
              // Percentages of the projects shown in the chart (so they add up to 100%).
              const total = pieData.reduce((sum, d) => sum + d.value, 0);

              if (pieData.length === 0) {
                return (
                  <div className="text-center py-8">
                    <p className="text-gray-400">No website type data available.</p>
                  </div>
                );
              }

              return (
                <>
                  <ResponsiveContainer width="100%" height={400}>
                    <PieChart>
                      <Pie
                        data={pieData}
                        cx="50%"
                        cy="50%"
                        labelLine={false}
                        label={({ name, percent }) => `${name}: ${(percent * 100).toFixed(0)}%`}
                        outerRadius={120}
                        fill="#8884d8"
                        dataKey="value"
                      >
                        {pieData.map((entry, index) => (
                          <Cell key={entry.name} fill={PIE_COLORS[index % PIE_COLORS.length]} />
                        ))}
                      </Pie>
                      <Tooltip />
                      <Legend />
                    </PieChart>
                  </ResponsiveContainer>

                  <div className="mt-6 pt-6 border-t border-gray-700">
                    <h4 className="text-lg font-semibold mb-4">Type Breakdown</h4>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                      {pieData.map((item, index) => (
                        <div key={item.name} className="bg-gray-800 p-4 rounded-md">
                          <div className="flex items-center mb-2">
                            <div className="w-4 h-4 rounded mr-2" style={{ backgroundColor: PIE_COLORS[index % PIE_COLORS.length] }} />
                            <p className="text-sm font-semibold text-gray-300">{item.name}</p>
                          </div>
                          <p className="text-3xl font-bold">{item.value}</p>
                          <p className="text-xs text-gray-400">{((item.value / total) * 100).toFixed(1)}% of typed projects</p>
                        </div>
                      ))}
                    </div>
                  </div>
                </>
              );
            })()}
          </div>
        )}

        {/* Pricing Efficiency Tab */}
        {activeTab === 'pricing-efficiency' && (
          <div className="mt-4">
            <h3 className="text-xl font-semibold mb-1">Pricing Efficiency by Website Type</h3>
            <p className="text-sm text-gray-400 mb-4">
              Completed website projects only - weekly revenue of an unfinished project isn&apos;t known yet.
            </p>
            {(() => {
              const groups: Record<string, ProjectDuration[]> = {};
              for (const p of completedWebsiteProjects) {
                if (!p.type || p.type === 'N/A' || p.type === 'Unknown' || !p.weeklyRevenue || p.weeklyRevenue <= 0) continue;
                (groups[p.type] ??= []).push(p);
              }
              const efficiencyData = Object.entries(groups)
                .map(([type, projects]) => ({
                  type,
                  avgWeeklyRevenue: projects.reduce((sum, p) => sum + (p.weeklyRevenue || 0), 0) / projects.length,
                  projectCount: projects.length,
                  projects,
                }))
                .sort((a, b) => b.avgWeeklyRevenue - a.avgWeeklyRevenue);

              if (efficiencyData.length === 0) {
                return (
                  <div className="text-center py-8">
                    <p className="text-gray-400">No pricing data available for analysis.</p>
                  </div>
                );
              }
              const highest = efficiencyData[0];
              const lowest = efficiencyData[efficiencyData.length - 1];

              return (
                <>
                  <ResponsiveContainer width="100%" height={400}>
                    <BarChart data={efficiencyData} margin={{ top: 20, right: 30, left: 100, bottom: 80 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#4A5568" />
                      <XAxis dataKey="type" stroke="#A0AEC0" angle={-45} textAnchor="end" height={100} />
                      <YAxis
                        stroke="#A0AEC0"
                        domain={[0, (dataMax: number) => Math.ceil(dataMax * 1.1)]}
                        tickFormatter={(value: number) => `$${Math.round(value).toLocaleString('en-US')}`}
                        label={{
                          value: 'Avg Weekly Revenue ($)',
                          angle: -90,
                          position: 'left',
                          offset: 0,
                          fill: '#E2E8F0',
                          style: { textAnchor: 'middle' },
                        }}
                      />
                      <Tooltip
                        content={({ active, payload }) => {
                          if (!active || !payload || !payload[0]) return null;
                          const data = payload[0].payload as (typeof efficiencyData)[number];
                          return (
                            <div className="bg-gray-800 p-3 border border-gray-700 rounded-lg shadow-lg">
                              <p className="text-gray-200 font-bold mb-1">{data.type}</p>
                              <p className="text-gray-300 text-sm">
                                Avg Weekly Revenue:{' '}
                                <span className="text-yellow-400 font-semibold">{formatCurrency(data.avgWeeklyRevenue)}/week</span>
                              </p>
                              <p className="text-gray-400 text-xs">{data.projectCount} projects</p>
                            </div>
                          );
                        }}
                      />
                      <Bar dataKey="avgWeeklyRevenue" fill="#F59E0B" />
                    </BarChart>
                  </ResponsiveContainer>

                  <div className="mt-6 pt-6 border-t border-gray-700">
                    <h4 className="text-lg font-semibold mb-4">Efficiency Analysis</h4>
                    <div className="space-y-4">
                      {efficiencyData.map((item) => {
                        const durationStats = calculateStatistics(item.projects.map((p) => p.duration));
                        const prices = item.projects
                          .map((p) => (typeof p.salePrice === 'number' ? p.salePrice : 0))
                          .filter((p) => p > 0);
                        const priceStats = prices.length > 0 ? calculateStatistics(prices) : null;
                        return (
                          <div key={item.type} className="bg-gray-800 p-4 rounded-md">
                            <h5 className="text-lg font-semibold mb-3 text-cyan-400">{item.type}</h5>
                            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-sm">
                              <div>
                                <p className="text-gray-400">Avg Weekly Revenue</p>
                                <p className="text-xl font-bold text-yellow-400">{formatCurrency(item.avgWeeklyRevenue)}</p>
                              </div>
                              <div>
                                <p className="text-gray-400">Avg Duration</p>
                                <p className="text-xl font-bold">{formatNumber(toWeeks(durationStats.mean))}w</p>
                              </div>
                              <div>
                                <p className="text-gray-400">Avg Price</p>
                                <p className="text-xl font-bold text-green-400">{priceStats ? formatCurrency(priceStats.mean) : 'N/A'}</p>
                              </div>
                              <div>
                                <p className="text-gray-400">Projects</p>
                                <p className="text-xl font-bold">{item.projectCount}</p>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {highest && lowest && (
                    <div className="mt-6 pt-6 border-t border-gray-700">
                      <h4 className="text-lg font-semibold mb-3">💡 Pricing Insights</h4>
                      <div className="bg-indigo-900 bg-opacity-30 p-4 rounded-md space-y-2">
                        <p className="text-gray-300">
                          <span className="font-semibold text-green-400">Highest weekly revenue:</span> {highest.type} at{' '}
                          {formatCurrency(highest.avgWeeklyRevenue)}/week
                        </p>
                        <p className="text-gray-300">
                          <span className="font-semibold text-blue-400">Lowest weekly revenue:</span> {lowest.type} at{' '}
                          {formatCurrency(lowest.avgWeeklyRevenue)}/week
                        </p>
                        {efficiencyData.length > 1 && (
                          <p className="text-gray-300">
                            <span className="font-semibold text-yellow-400">Revenue spread:</span>{' '}
                            {formatCurrency(highest.avgWeeklyRevenue - lowest.avgWeeklyRevenue)}/week difference
                          </p>
                        )}
                      </div>
                    </div>
                  )}
                </>
              );
            })()}
          </div>
        )}

        {/* Monthly Timeline Tab */}
        {activeTab === 'monthly-timeline' && (
          <div className="mt-4">
            <MonthlyTimelineView projectDurations={projectDurations} highlightedProjects={highlightedProjects} />
          </div>
        )}

        {/* Condensed View Tab - Gantt-style overlapping section bars */}
        {activeTab === 'condensed-view' && (
          <div className="mt-4">
            <div className="mb-4">
              <h3 className="text-lg font-semibold mb-2">Project Timeline Overview</h3>
              <p className="text-sm text-gray-400 mb-4">
                Each row shows all phases for a project. Overlapping sections indicate simultaneous work.
              </p>
              <div className="flex flex-wrap gap-4 mb-6">
                {REQUIRED_SECTIONS.map((section) => (
                  <div key={section} className="flex items-center">
                    <div className="w-4 h-4 rounded-sm mr-2" style={{ backgroundColor: getSectionCategoryColor(section) }} />
                    <span className="text-sm text-gray-300">{section}</span>
                  </div>
                ))}
              </div>
            </div>

            {tasksLoading ? (
              loadingBlock('Loading project timelines...')
            ) : condensedViewData.length > 0 ? (
              <div className="space-y-3 overflow-visible">
                {condensedViewData.map((project) => {
                  const timelineStart = project.overallStart.getTime();
                  const timelineRange = project.overallEnd.getTime() - timelineStart;
                  if (timelineRange <= 0) return null;
                  const sectionHeight = 100 / Math.max(1, project.sections.length);

                  return (
                    <div key={project.projectGid} className="bg-gray-800 rounded-lg p-3 transition-colors overflow-visible relative">
                      <div className="flex items-center justify-between mb-2">
                        <span className="font-medium text-gray-200 truncate flex-1 mr-4">{project.projectName}</span>
                        <span className="text-sm text-gray-400 whitespace-nowrap">{formatDurationInWeeks(project.totalDuration)}</span>
                      </div>

                      <div className="relative h-8 bg-gray-700 rounded">
                        {project.sections.map((section, sectionIndex) => {
                          const leftPercent = ((section.startDate.getTime() - timelineStart) / timelineRange) * 100;
                          const widthPercent = ((section.endDate.getTime() - section.startDate.getTime()) / timelineRange) * 100;
                          return (
                            <div
                              key={section.section}
                              className="absolute rounded-sm cursor-pointer transition-opacity hover:opacity-80 group/section"
                              style={{
                                left: `${Math.max(0, leftPercent)}%`,
                                width: `${Math.min(100 - leftPercent, Math.max(1, widthPercent))}%`,
                                top: `${sectionIndex * sectionHeight}%`,
                                height: `${sectionHeight}%`,
                                backgroundColor: getSectionCategoryColor(section.section),
                                minWidth: '4px',
                              }}
                              title={`${section.section}: ${section.startDate.toLocaleDateString()} - ${section.endDate.toLocaleDateString()} (${Math.round(section.duration)} days)`}
                            >
                              <div
                                className="pointer-events-none absolute hidden group-hover/section:block z-50 border border-gray-600 rounded-lg p-3 shadow-xl whitespace-nowrap"
                                style={{
                                  bottom: '100%',
                                  left: '50%',
                                  transform: 'translateX(-50%)',
                                  marginBottom: '8px',
                                  backgroundColor: 'rgb(17, 24, 39)',
                                }}
                              >
                                <p className="font-semibold text-sm" style={{ color: getSectionCategoryColor(section.section) }}>
                                  {section.section}
                                </p>
                                <p className="text-xs text-gray-300 mt-1">Start: {formatShortDate(section.startDate.toISOString())}</p>
                                <p className="text-xs text-gray-300">End: {formatShortDate(section.endDate.toISOString())}</p>
                                <p className="text-xs text-gray-400 mt-1">Duration: {formatDurationInWeeks(section.duration)}</p>
                                <div
                                  className="absolute w-0 h-0 left-1/2 -translate-x-1/2"
                                  style={{
                                    bottom: '-6px',
                                    borderLeft: '6px solid transparent',
                                    borderRight: '6px solid transparent',
                                    borderTop: '6px solid #4b5563',
                                  }}
                                />
                              </div>
                            </div>
                          );
                        })}
                      </div>

                      <div className="flex justify-between mt-1 text-xs text-gray-500">
                        <span>{project.overallStart.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</span>
                        <span>{project.overallEnd.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="text-center py-8">
                <p className="text-gray-400">No project timeline data available.</p>
              </div>
            )}

            {!tasksLoading && condensedViewData.length > 0 && (
              <div className="mt-6 pt-6 border-t border-gray-700">
                <h4 className="text-lg font-semibold mb-4">Timeline Statistics</h4>
                {(() => {
                  const overlapping = condensedViewData.filter(hasOverlappingSections).length;
                  const avg = condensedViewData.reduce((sum, p) => sum + p.totalDuration, 0) / condensedViewData.length;
                  return (
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                      <StatCard label="Projects" value={String(condensedViewData.length)} />
                      <StatCard label="Avg Duration" value={formatDurationInWeeks(avg)} />
                      <StatCard label="With Overlaps" value={String(overlapping)} />
                      <StatCard label="Sequential Only" value={String(condensedViewData.length - overlapping)} />
                    </div>
                  );
                })()}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

export { ComparisonTabs };
