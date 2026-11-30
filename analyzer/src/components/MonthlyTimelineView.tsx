import React, { useState, useMemo } from 'react';
import type { ProjectDuration } from '../types';
import { isInternalProject } from '../utils/projectFilter';

interface MonthlyTimelineViewProps {
  projectDurations: ProjectDuration[];
  highlightedProjects: string[];
}

/** 'both' = started and completed within the selected period. */
type PeriodStatus = 'started' | 'completed' | 'both';

interface MonthlyProject {
  key: string;
  name: string;
  status: PeriodStatus;
  date: Date;
  completedDate?: Date;
  type?: string;
  price: number | null;
}

/** Numeric sale price, or null for "N/A"/missing/unparseable values. */
function priceValue(salePrice: number | string | undefined): number | null {
  if (typeof salePrice === 'number') return Number.isFinite(salePrice) ? salePrice : null;
  if (typeof salePrice === 'string') {
    const n = parseFloat(salePrice.replace(/[$,]/g, ''));
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

// Helper to get quarter from month (0-3)
const getQuarter = (month: number): number => Math.floor(month / 3);

// Helper to get quarter name
const getQuarterName = (quarter: number): string => {
  const quarters = ['Q1', 'Q2', 'Q3', 'Q4'];
  return quarters[quarter] || 'Q1';
};

// Helper to get months in a quarter
const getQuarterMonths = (quarter: number): number[] => {
  return [quarter * 3, quarter * 3 + 1, quarter * 3 + 2];
};

const STATUS_STYLES: Record<PeriodStatus, { dot: string; badge: string; label: string }> = {
  started: { dot: 'bg-blue-500', badge: 'bg-blue-500 bg-opacity-20 text-blue-300 border border-blue-500', label: 'Started' },
  completed: { dot: 'bg-green-500', badge: 'bg-green-500 bg-opacity-20 text-green-300 border border-green-500', label: 'Completed' },
  both: { dot: 'bg-teal-400', badge: 'bg-teal-500 bg-opacity-20 text-teal-200 border border-teal-400', label: 'Started & Completed' },
};

type ViewMode = 'monthly' | 'quarterly';

const MonthlyTimelineView: React.FC<MonthlyTimelineViewProps> = ({
  projectDurations,
  highlightedProjects
}) => {
  // Get current month/year as default
  const now = new Date();
  const [selectedMonth, setSelectedMonth] = useState<number>(now.getMonth());
  const [selectedYear, setSelectedYear] = useState<number>(now.getFullYear());
  const [viewMode, setViewMode] = useState<ViewMode>('monthly');

  // Generate list of available months based on project data
  const availableMonths = useMemo(() => {
    const monthSet = new Set<string>();
    
    projectDurations.forEach(project => {
      if (isInternalProject(project.name)) return;
      
      // Add month from created date
      if (project.created) {
        const createdDate = new Date(project.created);
        monthSet.add(`${createdDate.getFullYear()}-${createdDate.getMonth()}`);
      }
      
      // Add month from completed date
      if (project.completed) {
        const completedDate = new Date(project.completed);
        monthSet.add(`${completedDate.getFullYear()}-${completedDate.getMonth()}`);
      }
    });
    
    // Convert to array and sort
    const months = Array.from(monthSet)
      .map(key => {
        const [year, month] = key.split('-').map(Number);
        return { year: year ?? 0, month: month ?? 0 };
      })
      .filter(m => m.year && m.month !== undefined)
      .sort((a, b) => {
        if (a.year !== b.year) return b.year - a.year; // Newest year first
        return b.month - a.month; // Newest month first
      });
    
    return months;
  }, [projectDurations]);
  
  // Generate list of available quarters
  const availableQuarters = useMemo(() => {
    const quarterSet = new Set<string>();
    
    projectDurations.forEach(project => {
      if (isInternalProject(project.name)) return;
      
      // Add quarter from created date
      if (project.created) {
        const createdDate = new Date(project.created);
        const quarter = getQuarter(createdDate.getMonth());
        quarterSet.add(`${createdDate.getFullYear()}-${quarter}`);
      }
      
      // Add quarter from completed date
      if (project.completed) {
        const completedDate = new Date(project.completed);
        const quarter = getQuarter(completedDate.getMonth());
        quarterSet.add(`${completedDate.getFullYear()}-${quarter}`);
      }
    });
    
    // Convert to array and sort
    const quarters = Array.from(quarterSet)
      .map(key => {
        const [year, quarter] = key.split('-').map(Number);
        return { year: year ?? 0, quarter: quarter ?? 0 };
      })
      .filter(q => q.year && q.quarter !== undefined)
      .sort((a, b) => {
        if (a.year !== b.year) return b.year - a.year; // Newest year first
        return b.quarter - a.quarter; // Newest quarter first
      });
    
    return quarters;
  }, [projectDurations]);

  // Get projects for selected period (month or quarter)
  const periodProjects = useMemo(() => {
    const projects: MonthlyProject[] = [];
    const quarterMonths = getQuarterMonths(getQuarter(selectedMonth));
    const inPeriod = (date: Date | null): boolean =>
      date !== null &&
      date.getFullYear() === selectedYear &&
      (viewMode === 'monthly' ? date.getMonth() === selectedMonth : quarterMonths.includes(date.getMonth()));

    projectDurations.forEach(project => {
      if (isInternalProject(project.name)) return;

      const createdDate = project.created ? new Date(project.created) : null;
      const completedDate = project.completed ? new Date(project.completed) : null;
      const started = inPeriod(createdDate);
      const completed = inPeriod(completedDate);
      if (!started && !completed) return;

      // A project that starts and finishes in the same period is ONE row but
      // counts toward both totals (previously its completion was dropped).
      const status: PeriodStatus = started && completed ? 'both' : started ? 'started' : 'completed';
      const date = started ? createdDate : completedDate;
      if (!date) return;
      projects.push({
        key: `${project.gid || project.name}-${status}`,
        name: project.name,
        status,
        date,
        completedDate: completed && completedDate ? completedDate : undefined,
        type: project.type,
        price: priceValue(project.salePrice),
      });
    });

    // Sort by date within the period
    return projects.sort((a, b) => a.date.getTime() - b.date.getTime());
  }, [projectDurations, selectedMonth, selectedYear, viewMode]);

  // Count projects + revenue by status ('both' counts toward both)
  const { statusCounts, revenueTotals } = useMemo(() => {
    const isStarted = (p: MonthlyProject) => p.status !== 'completed';
    const isCompleted = (p: MonthlyProject) => p.status !== 'started';
    const sum = (list: MonthlyProject[]) => list.reduce((total, p) => total + (p.price ?? 0), 0);
    const started = periodProjects.filter(isStarted);
    const completed = periodProjects.filter(isCompleted);
    return {
      statusCounts: { started: started.length, completed: completed.length },
      revenueTotals: { started: sum(started), completed: sum(completed) },
    };
  }, [periodProjects]);

  // Month names for display
  const monthNames = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'
  ];

  // Handle period change (month or quarter)
  const handlePeriodChange = (direction: 'prev' | 'next') => {
    if (viewMode === 'monthly') {
      let newMonth = selectedMonth;
      let newYear = selectedYear;
      
      if (direction === 'prev') {
        newMonth--;
        if (newMonth < 0) {
          newMonth = 11;
          newYear--;
        }
      } else {
        newMonth++;
        if (newMonth > 11) {
          newMonth = 0;
          newYear++;
        }
      }
      
      setSelectedMonth(newMonth);
      setSelectedYear(newYear);
    } else {
      // Quarterly view
      const currentQuarter = getQuarter(selectedMonth);
      let newQuarter = currentQuarter;
      let newYear = selectedYear;
      
      if (direction === 'prev') {
        newQuarter--;
        if (newQuarter < 0) {
          newQuarter = 3;
          newYear--;
        }
      } else {
        newQuarter++;
        if (newQuarter > 3) {
          newQuarter = 0;
          newYear++;
        }
      }
      
      // Set to first month of the quarter
      setSelectedMonth(newQuarter * 3);
      setSelectedYear(newYear);
    }
  };
  
  // Get current period display name
  const getPeriodName = (): string => {
    if (viewMode === 'monthly') {
      return `${monthNames[selectedMonth]} ${selectedYear}`;
    } else {
      const quarter = getQuarter(selectedMonth);
      return `${getQuarterName(quarter)} ${selectedYear}`;
    }
  };

  return (
    <div className="space-y-6">
      {/* View mode toggle */}
      <div className="flex items-center justify-center gap-2 bg-gray-800 rounded-lg p-2 w-fit mx-auto">
        <button
          onClick={() => setViewMode('monthly')}
          className={`px-4 py-2 rounded-md text-sm font-medium transition-colors ${
            viewMode === 'monthly'
              ? 'bg-blue-600 text-white'
              : 'bg-transparent text-gray-400 hover:text-gray-300'
          }`}
        >
          Monthly View
        </button>
        <button
          onClick={() => setViewMode('quarterly')}
          className={`px-4 py-2 rounded-md text-sm font-medium transition-colors ${
            viewMode === 'quarterly'
              ? 'bg-blue-600 text-white'
              : 'bg-transparent text-gray-400 hover:text-gray-300'
          }`}
        >
          Quarterly View
        </button>
      </div>

      {/* Period selector */}
      <div className="flex items-center justify-between bg-gray-800 rounded-lg p-4">
        <button
          onClick={() => handlePeriodChange('prev')}
          className="px-4 py-2 bg-gray-700 hover:bg-gray-600 rounded-md transition-colors"
          aria-label={`Previous ${viewMode === 'monthly' ? 'month' : 'quarter'}`}
        >
          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
          </svg>
        </button>
        
        <div className="text-center">
          <h3 className="text-2xl font-bold">
            {getPeriodName()}
          </h3>
          <p className="text-sm text-gray-400 mt-1">
            {statusCounts.started} started · {statusCounts.completed} completed
          </p>
          <div className="flex items-center justify-center gap-4 mt-2 text-sm">
            <span className="text-blue-400">
              Started: ${revenueTotals.started.toLocaleString()}
            </span>
            <span className="text-gray-500">·</span>
            <span className="text-green-400">
              Completed: ${revenueTotals.completed.toLocaleString()}
            </span>
          </div>
        </div>
        
        <button
          onClick={() => handlePeriodChange('next')}
          className="px-4 py-2 bg-gray-700 hover:bg-gray-600 rounded-md transition-colors"
          aria-label={`Next ${viewMode === 'monthly' ? 'month' : 'quarter'}`}
        >
          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
          </svg>
        </button>
      </div>

      {/* Quick period selector */}
      <div className="bg-gray-800 rounded-lg p-4">
        <p className="text-sm text-gray-400 mb-2">Quick jump to:</p>
        <div className="flex flex-wrap gap-2">
          {viewMode === 'monthly' ? (
            availableMonths.slice(0, 12).map((month, idx) => (
              <button
                key={idx}
                onClick={() => {
                  setSelectedMonth(month.month);
                  setSelectedYear(month.year);
                }}
                className={`px-3 py-1 rounded-md text-sm transition-colors ${
                  month.month === selectedMonth && month.year === selectedYear
                    ? 'bg-blue-600 text-white'
                    : 'bg-gray-700 hover:bg-gray-600'
                }`}
              >
                {monthNames[month.month]?.slice(0, 3)} {month.year}
              </button>
            ))
          ) : (
            availableQuarters.slice(0, 12).map((quarter, idx) => (
              <button
                key={idx}
                onClick={() => {
                  setSelectedMonth(quarter.quarter * 3);
                  setSelectedYear(quarter.year);
                }}
                className={`px-3 py-1 rounded-md text-sm transition-colors ${
                  getQuarter(selectedMonth) === quarter.quarter && quarter.year === selectedYear
                    ? 'bg-blue-600 text-white'
                    : 'bg-gray-700 hover:bg-gray-600'
                }`}
              >
                {getQuarterName(quarter.quarter)} {quarter.year}
              </button>
            ))
          )}
        </div>
      </div>

      {/* Legend */}
      <div className="flex items-center gap-6 bg-gray-800 rounded-lg p-4">
        <div className="flex items-center gap-2">
          <div className="w-4 h-4 bg-blue-500 rounded"></div>
          <span className="text-sm">Projects Started</span>
        </div>
        <div className="flex items-center gap-2">
          <div className="w-4 h-4 bg-green-500 rounded"></div>
          <span className="text-sm">Projects Completed</span>
        </div>
        <div className="flex items-center gap-2">
          <div className="w-4 h-4 bg-teal-400 rounded"></div>
          <span className="text-sm">Started &amp; Completed</span>
        </div>
      </div>

      {/* Project list */}
      {periodProjects.length === 0 ? (
        <div className="text-center py-12 bg-gray-800 rounded-lg">
          <p className="text-gray-400">
            No projects started or completed in {getPeriodName()}
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {periodProjects.map((project) => {
            const style = STATUS_STYLES[project.status];
            const isHighlighted = highlightedProjects.some(h => 
              project.name.toLowerCase().includes(h.toLowerCase())
            );
            
            return (
              <div
                key={project.key}
                className={`flex items-center gap-4 p-4 rounded-lg transition-all ${
                  isHighlighted 
                    ? 'bg-indigo-900 bg-opacity-40 border border-indigo-500 shadow-lg' 
                    : 'bg-gray-800 hover:bg-gray-700'
                }`}
              >
                {/* Status indicator */}
                <div className="flex-shrink-0">
                  <div className={`w-3 h-3 rounded-full ${style.dot}`} />
                </div>

                {/* Project info */}
                <div className="flex-1 min-w-0">
                  <h4 className={`font-semibold truncate ${
                    isHighlighted ? 'text-indigo-300' : 'text-gray-200'
                  }`}>
                    {project.name}
                  </h4>
                  <div className="flex items-center gap-3 mt-1">
                    {project.type && (
                      <p className="text-xs text-gray-400">
                        Type: {project.type}
                      </p>
                    )}
                    {project.price !== null && (
                      <>
                        {project.type && <span className="text-xs text-gray-600">•</span>}
                        <p className="text-xs text-emerald-400 font-semibold">
                          ${project.price.toLocaleString()}
                        </p>
                      </>
                    )}
                  </div>
                </div>

                {/* Status badge */}
                <div className="flex-shrink-0">
                  <span className={`px-3 py-1 rounded-full text-xs font-semibold ${style.badge}`}>
                    {style.label}
                  </span>
                </div>

                {/* Date */}
                <div className="flex-shrink-0 text-right">
                  <p className="text-sm text-gray-400">
                    {project.date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}
                    {project.status === 'both' && project.completedDate && (
                      <> – {project.completedDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</>
                    )}
                  </p>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Summary statistics */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mt-6">
        <div className="bg-blue-900 bg-opacity-30 p-6 rounded-lg border border-blue-500">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm text-blue-300 mb-1">Projects Started</p>
              <p className="text-3xl font-bold">{statusCounts.started}</p>
              <p className="text-sm text-blue-400 mt-2">
                Revenue: ${revenueTotals.started.toLocaleString()}
              </p>
            </div>
            <div className="w-12 h-12 bg-blue-500 bg-opacity-20 rounded-full flex items-center justify-center">
              <svg className="w-6 h-6 text-blue-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
              </svg>
            </div>
          </div>
        </div>

        <div className="bg-green-900 bg-opacity-30 p-6 rounded-lg border border-green-500">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm text-green-300 mb-1">Projects Completed</p>
              <p className="text-3xl font-bold">{statusCounts.completed}</p>
              <p className="text-sm text-green-400 mt-2">
                Revenue: ${revenueTotals.completed.toLocaleString()}
              </p>
            </div>
            <div className="w-12 h-12 bg-green-500 bg-opacity-20 rounded-full flex items-center justify-center">
              <svg className="w-6 h-6 text-green-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
              </svg>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default MonthlyTimelineView;
