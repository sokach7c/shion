import type { User } from '@/apis/auth';
import { requestClient } from '@/utils/request';

/** Editable fields shared by create and update. */
export type UserFields = Pick<User, 'role' | 'enabled' | 'login_enabled' | 'nickname' | 'avatar' | 'email' | 'phone'>;

export type UserCreate = UserFields & { username: string; password: string };

export function listUsersApi(signal?: AbortSignal) {
  return requestClient.get<User[]>('/users', undefined, { signal });
}

export function createUserApi(data: UserCreate) {
  return requestClient.post<User>('/users', data);
}

/** Partial updates are allowed; omitted fields keep their value. */
export function updateUserApi(id: string, data: Partial<UserFields>) {
  return requestClient.patch<User>(`/users/${id}`, data);
}

export function resetPasswordApi(id: string, password: string) {
  return requestClient.put<null>(`/users/${id}/password`, { password });
}

export function deleteUserApi(id: string) {
  return requestClient.del<null>(`/users/${id}`);
}

export function getUserPortalLinkApi(id: string, rotate: boolean) {
  return requestClient.post<{ url: string }>(`/users/${id}/portal-link${rotate ? '/rotate' : ''}`);
}
