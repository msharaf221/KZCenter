import { readById } from '../../data/readers';
import type { User } from '../../domain/models';
import { isUserRole } from '../../lib/permissions';
import { clearSession } from '../../lib/security';
import { mustChangeLocalPassword } from './passwords';

export type SessionUser = Omit<User, 'passwordHash'>;
export const SESSION_KEY = 'educenter_session';
export const MUST_CHANGE_PASSWORD_KEY = 'educenter_must_change_pw';
const SESSION_STARTED_KEY = 'educenter_session_started_at';
const SESSION_LAST_SEEN_KEY = 'educenter_session_last_seen_at';
const LEGACY_SESSION_TS_KEY = 'educenter_session_ts';

/** Absolute cap from login, however active the user is. */
export const SESSION_ABSOLUTE_MAX_MS = 8 * 60 * 60 * 1000;
/** Idle cap: no activity (and no restore) for this long ends the session. */
export const SESSION_IDLE_MAX_MS = 30 * 60 * 1000;

export function toSessionUser(user: User): SessionUser {
  const { passwordHash: _passwordHash, ...safe } = user;
  return safe;
}

function readTimestamp(key: string): number | null {
  const raw = sessionStorage.getItem(key);
  const value = raw ? Number(raw) : NaN;
  return Number.isFinite(value) && value > 0 ? value : null;
}

export function isLocalSessionExpired(now = Date.now()): boolean {
  const started = readTimestamp(SESSION_STARTED_KEY) ?? readTimestamp(LEGACY_SESSION_TS_KEY);
  const lastSeen = readTimestamp(SESSION_LAST_SEEN_KEY) ?? started;
  if (!started || !lastSeen) return true;
  return now - started > SESSION_ABSOLUTE_MAX_MS || now - lastSeen > SESSION_IDLE_MAX_MS;
}

/** Record user activity for the idle cap without extending the absolute cap. */
export function touchLocalSession(): void {
  if (!sessionStorage.getItem(SESSION_KEY)) return;
  const now = String(Date.now());
  sessionStorage.setItem(SESSION_LAST_SEEN_KEY, now);
  sessionStorage.setItem(LEGACY_SESSION_TS_KEY, now);
}

export function saveLocalSession(user: SessionUser, mustChangePassword: boolean): void {
  const now = Date.now();
  // Re-saving the same user's session (restore on reload, password change)
  // must not reset the absolute cap; a different user starts a new session.
  let started = readTimestamp(SESSION_STARTED_KEY);
  try {
    const existing = JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null') as { id?: string } | null;
    if (!existing || existing.id !== user.id || !started) started = now;
  } catch {
    started = now;
  }
  sessionStorage.setItem(SESSION_KEY, JSON.stringify({ ...user, mustChangePassword }));
  sessionStorage.setItem(SESSION_STARTED_KEY, String(started));
  sessionStorage.setItem(SESSION_LAST_SEEN_KEY, String(now));
  sessionStorage.setItem(LEGACY_SESSION_TS_KEY, String(now));
  if (mustChangePassword) sessionStorage.setItem(MUST_CHANGE_PASSWORD_KEY, 'true');
  else sessionStorage.removeItem(MUST_CHANGE_PASSWORD_KEY);
}

export function restoreLocalSession(): SessionUser | null {
  const raw = sessionStorage.getItem(SESSION_KEY);
  if (!raw) return null;
  try {
    if (isLocalSessionExpired()) {
      clearLocalSession();
      return null;
    }
    const stored = JSON.parse(raw) as User;
    if (!stored || typeof stored.id !== 'string' || typeof stored.username !== 'string' || !isUserRole(stored.role)) {
      clearLocalSession();
      return null;
    }
    const safe = toSessionUser(stored);
    // Clean legacy sessions too; never persist a password hash in sessionStorage.
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(safe));
    touchLocalSession();
    return safe;
  } catch {
    clearLocalSession();
    return null;
  }
}

export function clearLocalSession(): void {
  clearSession();
  sessionStorage.removeItem(MUST_CHANGE_PASSWORD_KEY);
  sessionStorage.removeItem(SESSION_STARTED_KEY);
  sessionStorage.removeItem(SESSION_LAST_SEEN_KEY);
}

/** Resolve current local identity without publishing it: the provider checks its request token after await. */
export async function resolveLocalSession(): Promise<SessionUser | null> {
  const cached = restoreLocalSession();
  if (!cached) return null;
  const current = await readById('users', cached.id);
  if (!current || current.deleted || !isUserRole(current.role)) {
    clearLocalSession();
    return null;
  }
  return { ...toSessionUser(current), mustChangePassword: mustChangeLocalPassword(current) };
}
