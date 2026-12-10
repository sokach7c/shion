import type { User } from '@/apis/auth';

/** Name shown for a user: nickname when set, otherwise the username. */
export function displayName(user: Pick<User, 'nickname' | 'username'>) {
  return user.nickname.trim() || user.username;
}
