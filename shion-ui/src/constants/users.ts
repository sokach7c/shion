import type { User } from '@/apis/auth';

export type UserRole = User['role'];

export const roleLabels: Record<UserRole, string> = { admin: '管理员', user: '普通用户' };

export const statusLabels = { enabled: '已启用', disabled: '已停用' } as const;
