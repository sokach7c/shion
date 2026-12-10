import { sessionHeaders, withAuthLock } from '@/utils/auth';
import { requestClient } from '@/utils/request';

export type ProfileUpdate = { nickname: string; email: string; phone: string; avatar: string | null };

/** Changes the signed-in account's password. The server then ends all of its sessions. */
export function changePasswordApi(currentPassword: string, password: string) {
  const headers = sessionHeaders();
  return withAuthLock(() =>
    requestClient.put<null>('/profile/password', { current_password: currentPassword, password }, { headers }),
  );
}

/** Updates the signed-in account's own profile fields. */
export function updateProfileApi(data: ProfileUpdate) {
  return requestClient.patch('/profile', data);
}
