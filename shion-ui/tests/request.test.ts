import { AxiosError, AxiosHeaders, type InternalAxiosRequestConfig } from 'axios';
import { beforeEach, expect, it, vi } from 'vitest';
import { AUTH_EXPIRED_EVENT, AUTH_FORBIDDEN_EVENT, clearAuthContext, setAuthContext } from '@/utils/auth';
import { requestClient, serializeParams } from '@/utils/request';

beforeEach(() => {
  clearAuthContext();
  setAuthContext('session-a', 'csrf');
});
function rejected(status: number, headers: Record<string, string> = {}) {
  return (config: InternalAxiosRequestConfig) =>
    Promise.reject(
      new AxiosError('failed', '', config, undefined, {
        status,
        statusText: 'failed',
        config,
        headers: new AxiosHeaders(headers),
        data: { msg: 'business error' },
      }),
    );
}
it('sends a nonblocking refresh for business 403', async () => {
  const listener = vi.fn();
  window.addEventListener(AUTH_FORBIDDEN_EVENT, listener);
  await expect(requestClient.get('/test', undefined, { adapter: rejected(403) })).rejects.toThrow('business error');
  expect(listener).toHaveBeenCalledOnce();
  expect((listener.mock.calls[0][0] as CustomEvent).detail?.block).not.toBe(true);
  window.removeEventListener(AUTH_FORBIDDEN_EVENT, listener);
});
it('blocks only when the server signals session change', async () => {
  const listener = vi.fn();
  window.addEventListener(AUTH_FORBIDDEN_EVENT, listener);
  await expect(
    requestClient.get('/test', undefined, { adapter: rejected(403, { 'x-shion-session-changed': '1' }) }),
  ).rejects.toThrow();
  expect((listener.mock.calls[0][0] as CustomEvent).detail).toEqual({ block: true });
  window.removeEventListener(AUTH_FORBIDDEN_EVENT, listener);
});
it('expires a current session on 401 but ignores context-free requests', async () => {
  const listener = vi.fn();
  window.addEventListener(AUTH_EXPIRED_EVENT, listener);
  await expect(requestClient.get('/test', undefined, { adapter: rejected(401) })).rejects.toThrow();
  await expect(
    requestClient.get('/auth/session', undefined, { skipSessionContext: true, adapter: rejected(401) }),
  ).rejects.toThrow();
  expect(listener).toHaveBeenCalledOnce();
  window.removeEventListener(AUTH_EXPIRED_EVENT, listener);
});
it.each([true, false])(
  'rejects a stale response before data or auth events reach the new account (success=%s)',
  async (success) => {
    const listener = vi.fn();
    window.addEventListener(AUTH_EXPIRED_EVENT, listener);
    await expect(
      requestClient.get('/slow', undefined, {
        adapter: async (config) => {
          setAuthContext('session-b', 'new-csrf');
          if (!success) return rejected(401)(config);
          return { config, status: 200, statusText: 'OK', headers: new AxiosHeaders(), data: { data: 'old secret' } };
        },
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(listener).not.toHaveBeenCalled();
    window.removeEventListener(AUTH_EXPIRED_EVENT, listener);
  },
);
it('serializes optional parameters without literal undefined or null values', () => {
  expect(serializeParams({ b: undefined, a: ['x y', 'z'], c: null })).toBe('a=x%20y&a=z&c');
});
