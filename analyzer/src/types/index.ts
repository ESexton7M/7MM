/**
 * Core data types for the Asana Analytics Dashboard
 */

// Custom field value interface
export interface CustomFieldValue {
  gid: string;
  name?: string;
  display_value?: string | null;
  text_value?: string | null;
  number_value?: number | null;
}

// Asana project as stored in the server cache (/api/cache/projects)
export interface Project {
  gid: string;
  name: string;
  archived?: boolean;
  custom_fields?: CustomFieldValue[];
}

// Asana Task entity as stored in the server cache
export interface Task {
  gid: string;
  name: string;
  created_at: string;
  due_on?: string | null;
  completed: boolean;
  completed_at?: string | null;
  /** Name of the Asana section the task is in (populated by the server). */
  section?: string | null;
  projects?: Array<{ gid: string; name: string }>;
  start_at?: string | null;
  start_on?: string | null;
  assigned_at?: string | null; // When task was first assigned
  first_activity_at?: string | null; // When first meaningful activity occurred (assignment, section move, etc.)
}

// Project analytics statistics
export interface Stats {
  totalTasks: number;
  completedTasks: number;
  pendingTasks: number;
  avgCompletionTimeDays: number;
  totalCompletionTimeDays: number;
}

// Data for dashboard display
export interface ProjectData {
  stats: Stats;
  taskTableData: Task[];
  tasksCompletedByDay: DailyTaskData[];
  tasksCreatedByDay: DailyTaskData[];
}

// Daily task analytics data
export interface DailyTaskData {
  name: string; // Day name (e.g., "Mon", "Tue")
  created?: number;
  completed?: number;
}

// Project duration data for cross-project analytics (/api/cache/analyzed)
export interface ProjectDuration {
  name: string;
  gid?: string;
  duration: number;
  created: string;
  completed: string;
  /** True when no launch task was found; duration is "days since start". */
  inProgress?: boolean;
  type?: string;
  salePrice?: number | string;
  weeklyRevenue?: number;
  ecommerce?: string;
}

// Server cache status (/api/cache/status)
export interface CacheStatus {
  hasData: boolean;
  lastUpdated: string | null;
  lastRefresh?: string | null;
  nextRefreshAt?: string | null;
  projectCount: number;
  expiresIn: string | null;
  isStale?: boolean;
  isExpired: boolean;
  refreshInProgress?: boolean;
  refreshStartedAt?: string | null;
  refreshError?: string | null;
  hasToken?: boolean;
}

// Signed-in user / session (/api/auth/session)
export interface SessionUser {
  email: string;
  name?: string;
  picture?: string | null;
}

export interface Session {
  authRequired: boolean;
  authenticated: boolean;
  user: SessionUser | null;
  googleClientId: string | null;
}

// Component props
export interface ErrorDisplayProps {
  message: string;
}

export interface LoadingSpinnerProps {
  size?: 'sm' | 'md' | 'lg';
}

export interface DashboardViewProps {
  projectData: ProjectData | null;
}
