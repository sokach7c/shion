import type { Dto } from '@/apis/dto';
import type { Permission } from '@/constants/permissions';
import { sessionHeaders, withAuthLock } from '@/utils/auth';
import { requestClient } from '@/utils/request';

export type User = {
  id: string;
  uuid: string;
  username: string;
  role: 'admin' | 'user';
  enabled: boolean;
  login_enabled: boolean;
  builtin: boolean;
  created_at: string;
  updated_at: string;
  last_login_at: string | null;
  nickname: string;
  avatar: string | null;
  email: string;
  phone: string;
};

export type LoginRequest = {
  username: string;
  password: string;
  turnstile_token?: string;
};

export type AuthSession = Pick<Dto<'SessionRecord'>, 'app_version' | 'app_revision'> & {
  session_id: string;
  csrf_token: string;
  expires_at: string;
  user: User;
  permissions: Permission[];
};

export function loginApi(data: LoginRequest) {
  return withAuthLock(() => requestClient.post<AuthSession>('/auth/login', data, { skipSessionContext: true }));
}

export function logoutApi() {
  const headers = sessionHeaders();
  return withAuthLock(() => requestClient.post<null>('/auth/logout', undefined, { headers }));
}

export function getSessionApi(signal?: AbortSignal) {
  return requestClient.get<AuthSession>('/auth/session', undefined, { signal, skipSessionContext: true });
}

export type LoginOptions = Dto<'LoginOptions'>;

export function getLoginOptionsApi(signal?: AbortSignal) {
  return requestClient.get<LoginOptions>('/auth/login-options', undefined, { signal, skipSessionContext: true });
}
