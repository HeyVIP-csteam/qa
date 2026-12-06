import type { Permission, Role } from '@icx/shared';
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { api } from './api';
import { deriveKey } from './password';

export interface CurrentUser {
  id: string;
  email: string;
  name: string;
  role: Role;
  teamId: string | null;
  permissions: Permission[];
}

interface AuthState {
  user: CurrentUser | null;
  loading: boolean;
  can: (...anyOf: Permission[]) => boolean;
  signIn: (email: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
  refresh: () => Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

export const ROLE_LABELS: Record<Role, string> = {
  super_admin: 'Owner',
  admin: 'Admin',
  qa_manager: 'QA Manager (retired)',
  qa_reviewer: 'QA Reviewer (retired)',
  team_leader: 'Team Leader',
  viewer: 'Viewer (retired)',
};

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<CurrentUser | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try {
      setUser((await api<{ user: CurrentUser }>('/auth/me')).user);
    } catch {
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const onSignedOut = () => setUser(null);
    window.addEventListener('icx:signed-out', onSignedOut);
    return () => window.removeEventListener('icx:signed-out', onSignedOut);
  }, [refresh]);

  const signIn = useCallback(async (email: string, password: string) => {
    const { salt, iterations } = await api<{ salt: string; iterations: number }>('/auth/salt', { json: { email } });
    const derivedKey = await deriveKey(password, salt, iterations);
    const r = await api<{ user: CurrentUser }>('/auth/login', { json: { email, derivedKey } });
    setUser(r.user);
  }, []);

  const signOut = useCallback(async () => {
    await api('/auth/logout', { method: 'POST' }).catch(() => undefined);
    setUser(null);
  }, []);

  const can = useCallback((...anyOf: Permission[]) => Boolean(user && anyOf.some((p) => user.permissions.includes(p))), [user]);

  return <AuthContext.Provider value={{ user, loading, can, signIn, signOut, refresh }}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth outside AuthProvider');
  return ctx;
}
