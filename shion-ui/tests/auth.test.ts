import { afterEach, expect, it, vi } from 'vitest';
import type { AuthSession } from '@/apis/auth';
import { writeStoredDraft } from '@/pages/clash/editor/state/draft-storage';
import { clearAllStoredDrafts } from '@/services/clash/stored-drafts';
import { controllerBuild, startAuthSession, useAuthStore } from '@/stores/auth';
import { AUTH_FORBIDDEN_EVENT, setAuthContext } from '@/utils/auth';

const api = vi.hoisted(() => ({ getSessionApi: vi.fn(), loginApi: vi.fn(), logoutApi: vi.fn() }));
vi.mock('@/apis/auth', () => api);
const session = {
  session_id: 'session-a',
  csrf_token: 'csrf',
  expires_at: '2099-01-01T00:00:00Z',
  permissions: [],
  user: { id: 'alice', enabled: true },
} as unknown as AuthSession;
let stop: (() => void) | undefined;
afterEach(() => {
  stop?.();
  stop = undefined;
  useAuthStore.getState().forget('signed-out');
  vi.clearAllMocks();
  clearAllStoredDrafts();
});
async function signedIn() {
  setAuthContext(session.session_id, session.csrf_token);
  api.getSessionApi.mockResolvedValue(session);
  await useAuthStore.getState().refreshSession();
}
it('exposes the sidebar badge and settings revision only for a managing session', async () => {
  const build = { app_version: '0.1.5', app_revision: 'abcde0123456' };
  api.getSessionApi.mockResolvedValueOnce({ ...session, ...build, permissions: ['system.manage'] });
  await useAuthStore.getState().refreshSession();
  const admin = useAuthStore.getState();
  expect(controllerBuild(admin)).toEqual({ badge: 'v0.1.5', detail: 'v0.1.5 · abcde012' });
  expect(controllerBuild({ ...admin, appVersion: 'dev', appRevision: null })?.detail).toBe('dev');
  expect(controllerBuild({ ...admin, permissions: ['profile.view'] })).toBeNull();
  admin.forget('signed-out');
  expect(useAuthStore.getState()).toMatchObject({ appVersion: null, appRevision: null });
});

it('keeps the authenticated outlet and form state during ordinary 403 refresh', async () => {
  await signedIn();
  stop = startAuthSession();
  await useAuthStore.getState().refreshSession();
  let resolve!: (value: AuthSession) => void;
  api.getSessionApi.mockImplementationOnce(
    () =>
      new Promise<AuthSession>((done) => {
        resolve = done;
      }),
  );
  window.dispatchEvent(new Event(AUTH_FORBIDDEN_EVENT));
  expect(useAuthStore.getState().status).toBe('authenticated');
  expect(useAuthStore.getState().user?.id).toBe('alice');
  const pending = useAuthStore.getState().refreshSession();
  // A stronger signal during an existing silent request must still block immediately.
  window.dispatchEvent(new CustomEvent(AUTH_FORBIDDEN_EVENT, { detail: { block: true } }));
  expect(useAuthStore.getState().status).toBe('checking');
  resolve(session);
  await pending;
  expect(useAuthStore.getState().status).toBe('authenticated');
});
it('clears all persisted drafts on logout and expiration', async () => {
  await signedIn();
  writeStoredDraft('alice', null, { config: {}, nodes: [] }, null);
  localStorage.setItem('shion:clash:draft:v1:new', 'old secret');
  useAuthStore.getState().forget('expired');
  expect(sessionStorage.length).toBe(0);
  expect(localStorage.length).toBe(0);
});
it('keeps a valid session visible when silent verification fails', async () => {
  await signedIn();
  api.getSessionApi.mockRejectedValueOnce(new Error('network unavailable'));
  await useAuthStore.getState().refreshSession(false);
  expect(useAuthStore.getState().status).toBe('authenticated');
});

it('cleans other-account drafts even when a blocking refresh has hidden the previous user', async () => {
  await signedIn();
  writeStoredDraft('alice', null, { config: {}, nodes: [] }, null);
  api.getSessionApi.mockResolvedValueOnce({
    ...session,
    session_id: 'session-b',
    user: { ...session.user, id: 'bob' },
  });
  await useAuthStore.getState().refreshSession(true);
  expect(useAuthStore.getState().user?.id).toBe('bob');
  expect(sessionStorage.length).toBe(0);
});

it('clears an expired session when the server returns 401', async () => {
  await signedIn();
  api.getSessionApi.mockRejectedValueOnce(Object.assign(new Error(), { status: 401 }));
  await useAuthStore.getState().refreshSession();
  expect(useAuthStore.getState().status).toBe('anonymous');
  expect(useAuthStore.getState().user).toBeNull();
});
