import type { LoaderFunctionArgs } from 'react-router';
import { data, redirect } from 'react-router';
import type { PermissionRequirement } from '@/constants/permissions';
import { useAuthStore } from '@/stores/auth';
import { consoleBase } from '@/utils/base-path';
import { homePathFor, safeRedirect } from '@/utils/permissions';

/** Error payload thrown by guard loaders and read by the route error boundaries. */
export type GuardError = { reason: 'forbidden' } | { reason: 'unreachable'; message: string };

export type GuardFallback = 'redirect' | 'forbidden';

type SettledSession = ReturnType<typeof useAuthStore.getState>;

/**
 * Resolves once the stored session has been verified (or found missing). A loader never decides on
 * a `checking` state: it waits for the auth store, which stays the only source of truth.
 */
function settledSession(signal: AbortSignal): Promise<SettledSession> {
  const state = useAuthStore.getState();
  if (state.status !== 'checking') return Promise.resolve(state);
  // Starts verification if the app entry has not yet; concurrent calls share one request.
  void state.refreshSession();
  return new Promise((resolve, reject) => {
    const finish = (next: SettledSession) => {
      unsubscribe();
      signal.removeEventListener('abort', abort);
      resolve(next);
    };
    const abort = () => {
      unsubscribe();
      reject(signal.reason);
    };
    const unsubscribe = useAuthStore.subscribe((next) => {
      if (next.status !== 'checking') finish(next);
    });
    signal.addEventListener('abort', abort, { once: true });
    // The status may have settled between the first read and subscribing.
    const latest = useAuthStore.getState();
    if (latest.status !== 'checking') finish(latest);
  });
}

// Loader URLs include the basename; redirect targets are relative to the application root.
function withoutRouterBase(pathname: string) {
  return pathname.slice(consoleBase.length) || '/';
}

function loginRedirect(request: Request) {
  const url = new URL(request.url);
  const here = `${withoutRouterBase(url.pathname)}${url.search}`;
  const back = safeRedirect(here) && here !== '/' ? `?redirect=${encodeURIComponent(here)}` : '';
  const login = '/login';
  return redirect(`${login}${back}`);
}

/** Verified, usable session or a thrown redirect / error response. */
async function requireSession(request: Request) {
  const state = await settledSession(request.signal);
  if (state.status === 'unreachable') {
    throw data<GuardError>(
      { reason: 'unreachable', message: state.error?.message ?? '服务暂时不可用，请稍后重试。' },
      { status: 503 },
    );
  }
  if (state.status === 'setup') throw redirect('/setup');
  if (state.status === 'authenticated' && !state.can()) {
    // Expired locally or disabled: end the session here instead of rendering stale access.
    state.forget('expired');
    throw loginRedirect(request);
  }
  if (state.status !== 'authenticated') throw loginRedirect(request);
  return state;
}

/** Any signed-in account. */
export async function authLoader({ request }: LoaderFunctionArgs) {
  await requireSession(request);
  return null;
}

/**
 * Pages declaring `handle.permission`. `redirect` sends the account to its home page; `forbidden`
 * throws a 403 response rendered by the nearest route error boundary (inside the console layout).
 */
export function permissionLoader(permission: PermissionRequirement, fallback: GuardFallback) {
  return async ({ request }: LoaderFunctionArgs) => {
    const state = await requireSession(request);
    if (state.can(permission)) return null;
    if (fallback === 'redirect') {
      const home = homePathFor(state.permissions);
      if (withoutRouterBase(new URL(request.url).pathname) !== home) throw redirect(home);
    }
    throw data<GuardError>({ reason: 'forbidden' }, { status: 403 });
  };
}

/** The sign-in page is for signed-out visitors; others go straight to where they were headed. */
export async function guestLoader({ request }: LoaderFunctionArgs) {
  const state = await settledSession(request.signal);
  if (state.status === 'setup') throw redirect('/setup');
  if (state.status !== 'authenticated') return null;
  if (!state.can()) {
    state.forget('expired');
    return null;
  }
  const requested = safeRedirect(new URL(request.url).searchParams.get('redirect'));
  throw redirect(requested ?? homePathFor(state.permissions));
}

/** First-boot initialization page: only accessible while the system is uninitialized. */
export async function setupLoader({ request }: LoaderFunctionArgs) {
  const state = await settledSession(request.signal);
  if (state.status === 'unreachable') {
    throw data<GuardError>(
      { reason: 'unreachable', message: state.error?.message ?? '服务暂时不可用，请稍后重试。' },
      { status: 503 },
    );
  }
  if (state.status === 'setup') return null;
  if (state.status === 'authenticated') {
    if (!state.can()) {
      state.forget('expired');
      throw redirect('/login');
    }
    throw redirect(homePathFor(state.permissions));
  }
  throw redirect('/login');
}

/** Send the console root to the account's available home page. */
export async function homeLoader({ request }: LoaderFunctionArgs) {
  const state = await requireSession(request);
  throw redirect(homePathFor(state.permissions));
}
