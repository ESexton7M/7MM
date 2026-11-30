import { useMemo } from 'react';
import type { FC } from 'react';
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Cell } from 'recharts';

import type { ProjectDuration } from '../types';
import { formatDurationInWeeks, calculateMedian, formatCurrency, toWeeks } from '../utils/statistics';
import { formatDate } from '../utils/dates';

interface ProjectDurationChartProps {
  durations: ProjectDuration[];
  highlightedProjects: string[];
  onProjectClick?: (project: ProjectDuration) => void;
}

type ChartRow = ProjectDuration & {
  weeks: number;
  isCompleted: boolean;
  highlighted: boolean;
  isAboveMedian: boolean;
};

const ChartTooltip: FC<{
  active?: boolean;
  payload?: Array<{ payload: ChartRow }>;
  clickable: boolean;
}> = ({ active, payload, clickable }) => {
  const data = active && payload && payload[0] ? payload[0].payload : null;
  if (!data) return null;

  return (
    <div className="bg-gray-800 p-3 border border-gray-700 rounded-lg shadow-lg">
      <p className="text-gray-200 font-bold mb-1">{data.name}</p>
      {data.isCompleted ? (
        <>
          <p className="text-gray-300">
            <span className="text-indigo-400 font-semibold">{formatDurationInWeeks(data.duration)}</span> to complete
          </p>
          <p className="text-gray-400 text-xs">({data.duration} days)</p>
        </>
      ) : (
        <>
          <p className="text-yellow-400 font-semibold">Unfinished</p>
          <p className="text-gray-400 text-xs">{data.duration} days since start</p>
        </>
      )}
      {data.type && (
        <p className="text-gray-300 text-sm mt-1">
          Type: <span className="text-cyan-400">{data.type}</span>
        </p>
      )}
      {data.salePrice !== undefined && (
        <p className="text-gray-300 text-sm">
          Sale Price:{' '}
          <span className="text-green-400">
            {typeof data.salePrice === 'number' ? formatCurrency(data.salePrice) : String(data.salePrice)}
          </span>
        </p>
      )}
      {data.weeklyRevenue !== undefined && (
        <p className="text-gray-300 text-sm">
          Weekly Revenue:{' '}
          <span className="text-yellow-400 font-semibold">{formatCurrency(data.weeklyRevenue)}/week</span>
        </p>
      )}
      {data.ecommerce && (
        <p className="text-gray-300 text-sm">
          E-commerce: <span className="text-purple-400">{data.ecommerce}</span>
        </p>
      )}
      {data.created && (
        <div className="text-xs text-gray-400 mt-2">
          <p>Started: {formatDate(data.created)}</p>
          {data.isCompleted && <p>Completed: {formatDate(data.completed)}</p>}
        </div>
      )}
      {clickable && <p className="text-xs text-indigo-400 mt-2 italic">Click to view project details</p>}
    </div>
  );
};

/**
 * ProjectDurationChart - Visualizes project completion durations with highlighting capability
 */
const ProjectDurationChart: FC<ProjectDurationChartProps> = ({ durations, highlightedProjects, onProjectClick }) => {
  const shouldHighlight = highlightedProjects.length > 0;

  // Median of COMPLETED projects only: in-progress durations keep growing
  // and would drag the threshold around.
  const medianDuration = useMemo(
    () => calculateMedian(durations.filter((d) => !d.inProgress && d.completed).map((d) => d.duration)),
    [durations]
  );

  const rows = useMemo<ChartRow[]>(
    () =>
      durations.map((d) => ({
        ...d,
        // Unrounded weeks: rounding made anything under 4 days a zero-height bar.
        weeks: Number(toWeeks(d.duration).toFixed(2)),
        isCompleted: Boolean(d.completed && d.completed.trim() !== ''),
        highlighted: shouldHighlight && highlightedProjects.some((q) => d.name.toLowerCase().includes(q.toLowerCase())),
        isAboveMedian: d.duration > medianDuration,
      })),
    [durations, highlightedProjects, shouldHighlight, medianDuration]
  );

  const handleClick = (row?: ChartRow) => {
    if (onProjectClick && row) onProjectClick(row);
  };

  return (
    <div className="w-full h-full">
      {/* Color Legend */}
      <div className="flex flex-wrap gap-4 mb-4 justify-center text-sm">
        <div className="flex items-center gap-2">
          <div className="w-4 h-4 rounded" style={{ backgroundColor: '#3B82F6' }}></div>
          <span className="text-gray-300">At/Below Median Duration</span>
        </div>
        <div className="flex items-center gap-2">
          <div className="w-4 h-4 rounded" style={{ backgroundColor: '#EF4444' }}></div>
          <span className="text-gray-300">Above Median Duration</span>
        </div>
        <div className="flex items-center gap-2">
          <div className="w-4 h-4 rounded" style={{ backgroundColor: '#F59E0B' }}></div>
          <span className="text-gray-300">Uncompleted / Highlighted</span>
        </div>
      </div>
      <ResponsiveContainer width="100%" height={300} className="sm:!h-[400px]">
        <BarChart
          data={rows}
          margin={{ top: 20, right: 15, left: 10, bottom: 5 }}
          onClick={(state) => handleClick(state?.activePayload?.[0]?.payload as ChartRow | undefined)}
          style={{ cursor: onProjectClick ? 'pointer' : 'default' }}
        >
          <CartesianGrid strokeDasharray="3 3" stroke="#4A5568" />
          <XAxis dataKey="name" stroke="#A0AEC0" hide={rows.length > 8} fontSize={12} />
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
          <Tooltip content={<ChartTooltip clickable={Boolean(onProjectClick)} />} />
          <Bar dataKey="weeks" name="Completion Duration" maxBarSize={40}>
            {rows.map((entry) => {
              // Orange if uncompleted or highlighted, red if above median, blue otherwise
              let fillColor = '#3B82F6';
              if (!entry.isCompleted || entry.highlighted) fillColor = '#F59E0B';
              else if (entry.isAboveMedian) fillColor = '#EF4444';
              return (
                <Cell
                  key={entry.gid || entry.name}
                  fill={fillColor}
                  opacity={shouldHighlight ? (entry.highlighted ? 1 : 0.3) : 1}
                />
              );
            })}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
      {rows.length > 15 && (
        <p className="text-center text-gray-400 mt-2 text-xs sm:text-sm">
          Tip: Use search filters to narrow down projects for better visibility
        </p>
      )}
    </div>
  );
};

export default ProjectDurationChart;
