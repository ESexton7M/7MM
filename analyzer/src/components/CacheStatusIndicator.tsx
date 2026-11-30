import type { FC } from 'react';
import { Clock, RefreshCw } from 'lucide-react';
import type { CacheStatus } from '../types';
import { formatDateTime } from '../utils/dates';

interface CacheStatusIndicatorProps {
  status: CacheStatus | null;
}

/**
 * Shows how fresh the server's Asana cache is.
 */
const CacheStatusIndicator: FC<CacheStatusIndicatorProps> = ({ status }) => {
  if (!status) return null;

  if (status.refreshInProgress) {
    return (
      <div className="flex items-center text-xs sm:text-sm text-emerald-300">
        <RefreshCw className="h-4 w-4 mr-1 animate-spin" />
        <span>
          Server is refreshing from Asana
          {status.refreshStartedAt && (
            <span className="hidden sm:inline"> • started {formatDateTime(status.refreshStartedAt)}</span>
          )}
        </span>
      </div>
    );
  }

  if (!status.hasData) return null;
  const stale = status.isStale ?? status.isExpired;

  return (
    <div className={`flex items-center text-xs sm:text-sm ${stale ? 'text-orange-400' : 'text-gray-400'}`}>
      <Clock className="h-4 w-4 mr-1" />
      <span>
        {stale ? 'Stale cache: ' : 'Cached '}
        {status.projectCount} projects
        <span className="hidden sm:inline"> • Last updated: {formatDateTime(status.lastUpdated)}</span>
        {status.nextRefreshAt && !stale && (
          <span className="hidden lg:inline"> • Next refresh: {formatDateTime(status.nextRefreshAt)}</span>
        )}
        {status.refreshError && (
          <span className="block text-red-400" title={status.refreshError}>
            Last refresh failed: {status.refreshError}
          </span>
        )}
      </span>
    </div>
  );
};

export default CacheStatusIndicator;
