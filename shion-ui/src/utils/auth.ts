import { isPortalLinkEntry } from '@/utils/base-path';

export const AUTH_EXPIRED_EVENT = 'shion:auth-expired';
export const AUTH_FORBIDDEN_EVENT = 'shion:auth-forbidden';
export const AUTH_SYNC_KEY = isPortalLinkEntry ? 'shion:portal-session-change' : 'shion:session-change';

// These values cannot authenticate a request: the credential stays in an HttpOnly cookie.
// CSRF data lives only in memory and is recovered from /auth/session after a reload.
let context = { revision: 0, sessionId: null as string | null, csrfToken: null as string | null };
export const getAuthContext = () => context;

export function setAuthContext(sessionId: string, csrfToken: string): number {
  context = { revision: context.revision + (context.sessionId === sessionId ? 0 : 1), sessionId, csrfToken };
  return context.revision;
}

export function clearAuthContext(): number {
  context = { revision: context.revision + 1, sessionId: null, csrfToken: null };
  return context.revision;
}

export function notifyAuthChange() {
  try {
    // Notification only; never persist a session credential or CSRF value.
    localStorage.setItem(AUTH_SYNC_KEY, `${Date.now()}:${Math.random()}`);
  } catch {
    // Authentication still works when browser storage is unavailable.
  }
}

// Serialize responses that set/delete the shared cookie across tabs where Web Locks
// are supported. Callers pin the old CSRF/session context before waiting for the lock.
export function withAuthLock<T>(action: () => Promise<T>): Promise<T> {
  return navigator.locks ? navigator.locks.request('shion:auth', action) : action();
}

export function sessionHeaders() {
  return {
    'X-Shion-Session': context.sessionId ?? '',
    'X-CSRF-Token': context.csrfToken ?? '',
  };
}
