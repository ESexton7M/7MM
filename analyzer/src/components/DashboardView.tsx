import type { FC } from 'react';
import { useRef, useEffect } from 'react';
import { gsap } from 'gsap';
import TaskTable from './TaskTable';
import TaskActivityChart from './TaskActivityChart';
import type { DashboardViewProps } from '../types';

/**
 * Main dashboard view component to display project data
 */
const DashboardView: FC<DashboardViewProps> = ({ projectData }) => {
  const dashboardRef = useRef<HTMLDivElement>(null);
  
  // Apply animation effects when projectData changes
  useEffect(() => {
    if (dashboardRef.current && projectData) {
      // Animate all children (including table rows) to fade and slide in upwards
      const children = dashboardRef.current.children;
      gsap.fromTo(
        children,
        { opacity: 0, y: 40 }, // start lower
        { opacity: 1, y: 0, duration: 0.7, stagger: 0.12, ease: 'power3.out' }
      );
      
      // Animate the first rows only: a fixed per-row stagger over a
      // 600-task project kept the bottom of the table invisible for ~55s.
      const rows = Array.from(dashboardRef.current.querySelectorAll('table tbody tr')).slice(0, 20);
      if (rows.length) {
        gsap.fromTo(
          rows,
          { opacity: 0, y: 40 }, // start lower
          { opacity: 1, y: 0, duration: 0.6, stagger: { amount: 0.6 }, ease: 'power3.out', delay: 0.25 }
        );
      }
    }
  }, [projectData]);

  if (!projectData) return null;
  
  const { stats, taskTableData, tasksCompletedByDay, tasksCreatedByDay } = projectData;

  return (
    <div ref={dashboardRef} className="space-y-6 md:space-y-8 mt-6 md:mt-8 fade-in">
      {/* Stats Cards */}
      <div className="grid grid-cols-2 md:grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4 md:gap-6">
        <div className="stat-card">
          <h3 className="stat-title text-xs sm:text-sm">Total Tasks</h3>
          <p className="stat-value text-lg sm:text-xl md:text-2xl">{stats.totalTasks}</p>
        </div>
        <div className="stat-card">
          <h3 className="stat-title text-xs sm:text-sm">Completed</h3>
          <p className="stat-value text-green-400 text-lg sm:text-xl md:text-2xl">{stats.completedTasks}</p>
        </div>
        <div className="stat-card">
          <h3 className="stat-title text-xs sm:text-sm">Pending</h3>
          <p className="stat-value text-yellow-400 text-lg sm:text-xl md:text-2xl">{stats.pendingTasks}</p>
        </div>
        <div className="stat-card">
          <h3 className="stat-title text-xs sm:text-sm">First Task to Last Completion</h3>
          <p className="stat-value text-lg sm:text-xl md:text-2xl">{stats.totalCompletionTimeDays} days</p>
        </div>
      </div>

      {/* Charts */}
      <div className="bg-gray-800 rounded-xl sm:rounded-2xl shadow-lg overflow-hidden border border-gray-700 p-3 sm:p-4">
        <h3 className="font-bold text-sm sm:text-base md:text-lg text-gray-100 mb-3 sm:mb-4">Task Activity by Day</h3>
        <TaskActivityChart 
          tasksCreatedByDay={tasksCreatedByDay} 
          tasksCompletedByDay={tasksCompletedByDay} 
        />
      </div>

      {/* Task Table */}
      <TaskTable tasks={taskTableData} />
    </div>
  );
};

export default DashboardView;