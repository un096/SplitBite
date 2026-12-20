import { LogOut, Moon, Sun } from 'lucide-react';
import { NavLink } from 'react-router-dom';
import type { Theme } from '../hooks/useTheme';
import { useAuth } from '../lib/auth';
import { useLive } from '../lib/live';

const statusCopy = { live: 'Live', connecting: 'Connecting', offline: 'Reconnecting' } as const;

const navClass = ({ isActive }: { isActive: boolean }) =>
  `rounded-md px-3 py-1.5 text-sm ${isActive ? 'bg-surface-2 font-semibold text-text' : 'text-muted hover:text-text'}`;

export function TopBar({ theme, toggleTheme }: { theme: Theme; toggleTheme(): void }) {
  const { user, config, logout } = useAuth();
  const { status } = useLive();
  const block = config?.blocks.find((b) => b.id === user?.hostelBlockId);

  return (
    <header className="sticky top-0 z-30 border-b border-rule bg-bg/90 backdrop-blur">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3 md:px-6">
        <NavLink to="/" className="font-display text-xl font-extrabold tracking-tight">SplitBite</NavLink>
        <nav className="flex items-center gap-1" aria-label="Main">
          <NavLink to="/" end className={navClass}>Orders</NavLink>
          <NavLink to="/insights" className={navClass}>Insights</NavLink>
          <NavLink to="/zone" className={navClass}>{block ? block.name.replace(' Hostel', '') : 'Set zone'}</NavLink>
        </nav>
        <span className="ml-auto flex items-center gap-2 text-sm text-muted" title="Real-time connection">
          <span className={`h-2 w-2 rounded-full ${status === 'live' ? 'bg-leaf' : status === 'offline' ? 'animate-pulse bg-chili' : 'bg-turmeric'}`} />
          <span className="hidden sm:inline">{statusCopy[status]}</span>
        </span>
        <button onClick={toggleTheme} className="rounded-md p-2 text-muted hover:bg-surface-2 hover:text-text" aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}>
          {theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}
        </button>
        <span className="hidden text-sm font-medium md:inline">{user?.name}</span>
        <button onClick={() => void logout()} className="rounded-md p-2 text-muted hover:bg-surface-2 hover:text-text" aria-label="Sign out">
          <LogOut size={18} />
        </button>
      </div>
    </header>
  );
}
