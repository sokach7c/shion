import {
  Activity01Icon as Activity,
  AlertCircleIcon as CircleAlert,
  KeyRoundIcon as KeyRound,
  PencilIcon as Pencil,
  PlusIcon as Plus,
  RotateCwIcon as RotateCw,
  SearchRemoveIcon as SearchRemove,
  TrashIcon as Trash2,
  UserGroupIcon as UsersIcon,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import type { ReactNode } from 'react';
import { Fragment, useEffect, useRef } from 'react';
import type { User } from '@/apis/auth';
import { UserAvatar } from '@/components/display/user-avatar';
import { EmptyState } from '@/components/feedback/notice';
import type { SortState } from '@/components/table/data-table';
import {
  ActiveBar,
  ariaSort,
  GroupToggle,
  gridTableStyle,
  LoadingRows,
  RowActionButton,
  RowActionsCell,
  RowMark,
  rowClass,
  SelectAllCheckbox,
  SelectAvatar,
  SortHeader,
  TableMessageRow,
  tableCell,
} from '@/components/table/data-table';
import type { ColumnSpec } from '@/components/table/hooks/use-column-settings';
import type { RowSelection } from '@/components/table/hooks/use-row-selection';
import { Button } from '@/components/ui/button';
import { Kbd, Keys } from '@/components/ui/kbd';
import { Switch } from '@/components/ui/switch';
import { roleLabels, statusLabels } from '@/constants/users';
import { useScrolled } from '@/hooks/use-scrolled';
import { cn } from '@/lib/utils';
import { BuiltinTag, RoleTag, SelfTag, TextCell, TimeCell } from '@/pages/users/cells';
import { displayName } from '@/utils/user';

export type UserSortKey = 'username' | 'nickname' | 'role' | 'status' | 'last_login' | 'created' | 'updated';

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

/** Every column the table can show. "用户" is pinned first. */
export const userColumns: ColumnSpec<UserColumnId>[] = [
  { id: 'username', label: '用户', locked: true },
  { id: 'nickname', label: '昵称' },
  { id: 'role', label: '角色' },
  { id: 'status', label: '状态' },
  { id: 'login_enabled', label: '密码登录' },
  { id: 'email', label: '邮箱' },
  { id: 'phone', label: '电话' },
  { id: 'last_login', label: '最后登录' },
  { id: 'created', label: '创建时间' },
  { id: 'updated', label: '更新时间', hidden: true },
];

/** Fixed widths in px; "邮箱" has none and takes up the remaining row width. */
const columnWidth: Partial<Record<UserColumnId, number>> = {
  username: 240,
  nickname: 140,
  role: 120,
  status: 110,
  login_enabled: 110,
  phone: 150,
  last_login: 130,
  created: 130,
  updated: 130,
};
const flexMin = 220;

const headerSpec: Record<Exclude<UserColumnId, 'username'>, { sortKey?: UserSortKey; title?: string }> = {
  nickname: { sortKey: 'nickname' },
  role: { sortKey: 'role', title: '管理员可访问全部管理功能' },
  status: { sortKey: 'status', title: '停用后全部会话失效，免密门户链接也不可用' },
  login_enabled: { title: '关闭仅撤销密码会话，免密门户链接不受影响' },
  email: {},
  phone: {},
  last_login: { sortKey: 'last_login' },
  created: { sortKey: 'created' },
  updated: { sortKey: 'updated' },
};

/** Status cell: a switch that enables / disables the account in place. Built-in admins stay enabled. */
function StatusSwitch({
  user,
  pending,
  onToggle,
}: {
  user: User;
  pending: boolean;
  onToggle?: (user: User, enabled: boolean) => void;
}) {
  const label = statusLabels[user.enabled ? 'enabled' : 'disabled'];
  const locked = user.builtin || !onToggle;
  return (
    // Clicks on the switch must not open the row's edit dialog.
    <span
      className="inline-flex items-center gap-2 whitespace-nowrap"
      onClick={(e) => e.stopPropagation()}
      title={user.builtin ? '内置管理员不可停用' : undefined}
    >
      <Switch
        checked={user.enabled}
        onChange={(next) => onToggle?.(user, next)}
        disabled={locked || pending}
        aria-label={user.builtin ? `${user.username} 为内置管理员，不可停用` : `启用 ${user.username} 账号`}
      />
      <span className={cn(user.enabled ? 'text-fg-2' : 'text-fg-3', pending && 'opacity-60')}>{label}</span>
    </span>
  );
}

function BodyCell({
  id,
  user,
  pending,
  onToggleEnabled,
  onToggleLogin,
}: {
  id: UserColumnId;
  user: User;
  pending: boolean;
  onToggleEnabled?: (user: User, enabled: boolean) => void;
  onToggleLogin?: (user: User, enabled: boolean) => void;
}) {
  switch (id) {
    case 'nickname':
      return <TextCell value={user.nickname} />;
    case 'role':
      return <RoleTag role={user.role} />;
    case 'status':
      return <StatusSwitch user={user} pending={pending} onToggle={onToggleEnabled} />;
    case 'login_enabled':
      return (
        <span onClick={(e) => e.stopPropagation()} title={user.role === 'admin' ? '管理员必须允许密码登录' : undefined}>
          <Switch
            checked={user.role === 'admin' || user.login_enabled}
            disabled={user.role === 'admin' || pending || !onToggleLogin}
            aria-label={`允许 ${user.username} 密码登录`}
            onChange={(value) => onToggleLogin?.(user, value)}
          />
        </span>
      );
    case 'email':
      return <TextCell value={user.email} />;
    case 'phone':
      return <TextCell value={user.phone} mono />;
    case 'last_login':
      return <TimeCell value={user.last_login_at} empty="从未登录" />;
    case 'created':
      return <TimeCell value={user.created_at} />;
    case 'updated':
      return <TimeCell value={user.updated_at} />;
    default:
      return null;
  }
}

export interface UserGroup {
  key: string;
  /** Header content. `null` for the implicit single group. */
  label: ReactNode;
  collapsed?: boolean;
  rows: User[];
}

/** What the body shows when there are no rows to list. */
export type UsersTableStatus =
  | { kind: 'ready' }
  | { kind: 'loading' }
  | { kind: 'error'; message: string; onRetry: () => void; retrying: boolean }
  | { kind: 'empty'; onCreate: () => void }
  | { kind: 'no-match'; onClear: () => void };

interface UsersTableProps {
  groups: UserGroup[];
  /** Visible columns in display order, "用户" first. */
  columns: ColumnSpec<UserColumnId>[];
  status: UsersTableStatus;
  sort: SortState<UserSortKey>;
  onSort: (key: UserSortKey) => void;
  activeId: string | null;
  onActivate: (id: string) => void;
  onEdit: (user: User) => void;
  onResetPassword: (user: User) => void;
  onMonitor: (user: User) => void;
  onDelete: (user: User) => void;
  onToggleGroup: (key: string) => void;
  /** Enables or disables an account from the status column. */
  onToggleEnabled?: (user: User, enabled: boolean) => void;
  onToggleLogin?: (user: User, enabled: boolean) => void;
  /** Accounts whose status change is in flight. */
  togglingIds?: ReadonlySet<string>;
  /** Multi-select state; omit to turn off row checkboxes and bulk selection. */
  selection?: Pick<RowSelection, 'active' | 'allSelected' | 'someSelected' | 'isSelected' | 'toggle' | 'toggleAll'>;
  /** The signed-in account, tagged "你". */
  currentUserId?: string;
}

export function UsersTable({
  groups,
  columns,
  status,
  sort,
  onSort,
  activeId,
  onActivate,
  onEdit,
  onResetPassword,
  onMonitor,
  onDelete,
  onToggleGroup,
  onToggleEnabled,
  onToggleLogin,
  togglingIds,
  selection,
  currentUserId,
}: UsersTableProps) {
  const portRef = useRef<HTMLDivElement>(null);
  const { x: scrolledX } = useScrolled(portRef);

  // Keep the active row in view when navigating with the keyboard.
  useEffect(() => {
    if (!activeId) return;
    const row = portRef.current?.querySelector<HTMLElement>(`[data-row-id="${activeId}"]`);
    row?.scrollIntoView({ block: 'nearest' });
  }, [activeId]);

  const all = groups.flatMap((g) => g.rows);
  const shown = all.length;
  const adminsShown = all.filter((u) => u.role === 'admin').length;
  const disabledShown = all.filter((u) => !u.enabled).length;

  const rest = columns.filter((c) => c.id !== 'username');
  const lastId = columns.at(-1)?.id;
  const edge = (id: UserColumnId) => (id === lastId && id !== 'username' ? 'pr-6' : undefined);
  const hasFlex = columns.some((c) => columnWidth[c.id] === undefined);
  const tableStyle = gridTableStyle(
    columns.map((c) => columnWidth[c.id] ?? 0),
    hasFlex ? flexMin : undefined,
  );
  const colSpan = columns.length + 1;
  const groupLead = Math.min(2, columns.length);

  let body: ReactNode;
  if (status.kind === 'loading') {
    body = <LoadingRows columns={columns.length} />;
  } else if (status.kind === 'error') {
    body = (
      <TableMessageRow colSpan={colSpan}>
        <EmptyState
          framed={false}
          tone="danger"
          icon={CircleAlert}
          title="用户列表加载失败"
          description={status.message}
          action={
            <Button variant="outline" disabled={status.retrying} onClick={status.onRetry}>
              <HugeiconsIcon
                aria-hidden="true"
                icon={RotateCw}
                strokeWidth={1.5}
                className={cn(status.retrying && 'animate-spin')}
              />
              {status.retrying ? '重试中…' : '重试'}
            </Button>
          }
        />
      </TableMessageRow>
    );
  } else if (status.kind === 'empty') {
    body = (
      <TableMessageRow colSpan={colSpan}>
        <EmptyState
          framed={false}
          icon={UsersIcon}
          title="还没有用户"
          description="新增账号后，对方即可使用用户名和密码登录控制台。"
          action={
            <Button variant="primary" onClick={status.onCreate}>
              <HugeiconsIcon aria-hidden="true" icon={Plus} strokeWidth={1.75} />
              新增用户
            </Button>
          }
        />
      </TableMessageRow>
    );
  } else if (status.kind === 'no-match') {
    body = (
      <TableMessageRow colSpan={colSpan}>
        <EmptyState
          framed={false}
          icon={SearchRemove}
          title="没有符合条件的用户"
          description="换个关键词，或清除当前的搜索和筛选。"
          action={
            <Button variant="outline" onClick={status.onClear}>
              清除筛选
            </Button>
          }
        />
      </TableMessageRow>
    );
  } else {
    body = groups.map((g) => (
      <Fragment key={g.key}>
        {g.label && (
          <tr className="[--tint:var(--bg-hover)]" data-group="true">
            <th
              scope="rowgroup"
              colSpan={groupLead}
              className={cn(tableCell.body, tableCell.stickyLeft, 'z-[1] text-left font-normal')}
            >
              <GroupToggle
                collapsed={g.collapsed}
                onToggle={() => onToggleGroup(g.key)}
                label={g.label}
                count={g.rows.length}
              />
            </th>
            {columns.length > groupLead && <td colSpan={columns.length - groupLead} className={tableCell.body} />}
            <td className={cn(tableCell.body, 'p-0')} />
          </tr>
        )}
        {!g.collapsed &&
          g.rows.map((u) => {
            const id = String(u.id);
            const active = activeId === id;
            const selected = selection?.isSelected(id) ?? false;
            const name = displayName(u);
            return (
              <tr
                key={id}
                tabIndex={active || (!activeId && g === groups[0] && u === g.rows[0]) ? 0 : -1}
                data-row-id={id}
                data-active={active || undefined}
                data-selected={selected || undefined}
                data-focus-ring="none"
                aria-label={`${u.username}，${roleLabels[u.role]}，${statusLabels[u.enabled ? 'enabled' : 'disabled']}`}
                onFocus={() => onActivate(id)}
                onClick={() => {
                  onActivate(id);
                  onEdit(u);
                }}
                className={rowClass(selected)}
              >
                <th scope="row" className={cn(tableCell.body, tableCell.stickyLeft, 'z-[1] text-left font-normal')}>
                  <ActiveBar />
                  <span className="flex min-w-0 items-center gap-2.5">
                    {selection ? (
                      <SelectAvatar
                        label={`选择 ${u.username}`}
                        avatar={<UserAvatar name={name} src={u.avatar} size={20} />}
                        selected={selected}
                        selectionMode={selection.active}
                        onToggle={(options) => selection.toggle(id, options)}
                      />
                    ) : (
                      <RowMark>
                        <UserAvatar name={name} src={u.avatar} size={20} />
                      </RowMark>
                    )}
                    <span className="min-w-0 truncate font-medium text-fg">{u.username}</span>
                    {u.builtin && <BuiltinTag />}
                    {u.id === currentUserId && <SelfTag />}
                  </span>
                </th>
                {rest.map((c) => (
                  <td key={c.id} className={cn(tableCell.body, edge(c.id))}>
                    <BodyCell
                      id={c.id}
                      user={u}
                      pending={togglingIds?.has(id) ?? false}
                      onToggleEnabled={onToggleEnabled}
                      onToggleLogin={onToggleLogin}
                    />
                  </td>
                ))}
                <RowActionsCell>
                  <RowActionButton label={`查看 ${u.username} 的入站流量`} onClick={() => onMonitor(u)}>
                    <HugeiconsIcon aria-hidden="true" icon={Activity} strokeWidth={1.5} />
                  </RowActionButton>
                  <RowActionButton label={`编辑 ${u.username}`} onClick={() => onEdit(u)}>
                    <HugeiconsIcon aria-hidden="true" icon={Pencil} strokeWidth={1.5} />
                  </RowActionButton>
                  <RowActionButton label={`重置 ${u.username} 的密码`} onClick={() => onResetPassword(u)}>
                    <HugeiconsIcon aria-hidden="true" icon={KeyRound} strokeWidth={1.5} />
                  </RowActionButton>
                  <RowActionButton
                    label={u.builtin ? '内置管理员不可删除' : `删除 ${u.username}`}
                    tone="danger"
                    disabled={u.builtin}
                    onClick={() => onDelete(u)}
                  >
                    <HugeiconsIcon aria-hidden="true" icon={Trash2} strokeWidth={1.5} />
                  </RowActionButton>
                </RowActionsCell>
              </tr>
            );
          })}
      </Fragment>
    ));
  }

  const hints = (
    <span className="flex items-center gap-1.5 whitespace-nowrap">
      <Keys variant="flat" keys={['J', 'K']} />
      移动
      <Kbd variant="flat" className="ml-1.5">
        ↵
      </Kbd>
      编辑
      <span className="hidden items-center gap-1.5 @min-[1100px]:inline-flex">
        {selection && (
          <>
            <Kbd variant="flat" className="ml-1.5">
              X
            </Kbd>
            选择
          </>
        )}
        <Kbd variant="flat" className="ml-1.5">
          /
        </Kbd>
        搜索
      </span>
    </span>
  );

  return (
    <div className="relative min-h-0 flex-1">
      <div
        ref={portRef}
        data-scrolled-x={scrolledX}
        className="data-grid group/grid absolute inset-0 overflow-auto overscroll-x-contain"
      >
        <table
          className="data-grid-table border-separate border-spacing-0 text-13"
          style={tableStyle}
          aria-busy={status.kind === 'loading' || undefined}
        >
          <caption className="sr-only">用户列表</caption>
          <colgroup>
            {columns.map((c) => (
              <col key={c.id} style={columnWidth[c.id] ? { width: columnWidth[c.id] } : undefined} />
            ))}
            <col style={{ width: 0 }} />
          </colgroup>
          <thead>
            <tr className="group/head [--tint:transparent]">
              <th
                scope="col"
                aria-sort={ariaSort(sort, 'username')}
                className={cn(tableCell.head, tableCell.stickyLeft, 'z-[3]')}
              >
                <span className="flex items-center gap-2.5">
                  {selection ? (
                    <SelectAllCheckbox
                      label="选择全部用户"
                      disabled={shown === 0}
                      allSelected={selection.allSelected}
                      someSelected={selection.someSelected}
                      selectionMode={selection.active}
                      onToggle={selection.toggleAll}
                    />
                  ) : (
                    <RowMark />
                  )}
                  <SortHeader label="用户" sortKey="username" sort={sort} onSort={onSort} />
                </span>
              </th>
              {rest.map((c) => {
                const spec = headerSpec[c.id as Exclude<UserColumnId, 'username'>];
                return (
                  <th
                    key={c.id}
                    scope="col"
                    aria-sort={ariaSort(sort, spec.sortKey)}
                    className={cn(tableCell.head, edge(c.id))}
                  >
                    <SortHeader label={c.label} title={spec.title} sortKey={spec.sortKey} sort={sort} onSort={onSort} />
                  </th>
                );
              })}
              <th className="sticky top-0 right-0 z-[3] w-0 p-0" />
            </tr>
          </thead>
          <tbody>{body}</tbody>
          <tfoot>
            <tr className="[--tint:transparent]">
              <th
                scope="row"
                colSpan={Math.min(2, columns.length)}
                className={cn(tableCell.foot, tableCell.stickyLeft, 'z-[3] text-left font-normal')}
              >
                <span className="whitespace-nowrap tnum">
                  <span className="text-fg">{shown}</span> 个用户 <span className="text-fg-4">·</span>{' '}
                  <span className="text-fg-2">{adminsShown}</span> 个管理员 <span className="text-fg-4">·</span>{' '}
                  <span className="text-fg-2">{disabledShown}</span> 个已停用
                </span>
              </th>
              {columns.length > 2 && (
                <td colSpan={columns.length - 2} className={cn(tableCell.foot, 'pr-6 text-right')}>
                  <span className="hidden justify-end @min-[720px]:flex">{hints}</span>
                </td>
              )}
              <td className="sticky right-0 bottom-0 z-[2] w-0 p-0" />
            </tr>
          </tfoot>
        </table>
      </div>
    </div>
  );
}
