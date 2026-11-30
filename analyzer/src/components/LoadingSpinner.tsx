import type { FC } from 'react';
import type { LoadingSpinnerProps } from '../types';

// Full class names (not template strings) so Tailwind's scanner keeps them.
const SIZES = {
  sm: 'w-6 h-6 border-2',
  md: 'w-12 h-12 border-4',
  lg: 'w-16 h-16 border-4',
} as const;

/**
 * Loading spinner component
 */
const LoadingSpinner: FC<LoadingSpinnerProps> = ({ size = 'md' }) => (
  <div className="flex justify-center items-center p-8">
    <div
      className={`${SIZES[size]} border-blue-500 border-t-transparent rounded-full animate-spin`}
      role="status"
      aria-label="Loading"
    ></div>
  </div>
);

export default LoadingSpinner;
