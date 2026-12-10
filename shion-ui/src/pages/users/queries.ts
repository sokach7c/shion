import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { User } from '@/apis/auth';
import { deleteUserApi as deleteUser, listUsersApi as listUsers, updateUserApi as updateUser } from '@/apis/users';
import { queryKeys } from '@/services/query-keys';
import { useAuthStore } from '@/stores/auth';

export const usersKey = queryKeys.users;

export function useUsersQuery() {
  return useQuery({ queryKey: usersKey, queryFn: ({ signal }) => listUsers(signal) });
}

export interface BulkResult {
  done: User[];
  failed: { user: User; message: string }[];
}

async function settle(users: User[], run: (user: User) => Promise<unknown>): Promise<BulkResult> {
  const results = await Promise.allSettled(users.map(run));
  const result: BulkResult = { done: [], failed: [] };
  results.forEach((r, i) => {
    if (r.status === 'fulfilled') result.done.push(users[i]);
    else
      result.failed.push({ user: users[i], message: r.reason instanceof Error ? r.reason.message : String(r.reason) });
  });
  return result;
}

function refreshAffectedSession(result: BulkResult) {
  const auth = useAuthStore.getState();
  if (auth.user && result.done.some((user) => user.id === auth.user?.id)) void auth.refreshSession(true);
}

/** Enables or disables several users; failures are reported per user. */
export function useSetUsersEnabled() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ users, enabled }: { users: User[]; enabled: boolean }) =>
      settle(users, (u) => updateUser(u.id, { enabled })),
    onSuccess: refreshAffectedSession,
    onSettled: () => client.invalidateQueries({ queryKey: usersKey }),
  });
}

/** Deletes several users; failures are reported per user. */
export function useDeleteUsers() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (users: User[]) => settle(users, (u) => deleteUser(u.id)),
    onSuccess: refreshAffectedSession,
    onSettled: () => client.invalidateQueries({ queryKey: usersKey }),
  });
}

export function useSetUserLoginEnabled() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ user, enabled }: { user: User; enabled: boolean }) =>
      updateUser(user.id, { login_enabled: enabled }),
    onSuccess: (user) => {
      if (useAuthStore.getState().user?.id === user.id) void useAuthStore.getState().refreshSession(true);
    },
    onSettled: () => client.invalidateQueries({ queryKey: usersKey }),
  });
}
