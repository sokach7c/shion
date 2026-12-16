import { create } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import type { AuthSession, LoginRequest, User } from '@/apis/auth';
import { getSessionApi, loginApi, logoutApi } from '@/apis/auth';
import { toast } from '@/components/ui/toast';
import { PERMISSIONS, type Permission, type PermissionRequirement } from '@/constants/permissions';
import { queryClient } from '@/lib/query-client';
import { clearAllStoredDrafts, clearLegacyStoredDrafts } from '@/services/clash/stored-drafts';
import {
  AUTH_EXPIRED_EVENT,
  AUTH_FORBIDDEN_EVENT,
  AUTH_SYNC_KEY,
  clearAuthContext,
  getAuthContext,
  notifyAuthChange,
  setAuthContext,
} from '@/utils/auth';
import { isPortalLinkEntry } from '@/utils/base-path';
import { errorMessage } from '@/utils/errors';
import { hasPermission } from '@/utils/permissions';

export type AuthStatus = 'anonymous' | 'checking' | 'authenticated' | 'unreachable';
export type SignOutReason = 'expired' | 'signed-out' | 'password-changed' | null;

type AuthState = {
  appVersion: string | null;
  appRevision: string | null;
  sessionId: string | null;
  /** Local generation for discarding responses from a previous session; not a credential. */
  sessionEpoch: number;
  status: AuthStatus;
  user: User | null;
  permissions: readonly Permission[];
  expiresAt: string | null;
  lastVerifiedAt: number | null;
  error: Error | null;
  signOutReason: SignOutReason;
  can: (required?: PermissionRequirement) => boolean;
  login: (data: LoginRequest) => Promise<AuthSession>;
  logout: () => Promise<void>;
  forget: (reason: Exclude<SignOutReason, null>) => void;
  refreshSession: (block?: boolean) => Promise<void>;
  retry: () => Promise<void>;
  syncSession: () => Promise<void>;
};

const emptySession = {
  appVersion: null,
  appRevision: null,
  sessionId: null,
  user: null,
  permissions: [] as readonly Permission[],
  expiresAt: null,
  lastVerifiedAt: null,
  error: null,
};

export const useAuthStore = create<AuthState>((set, get) => {
  let generation = 0;
  let lastUserId: string | null = null;
  let changing = false;
  let pending: { controller: AbortController; promise: Promise<void> } | null = null;
  const invalidate = () => {
    generation += 1;
    pending?.controller.abort();
    pending = null;
  };
  const clearLocal = (status: AuthStatus, reason: SignOutReason = null) => {
    invalidate();
    const sessionEpoch = clearAuthContext();
    queryClient.clear();
    clearAllStoredDrafts();
    lastUserId = null;
    set({ ...emptySession, sessionEpoch, status, signOutReason: reason });
  };
  const accept = (session: AuthSession) => {
    if (!session.user.enabled || !(Date.parse(session.expires_at) > Date.now()))
      throw new Error('登录会话不可用，请重新登录。');
    const changed = get().sessionId !== session.session_id;
    const sessionEpoch = setAuthContext(session.session_id, session.csrf_token);
    if (changed) {
      queryClient.clear();
      if (lastUserId && lastUserId !== session.user.id) clearAllStoredDrafts();
    }
    lastUserId = session.user.id;
    set({
      sessionId: session.session_id,
      appVersion: session.app_version ?? null,
      appRevision: session.app_revision ?? null,
      sessionEpoch,
      status: 'authenticated',
      user: session.user,
      permissions: session.permissions,
      expiresAt: session.expires_at,
      lastVerifiedAt: Date.now(),
      error: null,
      signOutReason: null,
    });
  };
  return {
    ...emptySession,
    sessionEpoch: getAuthContext().revision,
    status: 'checking',
    signOutReason: null,
    can: (required) => {
      const state = get();
      return (
        state.status === 'authenticated' &&
        state.sessionId !== null &&
        Boolean(state.user?.enabled) &&
        Date.parse(state.expiresAt ?? '') > Date.now() &&
        hasPermission(state.permissions, required)
      );
    },
    login: async (data) => {
      if (changing) throw new Error('登录状态正在变更，请稍后重试。');
      changing = true;
      clearLocal('checking');
      const current = generation;
      try {
        const session = await loginApi(data);
        if (current !== generation) throw new Error('登录状态已变化，请重新核对。');
        accept(session);
        notifyAuthChange();
        return session;
      } catch (error) {
        if (current === generation) clearLocal('anonymous');
        throw error;
      } finally {
        changing = false;
        if (get().status === 'checking') void get().refreshSession();
      }
    },
    logout: async () => {
      if (changing) return;
      changing = true;
      const current = generation;
      try {
        await logoutApi();
        if (current === generation) clearLocal('anonymous', 'signed-out');
        else void get().syncSession();
        notifyAuthChange();
      } catch (error) {
        // JavaScript cannot remove HttpOnly cookies. Do not pretend logout worked
        // while the server could still accept this browser's session on a reload.
        toast.error(errorMessage(error, '退出失败，请检查网络后重试'));
      } finally {
        changing = false;
        if (get().status === 'checking') void get().refreshSession();
      }
    },
    forget: (reason) => {
      clearLocal('anonymous', reason);
      if (reason === 'password-changed') notifyAuthChange();
    },
    refreshSession: (block = false) => {
      if (changing) return Promise.resolve();
      if (block) set({ ...emptySession, status: 'checking' });
      if (pending) return pending.promise;
      if (!block && get().status !== 'authenticated') set({ ...emptySession, status: 'checking' });
      const current = generation;
      const revision = getAuthContext().revision;
      const controller = new AbortController();
      const request = { controller, promise: Promise.resolve() };
      const isCurrent = () => current === generation && revision === getAuthContext().revision;
      request.promise = (async () => {
        try {
          const session = await getSessionApi(controller.signal);
          if (!isCurrent()) return;
          accept(session);
        } catch (error) {
          if (!isCurrent() || controller.signal.aborted) return;
          const statusCode = (error as { status?: number }).status;
          if (statusCode === 401 || (isPortalLinkEntry && statusCode === 404)) {
            clearLocal('anonymous', get().signOutReason);
            return;
          }
          const failure = error instanceof Error ? error : new Error('无法验证登录状态');
          if (get().status === 'authenticated' && Date.parse(get().expiresAt ?? '') > Date.now()) {
            set({ error: failure });
          } else {
            set({ ...emptySession, status: 'unreachable', error: failure });
          }
        } finally {
          if (pending === request) pending = null;
        }
      })();
      pending = request;
      return request.promise;
    },
    retry: () => get().refreshSession(true),
    syncSession: async () => {
      clearLocal('checking');
      await get().refreshSession();
    },
  };
});

