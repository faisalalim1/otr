import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';

export type Permission =
  | 'me'
  | 'orders.read.any'
  | 'returns.read.any'
  | 'returns.review'
  | 'returns.receive'
  | 'returns.inspect'
  | 'pickups.manage'
  | 'refunds.read'
  | 'refunds.manage'
  | 'audit.read'
  | 'policy.manage'
  | 'catalog.manage'
  | 'simulator.use';

export interface SessionUser {
  id: string;
  name: string;
  email: string;
  role: string;
  permissions: Permission[];
}

interface Session {
  token: string;
  user: SessionUser;
}

const KEY = 'otr.session';

/** Token lives in sessionStorage: it goes away when the tab closes. */
export function readSession(): Session | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as Session) : null;
  } catch {
    return null;
  }
}

function writeSession(s: Session | null) {
  try {
    if (s) sessionStorage.setItem(KEY, JSON.stringify(s));
    else sessionStorage.removeItem(KEY);
  } catch {
    /* storage unavailable: session lasts for this page only */
  }
}

interface AuthValue {
  session: Session | null;
  signIn: (s: Session) => void;
  signOut: () => void;
  can: (p: Permission) => boolean;
}

const AuthContext = createContext<AuthValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(() => readSession());
  const signIn = useCallback((s: Session) => {
    writeSession(s);
    setSession(s);
  }, []);
  const signOut = useCallback(() => {
    writeSession(null);
    setSession(null);
  }, []);
  const can = useCallback((p: Permission) => !!session?.user.permissions.includes(p), [session]);
  const value = useMemo(() => ({ session, signIn, signOut, can }), [session, signIn, signOut, can]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth outside AuthProvider');
  return ctx;
}

export function isStaff(user: SessionUser | undefined) {
  return !!user && user.role !== 'CUSTOMER';
}
