/**
 * Permission names, mirrored from the API (`shion-api/app/core/permissions.py`).
 * The server sends the signed-in account's list with the session and checks
 * the same names on every request; the UI uses them to hide what can't be used.
 */
export const PERMISSIONS = {
  /** Enter the management console (the main console app). */
  console: 'console',
  /** List, create, edit and delete accounts; reset passwords. */
  usersManage: 'users.manage',
  /** System settings, assets, audit and scheduled tasks. */
  systemManage: 'system.manage',
  /** Manage personal profile and read own notifications. */
  profileView: 'profile.view',
  subscriptionView: 'subscription.view',
} as const;

export type Permission = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];

/** One permission, or several that must all be granted. */
export type PermissionRequirement = Permission | readonly Permission[];
