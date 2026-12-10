import { PERMISSIONS, type Permission, type PermissionRequirement } from '@/constants/permissions';

export function hasPermission(granted: readonly Permission[], required: PermissionRequirement | undefined) {
  if (!required) return true;
  const list: readonly Permission[] = typeof required === 'string' ? [required] : required;
  return list.every((p) => granted.includes(p));
}

/** Where an account lands after signing in, or when a page is off limits. */
export function homePathFor(granted: readonly Permission[]) {
  if (hasPermission(granted, PERMISSIONS.systemManage)) return '/dashboard';
  if (hasPermission(granted, PERMISSIONS.usersManage)) return '/users';
  if (hasPermission(granted, PERMISSIONS.profileView)) return '/my-subscription';
  return '/403';
}

/** Accepts only in-app paths, so a crafted `redirect` can't send people elsewhere. */
export function safeRedirect(value: string | null | undefined) {
  if (!value?.startsWith('/') || value.startsWith('//') || value.startsWith('/login')) return null;
  if (value.includes('\\') || Array.from(value).some((char) => char.charCodeAt(0) < 32)) return null;
  return value;
}
