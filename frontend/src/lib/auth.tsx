import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, tokens } from './api';
import type { AppConfig, Session, User } from './types';

interface AuthState {
  user: User | null;
  config: AppConfig | null;
  booting: boolean;
  bootError: string | null;
  login(email: string, password: string): Promise<void>;
  register(b: { name: string; email: string; password: string; hostelBlockId: string | null; homeLat?: number | null; homeLng?: number | null }): Promise<void>;
  logout(): Promise<void>;
  updateMe(b: { hostelBlockId?: string | null; homeLat?: number | null; homeLng?: number | null }): Promise<void>;
  retryBoot(): void;
}

const Ctx = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [booting, setBooting] = useState(true);
  const [bootError, setBootError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  const start = useCallback((s: Session) => {
    tokens.set(s);
    setUser(s.user);
  }, []);

  useEffect(() => {
    // Refresh failed for good (expired, revoked, reused): drop to the sign-in screen.
    tokens.onEnded(() => setUser(null));
  }, []);

  useEffect(() => {
    let cancelled = false;
    setBooting(true);
    setBootError(null);
    (async () => {
      try {
        const cfg = await api.config();
        if (cancelled) return;
        setConfig(cfg);
        if (tokens.access || tokens.refresh) {
          try {
            setUser((await api.me()).user);
          } catch {
            tokens.set(null);
          }
        }
      } catch (e) {
        if (!cancelled) setBootError((e as Error).message);
      } finally {
        if (!cancelled) setBooting(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  const value = useMemo<AuthState>(
    () => ({
      user,
      config,
      booting,
      bootError,
      async login(email, password) {
        start(await api.login(email, password));
      },
      async register(b) {
        start(await api.register(b));
      },
      async logout() {
        await api.logout().catch(() => undefined);
        tokens.set(null);
        setUser(null);
      },
      async updateMe(b) {
        setUser((await api.updateMe(b)).user);
      },
      retryBoot: () => setAttempt((a) => a + 1),
    }),
    [user, config, booting, bootError, start],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth(): AuthState {
  const v = useContext(Ctx);
  if (!v) throw new Error('useAuth outside AuthProvider');
  return v;
}
