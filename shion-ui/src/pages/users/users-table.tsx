import {
  Activity01Icon as Activity,
  KeyRoundIcon as KeyRound,
  PencilIcon as Pencil,
  TrashIcon as Trash2,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import type { User } from '@/apis/auth';
import { RowActionButton } from '@/components/table/data-table';
import type { DataColumn } from '@/components/table/hooks/use-data-view';
import { Switch } from '@/components/ui/switch';
import { roleLabels, statusLabels, type UserRole } from '@/constants/users';
import { cn } from '@/lib/utils';
import { BuiltinTag, RoleTag, SelfTag, StatusDot, TextCell, TimeCell } from '@/pages/users/cells';

export type UserColumnId =
  | 'username'
  | 'nickname'
  | 'role'
  | 'status'
  | 'login_enabled'
  | 'email'
  | 'phone'
  | 'last_login'
  | 'created'
  | 'updated';

const roleOrder: UserRole[] = ['admin', 'user'];
const statusOrder = ['enabled', 'disabled'] as const;

const timeOf = (value: string | null) => (value ? Date.parse(value) : null);

function StatusSwitch({
  user,
  pending,
  onToggle,
}: {
  user: User;
  pending: boolean;
  onToggle: (user: User, enabled: boolean) => void;
}) {
  const label = statusLabels[user.enabled ? 'enabled' : 'disabled'];
  const locked = user.builtin;
  return (
    <span
      className="inline-flex items-center gap-2 whitespace-nowrap"
      onClick={(e) => e.stopPropagation()}
      title={user.builtin ? '内置管理员不可停用' : undefined}
    >
      <Switch
        checked={user.enabled}
        onChange={(next) => onToggle(user, next)}
        disabled={locked || pending}
        aria-label={user.builtin ? `${user.username} 为内置管理员，不可停用` : `启用 ${user.username} 账号`}
      />
      <span className={cn(user.enabled ? 'text-fg-2' : 'text-fg-3', pending && 'opacity-60')}>{label}</span>
    </span>
  );
}

export function userColumns({
  currentUserId,
  toggling,
  onToggleEnabled,
  onToggleLogin,
}: {
  currentUserId?: string;
  toggling: ReadonlySet<string>;
  onToggleEnabled: (user: User, enabled: boolean) => void;
  onToggleLogin: (user: User, enabled: boolean) => void;
}): DataColumn<User, UserColumnId>[] {
  return [
    {
      id: 'username',
      label: '用户',
      locked: true,
      width: 240,
      sortValue: (u) => u.username,
      cell: (u) => (
        <span className="flex min-w-0 items-center gap-2">
          <span className="min-w-0 truncate font-medium text-fg">{u.username}</span>
          {u.builtin && <BuiltinTag />}
          {u.id === currentUserId && <SelfTag />}
        </span>
      ),
    },
    {
      id: 'nickname',
      label: '昵称',
      width: 140,
      sortValue: (u) => u.nickname.trim() || null,
      cell: (u) => <TextCell value={u.nickname} />,
    },
    {
      id: 'role',
      label: '角色',
      width: 120,
      title: '管理员可访问全部管理功能',
      sortValue: (u) => roleOrder.indexOf(u.role),
      facet: {
        value: (u) => u.role,
        options: roleOrder.map((role) => ({
          value: role,
          label: roleLabels[role],
          render: <RoleTag role={role} />,
        })),
      },
      cell: (u) => <RoleTag role={u.role} />,
    },
    {
      id: 'status',
      label: '状态',
      width: 110,
      title: '停用后全部会话失效，免密门户链接也不可用',
      sortValue: (u) => statusOrder.indexOf(u.enabled ? 'enabled' : 'disabled'),
      facet: {
        value: (u) => (u.enabled ? 'enabled' : 'disabled'),
        options: statusOrder.map((s) => ({
          value: s,
          label: statusLabels[s],
          render: <StatusDot enabled={s === 'enabled'} />,
        })),
      },
      cell: (u) => <StatusSwitch user={u} pending={toggling.has(String(u.id))} onToggle={onToggleEnabled} />,
    },
    {
      id: 'login_enabled',
      label: '密码登录',
      width: 110,
      title: '关闭仅撤销密码会话，免密门户链接不受影响',
      cell: (u) => (
        <span onClick={(e) => e.stopPropagation()} title={u.role === 'admin' ? '管理员必须允许密码登录' : undefined}>
          <Switch
            checked={u.role === 'admin' || u.login_enabled}
            disabled={u.role === 'admin' || toggling.has(String(u.id))}
            aria-label={`允许 ${u.username} 密码登录`}
            onChange={(value) => onToggleLogin(u, value)}
          />
        </span>
      ),
    },
    {
      id: 'email',
      label: '邮箱',
      cell: (u) => <TextCell value={u.email} />,
    },
    {
      id: 'phone',
      label: '电话',
      width: 150,
      cell: (u) => <TextCell value={u.phone} mono />,
    },
    {
      id: 'last_login',
      label: '最后登录',
      width: 130,
      defaultDir: 'desc',
      sortValue: (u) => timeOf(u.last_login_at),
      cell: (u) => <TimeCell value={u.last_login_at} empty="从未登录" />,
    },
    {
      id: 'created',
      label: '创建时间',
      width: 130,
      defaultDir: 'desc',
      sortValue: (u) => timeOf(u.created_at),
      cell: (u) => <TimeCell value={u.created_at} />,
    },
    {
      id: 'updated',
      label: '更新时间',
      width: 130,
      hidden: true,
      defaultDir: 'desc',
      sortValue: (u) => timeOf(u.updated_at),
      cell: (u) => <TimeCell value={u.updated_at} />,
    },
  ];
}

export function UserRowActions({
  user,
  onMonitor,
  onEdit,
  onResetPassword,
  onDelete,
}: {
  user: User;
  onMonitor: (user: User) => void;
  onEdit: (user: User) => void;
  onResetPassword: (user: User) => void;
  onDelete: (user: User) => void;
}) {
  return (
    <>
      <RowActionButton label={`查看 ${user.username} 的入站流量`} onClick={() => onMonitor(user)}>
        <HugeiconsIcon aria-hidden="true" icon={Activity} strokeWidth={1.5} />
      </RowActionButton>
      <RowActionButton label={`编辑 ${user.username}`} onClick={() => onEdit(user)}>
        <HugeiconsIcon aria-hidden="true" icon={Pencil} strokeWidth={1.5} />
      </RowActionButton>
      <RowActionButton label={`重置 ${user.username} 的密码`} onClick={() => onResetPassword(user)}>
        <HugeiconsIcon aria-hidden="true" icon={KeyRound} strokeWidth={1.5} />
      </RowActionButton>
      <RowActionButton
        label={user.builtin ? '内置管理员不可删除' : `删除 ${user.username}`}
        tone="danger"
        disabled={user.builtin}
        onClick={() => onDelete(user)}
      >
        <HugeiconsIcon aria-hidden="true" icon={Trash2} strokeWidth={1.5} />
      </RowActionButton>
    </>
  );
}
