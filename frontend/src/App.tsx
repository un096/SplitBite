import { Navigate, Route, Routes } from 'react-router-dom';
import { JoinPopups } from './components/JoinPopups';
import { Toasts } from './components/Toasts';
import { TopBar } from './components/TopBar';
import { Button } from './components/ui';
import { useTheme } from './hooks/useTheme';
import { useAuth } from './lib/auth';
import { LiveProvider } from './lib/live';
import { FeedPage } from './pages/FeedPage';
import { InsightsPage } from './pages/InsightsPage';
import { LoginPage } from './pages/LoginPage';
import { OrderRoomPage } from './pages/OrderRoomPage';
import { ZonePage } from './pages/ZonePage';

function Shell() {
  const [theme, toggleTheme] = useTheme();
  return (
    <LiveProvider>
      <TopBar theme={theme} toggleTheme={toggleTheme} />
      <main className="mx-auto max-w-7xl px-4 py-8 md:px-6">
        <Routes>
          <Route path="/" element={<FeedPage />} />
          <Route path="/orders/:id" element={<OrderRoomPage />} />
          <Route path="/insights" element={<InsightsPage />} />
          <Route path="/zone" element={<ZonePage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>
      <JoinPopups />
    </LiveProvider>
  );
}

export default function App() {
  const { user, booting, bootError, retryBoot } = useAuth();
  useTheme();

  if (booting) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <p className="text-muted">Waking up the server…</p>
      </div>
    );
  }
  if (bootError) {
    return (
      <div className="mx-auto flex min-h-screen max-w-md flex-col items-start justify-center gap-4 px-6">
        <h1 className="font-display text-3xl font-bold">Can't reach SplitBite</h1>
        <p className="text-muted">{bootError}</p>
        <Button variant="primary" onClick={retryBoot}>Try again</Button>
      </div>
    );
  }
  return (
    <>
      {user ? <Shell /> : <LoginPage />}
      <Toasts />
    </>
  );
}
