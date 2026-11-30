import type { FC } from 'react';
import type { SessionUser } from '../types';

interface HeaderProps {
  user?: SessionUser | null;
  onSignOut?: () => void;
}

const Header: FC<HeaderProps> = ({ user, onSignOut }) => (
  <header className="text-center relative">
    <div className="flex flex-col items-center justify-center mb-2">
      <img
        src={import.meta.env.BASE_URL + '7mC.png'}
        alt="7 Mountains Creative Logo"
        className="h-12 w-12 sm:h-16 sm:w-16 object-contain mb-2"
      />
      <h1 className="text-2xl sm:text-3xl md:text-4xl lg:text-5xl font-bold text-transparent bg-clip-text bg-gradient-to-r from-indigo-400 to-purple-500 mb-2">
        7 Mountains Creative Analytics
      </h1>
    </div>
    <p className="text-gray-400 text-base sm:text-lg">Visualize your project data and timelines.</p>
    {onSignOut && (
      <div className="sm:absolute sm:top-0 sm:right-0 mt-3 sm:mt-0 flex items-center justify-center gap-3">
        {user?.email && <span className="text-xs text-gray-400 hidden md:inline">{user.email}</span>}
        <button
          onClick={onSignOut}
          className="px-3 py-2 text-xs sm:text-sm bg-red-600 hover:bg-red-700 text-white rounded-md transition-colors"
        >
          Sign Out
        </button>
      </div>
    )}
  </header>
);

export default Header;