export function controllerBuild({ permissions, appVersion, appRevision }: AuthState) {
  if (!permissions.includes(PERMISSIONS.systemManage) || !appVersion) return null;
  const badge = /^\d/.test(appVersion) ? `v${appVersion}` : appVersion;
  const detail = appRevision ? `${badge} · ${appRevision.slice(0, 8)}` : badge;
  return { badge, detail };
}

export function useControllerBuild() {
  return useAuthStore(useShallow(controllerBuild));
}

export function startAuthSession() {
  clearLegacyStoredDrafts();
  let expiryTimer: ReturnType<typeof setTimeout> | undefined;
  const scheduleExpiry = () => {
    clearTimeout(expiryTimer);
    const { sessionEpoch, status, expiresAt } = useAuthStore.getState();
    if (status !== 'authenticated' || !expiresAt) return;
    const delay = Date.parse(expiresAt) - Date.now();
    expiryTimer = setTimeout(
      () => {
        const current = useAuthStore.getState();
        if (current.sessionEpoch !== sessionEpoch || current.expiresAt !== expiresAt) return;
        if (Date.parse(expiresAt) <= Date.now()) current.forget('expired');
        else scheduleExpiry();
      },
      Math.max(0, Math.min(delay, 2_147_483_647)),
    );
  };
  const onExpired = () => useAuthStore.getState().forget('expired');
  const onForbidden = (event: Event) =>
    void useAuthStore.getState().refreshSession(event instanceof CustomEvent && event.detail?.block === true);
  const onStorage = (event: StorageEvent) => {
    if (event.key === AUTH_SYNC_KEY || event.key === null) void useAuthStore.getState().syncSession();
  };
  const unsubscribe = useAuthStore.subscribe((state, previous) => {
    if (
      state.sessionEpoch !== previous.sessionEpoch ||
      state.status !== previous.status ||
      state.expiresAt !== previous.expiresAt
    )
      scheduleExpiry();
  });
  window.addEventListener(AUTH_EXPIRED_EVENT, onExpired);
  window.addEventListener(AUTH_FORBIDDEN_EVENT, onForbidden);
  window.addEventListener('storage', onStorage);
  scheduleExpiry();
  void useAuthStore.getState().refreshSession();
  return () => {
    unsubscribe();
    clearTimeout(expiryTimer);
    window.removeEventListener(AUTH_EXPIRED_EVENT, onExpired);
    window.removeEventListener(AUTH_FORBIDDEN_EVENT, onForbidden);
    window.removeEventListener('storage', onStorage);
  };
}
