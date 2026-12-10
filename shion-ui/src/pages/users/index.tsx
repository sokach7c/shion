import {
  ArrowDownNarrowWideIcon as ArrowDownNarrowWide,
  Layout3ColumnIcon as Columns3,
  Layers01Icon as Layers,
  ListFilterIcon as ListFilter,
  PlusIcon as Plus,
  RotateCwIcon as RotateCw,
  XIcon as X,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import type { User } from '@/apis/auth';
import { ColumnSettings } from '@/components/table/column-settings';
import type { SortDir, SortState } from '@/components/table/data-table';
import { useColumnSettings } from '@/components/table/hooks/use-column-settings';
import type { ActiveFilter } from '@/components/table/table-toolbar';
import { ActiveFilters, TableSearch, toolbarChipClass } from '@/components/table/table-toolbar';
import { ViewTabs } from '@/components/table/view-tabs';
import { ConfirmDialog } from '@/components/ui/alert-dialog';
import { Button, IconButton } from '@/components/ui/button';
import type { MenuEntry } from '@/components/ui/menu';
import { Menu } from '@/components/ui/menu';
import { useToast } from '@/components/ui/toast';
import type { UserRole } from '@/constants/users';
import { roleLabels, statusLabels } from '@/constants/users';
import { useHotkey } from '@/hooks/use-hotkey';
import { PageContainer } from '@/layout/components/page-container';
import { cn } from '@/lib/utils';
import { RoleTag, StatusDot } from '@/pages/users/cells';
import type { BulkResult } from '@/pages/users/queries';
import {
  useDeleteUsers,
  usersKey,
  useSetUserLoginEnabled,
  useSetUsersEnabled,
  useUsersQuery,
} from '@/pages/users/queries';
import type { UserEditing } from '@/pages/users/user-form-dialog';
import { UserFormDialog } from '@/pages/users/user-form-dialog';
import type { UserGroup, UserSortKey, UsersTableStatus } from '@/pages/users/users-table';
import { UsersTable, userColumns } from '@/pages/users/users-table';
import { useAuthStore } from '@/stores/auth';

type RoleTab = 'all' | UserRole;
type GroupKey = 'none' | 'role' | 'status';
type StatusKey = 'enabled' | 'disabled';

interface Filters {
  role: UserRole[];
  status: StatusKey[];
}

const emptyFilters: Filters = { role: [], status: [] };
const roleOrder: UserRole[] = ['admin', 'user'];
const statusOrder: StatusKey[] = ['enabled', 'disabled'];

const sortLabels: Record<UserSortKey, string> = {
  created: '创建时间',
  updated: '更新时间',
  last_login: '最后登录',
  username: '用户名',
  nickname: '昵称',
  role: '角色',
  status: '状态',
};
/** Time columns read newest first by default; the rest A→Z. */
const timeKeys: UserSortKey[] = ['created', 'updated', 'last_login'];
const defaultDir = (key: UserSortKey): SortDir => (timeKeys.includes(key) ? 'desc' : 'asc');
const defaultSort: SortState<UserSortKey> = { key: 'created', dir: 'desc' };

const groupLabels: Record<GroupKey, string> = { none: '无', role: '角色', status: '状态' };

function toggleIn<T>(list: T[], value: T) {
  return list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
}

function statusOf(u: User): StatusKey {
  return u.enabled ? 'enabled' : 'disabled';
}

function timeOf(value: string | null) {
  return value ? Date.parse(value) : Number.NEGATIVE_INFINITY;
}

function compareUsers(a: User, b: User, key: UserSortKey) {
  switch (key) {
    case 'username':
      return a.username.localeCompare(b.username);
    case 'nickname':
      // Blank nicknames go last either way round.
      if (!a.nickname.trim() || !b.nickname.trim()) return Number(!a.nickname.trim()) - Number(!b.nickname.trim());
      return a.nickname.localeCompare(b.nickname, 'zh-CN');
    case 'role':
      return roleOrder.indexOf(a.role) - roleOrder.indexOf(b.role);
    case 'status':
      return statusOrder.indexOf(statusOf(a)) - statusOrder.indexOf(statusOf(b));
    case 'last_login':
      return timeOf(a.last_login_at) - timeOf(b.last_login_at);
    case 'updated':
      return timeOf(a.updated_at) - timeOf(b.updated_at);
    default:
      return timeOf(a.created_at) - timeOf(b.created_at);
  }
}

function readParams(sp: URLSearchParams) {
  const role = sp.get('role');
  const group = sp.get('group') as GroupKey | null;
  const sortKey = sp.get('sort') as UserSortKey | null;
  const dir = sp.get('dir');
  const key = sortKey && sortKey in sortLabels ? sortKey : defaultSort.key;
  return {
    tab: (role === 'admin' || role === 'user' ? role : 'all') as RoleTab,
    group: group && group in groupLabels ? group : 'none',
    sort: { key, dir: dir === 'asc' || dir === 'desc' ? dir : defaultDir(key) } as SortState<UserSortKey>,
    query: sp.get('q') ?? '',
  };
}

/** Summarises a bulk run, e.g. "2 个已停用，1 个失败". */
function bulkSummary(result: BulkResult, verb: string, skipped: number) {
  const parts = [`${result.done.length} 个${verb}`];
  if (skipped) parts.push(`${skipped} 个已跳过`);
  if (result.failed.length) parts.push(`${result.failed.length} 个失败`);
  return parts.join('，');
}

export default function UsersPage() {
  const { toast } = useToast();
  const user = useAuthStore((state) => state.user);
  const usersQuery = useUsersQuery();
  const deleteUsers = useDeleteUsers();
  const setUsersEnabled = useSetUsersEnabled();
  const queryClient = useQueryClient();
  const [toggling, setToggling] = useState<ReadonlySet<string>>(() => new Set());

  const [searchParams, setSearchParams] = useSearchParams();
  const [initial] = useState(() => readParams(searchParams));
  const [tab, setTab] = useState<RoleTab>(initial.tab);
  const [query, setQuery] = useState(initial.query);
  const [sort, setSort] = useState<SortState<UserSortKey>>(initial.sort);
  const [group, setGroup] = useState<GroupKey>(initial.group);
  const [filters, setFilters] = useState<Filters>(emptyFilters);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [activeId, setActiveId] = useState<string | null>(null);
  const navigate = useNavigate();
  const [editing, setEditing] = useState<UserEditing | null>(null);
  // Kept after closing so the dialog text holds still while it animates out.
  const [deleting, setDeleting] = useState<{ users: User[]; skipped: number } | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const fields = useColumnSettings('shion.users.columns', userColumns);
  const searchRef = useRef<HTMLInputElement>(null);

  // Mirror view state into the URL so it survives reloads and can be shared.
  // biome-ignore lint/correctness/useExhaustiveDependencies: state → URL only; reacting to URL changes would overwrite them with stale state.
  useEffect(() => {
    const next = new URLSearchParams(searchParams);
    const set = (k: string, v: string | null) => (v ? next.set(k, v) : next.delete(k));
    set('role', tab === 'all' ? null : tab);
    set('group', group === 'none' ? null : group);
    const isDefault = sort.key === defaultSort.key && sort.dir === defaultSort.dir;
    set('sort', isDefault ? null : sort.key);
    set('dir', isDefault ? null : sort.dir);
    set('q', query.trim() || null);
    if (next.toString() !== searchParams.toString()) setSearchParams(next, { replace: true });
  }, [tab, group, sort, query]);

  const users = usersQuery.data ?? [];
  const counts = {
    all: users.length,
    admin: users.filter((u) => u.role === 'admin').length,
    user: users.filter((u) => u.role === 'user').length,
    disabled: users.filter((u) => !u.enabled).length,
  };

  const activeFilterCount = filters.role.length + filters.status.length;

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = users.filter((u) => {
      if (tab !== 'all' && u.role !== tab) return false;
      if (filters.role.length && !filters.role.includes(u.role)) return false;
      if (filters.status.length && !filters.status.includes(statusOf(u))) return false;
      if (q && !`${u.username} ${u.nickname} ${u.email} ${u.phone}`.toLowerCase().includes(q)) return false;
      return true;
    });
    const dir = sort.dir === 'asc' ? 1 : -1;
    // Ties fall back to the username so the order is stable.
    return list.sort((a, b) => compareUsers(a, b, sort.key) * dir || a.username.localeCompare(b.username));
  }, [users, tab, query, filters, sort]);

  const groups = useMemo<UserGroup[]>(() => {
    if (group === 'none') return [{ key: 'all', label: null, rows }];
    const keys: string[] = group === 'role' ? roleOrder : statusOrder;
    return keys
      .map((key) => {
        const members = rows.filter((u) => (group === 'role' ? u.role : statusOf(u)) === key);
        return {
          key,
          label: group === 'role' ? <RoleTag role={key as UserRole} /> : <StatusDot enabled={key === 'enabled'} />,
          collapsed: collapsed.has(key),
          rows: members,
        };
      })
      .filter((g) => g.rows.length > 0);
  }, [rows, group, collapsed]);

  const flat = groups.flatMap((g) => (g.collapsed ? [] : g.rows));
  const userById = new Map(users.map((u) => [String(u.id), u]));

  const clearNarrowing = () => {
    setQuery('');
    setFilters(emptyFilters);
    setTab('all');
  };

  const moveActive = (delta: 1 | -1) => {
    if (!flat.length) return;
    const base = flat.findIndex((u) => String(u.id) === activeId);
    const next =
      base === -1 ? (delta === 1 ? 0 : flat.length - 1) : Math.max(0, Math.min(flat.length - 1, base + delta));
    setActiveId(String(flat[next].id));
  };

  const create = () => setEditing({ mode: 'create' });
  const edit = (user: User) => setEditing({ mode: 'edit', user });

  // Page hotkeys pause while a dialog is open; it handles its own keys.
  const keys = { enabled: editing === null && !deleteOpen };
  useHotkey('j', () => moveActive(1), keys);
  useHotkey('k', () => moveActive(-1), keys);
  useHotkey(
    'arrowdown',
    (e) => {
      e.preventDefault();
      moveActive(1);
    },
    keys,
  );
  useHotkey(
    'arrowup',
    (e) => {
      e.preventDefault();
      moveActive(-1);
    },
    keys,
  );
  useHotkey(
    'enter',
    (e) => {
      // Enter on a focused control keeps its own meaning.
      if ((e.target as Element | null)?.closest?.('button, a, input, [role="menuitem"], [role="tab"], [role="switch"]'))
        return;
      const user = activeId ? userById.get(activeId) : undefined;
      if (!user || !flat.includes(user)) return;
      e.preventDefault();
      edit(user);
    },
    keys,
  );
  useHotkey(
    'escape',
    () => {
      if (activeId) setActiveId(null);
    },
    { allowInInputs: true, enabled: keys.enabled },
  );
  useHotkey(
    '/',
    (e) => {
      e.preventDefault();
      searchRef.current?.focus();
    },
    keys,
  );

  const onSort = (key: UserSortKey) =>
    setSort((s) => (s.key === key ? { key, dir: s.dir === 'desc' ? 'asc' : 'desc' } : { key, dir: defaultDir(key) }));

  /* ---- enable / disable ------------------------------------------- */

  const setLoginEnabled = useSetUserLoginEnabled();
  const toggleLogin = async (user: User, enabled: boolean) => {
    if (user.role === 'admin' || toggling.has(user.id)) return;
    setToggling((prev) => new Set(prev).add(user.id));
    try {
      await setLoginEnabled.mutateAsync({ user, enabled });
      toast({
        title: enabled ? '密码登录已开启' : '密码登录已关闭',
        description: enabled ? user.username : '密码会话已失效，免密门户链接与会话不受影响。',
      });
    } catch (error) {
      toast({
        tone: 'error',
        title: '密码登录权限修改失败',
        description: error instanceof Error ? error.message : undefined,
      });
    } finally {
      setToggling((prev) => {
        const next = new Set(prev);
        next.delete(user.id);
        return next;
      });
    }
  };
  const toggleEnabled = async (target: User, enabled: boolean) => {
    const id = String(target.id);
    if (target.builtin || toggling.has(id)) return;
    setToggling((prev) => new Set(prev).add(id));
    // Flip the switch right away; the list is refetched once the request settles.
    queryClient.setQueryData<User[]>(usersKey, (prev) =>
      prev?.map((u) => (String(u.id) === id ? { ...u, enabled } : u)),
    );
    try {
      const result = await setUsersEnabled.mutateAsync({ users: [target], enabled });
      if (result.failed.length)
        toast({ tone: 'error', title: enabled ? '启用失败' : '停用失败', description: result.failed[0].message });
      else
        toast({
          title: enabled ? '用户已启用' : '用户已停用',
          description: enabled ? target.username : `${target.username} 的全部会话已失效，免密门户链接已停用`,
        });
    } catch (error) {
      toast({ tone: 'error', title: '状态修改失败', description: error instanceof Error ? error.message : undefined });
    } finally {
      setToggling((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    }
  };

  /* ---- delete ------------------------------------------------------- */

  const confirmDelete = async () => {
    if (!deleting) return;
    const targets = deleting.users;
    const result = await deleteUsers.mutateAsync(targets);
    if (!result.done.length) throw new Error(result.failed[0]?.message ?? '删除失败');
    const deleted = new Set(result.done.map((u) => String(u.id)));
    if (activeId && deleted.has(activeId)) setActiveId(null);
    toast({
      tone: result.failed.length ? 'warning' : 'success',
      title: targets.length === 1 ? '用户已删除' : bulkSummary(result, '已删除', deleting.skipped),
      description: result.failed.length
        ? result.failed[0].message
        : targets.length === 1
          ? targets[0].username
          : undefined,
    });
  };

  const askDelete = (users: User[], skipped = 0) => {
    setDeleting({ users, skipped });
    setDeleteOpen(true);
  };

  /* ---- menus -------------------------------------------------------- */

  const countBadge = (n: number) => (n ? <span className="text-11 text-fg-3 tnum">{n}</span> : undefined);

  const filterEntries: MenuEntry[] = [
    {
      id: 'role',
      label: '角色',
      trailing: countBadge(filters.role.length),
      children: roleOrder.map((r) => ({
        id: `role-${r}`,
        label: roleLabels[r],
        checked: filters.role.includes(r),
        onSelect: () => setFilters((f) => ({ ...f, role: toggleIn(f.role, r) })),
      })),
    },
    {
      id: 'status',
      label: '状态',
      trailing: countBadge(filters.status.length),
      children: statusOrder.map((s) => ({
        id: `status-${s}`,
        label: statusLabels[s],
        checked: filters.status.includes(s),
        onSelect: () => setFilters((f) => ({ ...f, status: toggleIn(f.status, s) })),
      })),
    },
    ...(activeFilterCount
      ? ([
          { type: 'separator' },
          {
            id: 'clear',
            label: '清除筛选',
            icon: <HugeiconsIcon aria-hidden="true" icon={X} strokeWidth={1.5} />,
            onSelect: () => setFilters(emptyFilters),
          },
        ] as MenuEntry[])
      : []),
  ];

  const isTime = timeKeys.includes(sort.key);
  const sortEntries: MenuEntry[] = [
    { type: 'label', label: '排序方式' },
    ...(Object.keys(sortLabels) as UserSortKey[]).map<MenuEntry>((k) => ({
      id: `sort-${k}`,
      label: sortLabels[k],
      checked: sort.key === k,
      onSelect: () => setSort({ key: k, dir: defaultDir(k) }),
    })),
    { type: 'separator' },
    {
      id: 'dir-desc',
      label: isTime ? '最新在前' : '降序',
      checked: sort.dir === 'desc',
      onSelect: () => setSort((s) => ({ ...s, dir: 'desc' })),
    },
    {
      id: 'dir-asc',
      label: isTime ? '最早在前' : '升序',
      checked: sort.dir === 'asc',
      onSelect: () => setSort((s) => ({ ...s, dir: 'asc' })),
    },
  ];

  const groupEntries: MenuEntry[] = [
    { type: 'label', label: '分组方式' },
    ...(Object.keys(groupLabels) as GroupKey[]).map<MenuEntry>((k) => ({
      id: `group-${k}`,
      label: groupLabels[k],
      checked: group === k,
      onSelect: () => setGroup(k),
    })),
  ];

  const activeChips: ActiveFilter[] = [
    ...filters.role.map((r) => ({
      key: `r-${r}`,
      label: (
        <>
          角色 <span className="text-fg">{roleLabels[r]}</span>
        </>
      ),
      clear: () => setFilters((f) => ({ ...f, role: f.role.filter((x) => x !== r) })),
    })),
    ...filters.status.map((s) => ({
      key: `s-${s}`,
      label: (
        <>
          状态 <span className="text-fg">{statusLabels[s]}</span>
        </>
      ),
      clear: () => setFilters((f) => ({ ...f, status: f.status.filter((x) => x !== s) })),
    })),
  ];

  /* ---- table state -------------------------------------------------- */

  let status: UsersTableStatus = { kind: 'ready' };
  if (usersQuery.isPending) status = { kind: 'loading' };
  else if (usersQuery.isError && !usersQuery.data)
    status = {
      kind: 'error',
      message: usersQuery.error.message,
      onRetry: () => void usersQuery.refetch(),
      retrying: usersQuery.isFetching,
    };
  else if (!users.length) status = { kind: 'empty', onCreate: create };
  else if (!rows.length) status = { kind: 'no-match', onClear: clearNarrowing };

  const views = [
    { id: 'all' as const, label: '全部', count: counts.all },
    { id: 'admin' as const, label: roleLabels.admin, count: counts.admin },
    { id: 'user' as const, label: roleLabels.user, count: counts.user },
  ];

  return (
    <>
      <PageContainer
        crumbs={[{ label: '系统管理' }, { label: '用户管理' }]}
        title="用户管理"
        description={
          usersQuery.data ? (
            <>
              <span className="text-fg tnum">{counts.all}</span> 个账号，其中{' '}
              <span className="text-fg tnum">{counts.admin}</span> 个管理员、
              <span className="text-fg tnum">{counts.disabled}</span> 个已停用
            </>
          ) : (
            '管理系统账号、角色与启用状态。'
          )
        }
        actions={() => (
          <Button variant="primary" onClick={create}>
            <HugeiconsIcon aria-hidden="true" icon={Plus} strokeWidth={1.75} />
            <span className="max-sm:sr-only">新增用户</span>
          </Button>
        )}
        tabs={
          <ViewTabs
            label="按角色查看"
            value={tab}
            onChange={(next) => {
              setTab(next);
              setActiveId(null);
            }}
            views={usersQuery.data ? views : views.map(({ count: _, ...v }) => v)}
          />
        }
      >
        {/* Toolbar */}
        <div className="flex h-12 items-center gap-2 px-6">
          <TableSearch
            inputRef={searchRef}
            value={query}
            onChange={setQuery}
            label="搜索用户"
            placeholder="搜索用户名、昵称、邮箱…"
            clearLabel="清除搜索"
          />

          <Menu
            entries={filterEntries}
            width={184}
            trigger={
              <button type="button" className={cn(toolbarChipClass, activeFilterCount && 'bg-selected')}>
                <HugeiconsIcon aria-hidden="true" icon={ListFilter} className="size-3.5 text-fg-3" strokeWidth={1.75} />
                <span className="font-medium text-fg">筛选</span>
                {activeFilterCount > 0 && <span className="text-fg-2 tnum">{activeFilterCount}</span>}
              </button>
            }
          />

          <ActiveFilters filters={activeChips} removeLabel="移除筛选" />

          <Menu
            entries={sortEntries}
            align="end"
            width={184}
            trigger={
              <button type="button" className={toolbarChipClass}>
                <HugeiconsIcon
                  aria-hidden="true"
                  icon={ArrowDownNarrowWide}
                  className="size-3.5 text-fg-3"
                  strokeWidth={1.75}
                />
                <span className="text-fg-3 max-md:hidden">排序</span>
                <span className="font-medium text-fg">{sortLabels[sort.key]}</span>
              </button>
            }
          />
          <Menu
            entries={groupEntries}
            align="end"
            width={160}
            trigger={
              <button type="button" className={toolbarChipClass}>
                <HugeiconsIcon aria-hidden="true" icon={Layers} className="size-3.5 text-fg-3" strokeWidth={1.75} />
                <span className="text-fg-3 max-md:hidden">分组</span>
                <span className="font-medium text-fg">{groupLabels[group]}</span>
              </button>
            }
          />
          <ColumnSettings
            settings={fields}
            trigger={
              <button
                type="button"
                aria-label="字段"
                className={cn(toolbarChipClass, !fields.isDefault && 'bg-selected')}
              >
                <HugeiconsIcon aria-hidden="true" icon={Columns3} className="size-3.5 text-fg-3" strokeWidth={1.75} />
                <span className="font-medium text-fg max-md:hidden">字段</span>
                {fields.hiddenCount > 0 && (
                  <span className="text-fg-2 tnum max-md:hidden">
                    {fields.visible.length}/{userColumns.length}
                  </span>
                )}
              </button>
            }
          />
          <span className="mx-0.5 h-4 w-px bg-line" aria-hidden="true" />
          <IconButton
            label="刷新用户列表"
            title="刷新"
            disabled={usersQuery.isFetching}
            onClick={() => void usersQuery.refetch()}
          >
            <HugeiconsIcon
              aria-hidden="true"
              icon={RotateCw}
              strokeWidth={1.5}
              className={cn(usersQuery.isFetching && !usersQuery.isPending && 'animate-spin')}
            />
          </IconButton>
        </div>

        {usersQuery.isError && usersQuery.data && (
          <p
            role="alert"
            className="mx-6 mb-2 flex items-center gap-2 rounded-control bg-rose-soft px-3 py-1.5 text-12 text-rose"
          >
            <span className="min-w-0 flex-1 truncate">刷新失败：{usersQuery.error.message}</span>
            <button
              type="button"
              className="shrink-0 font-medium underline-offset-2 outline-none hover:underline"
              onClick={() => void usersQuery.refetch()}
            >
              重试
            </button>
          </p>
        )}

        <UsersTable
          groups={groups}
          columns={fields.visible}
          status={status}
          sort={sort}
          onSort={onSort}
          activeId={activeId}
          onActivate={setActiveId}
          onEdit={edit}
          onMonitor={(target) => void navigate(`/user-subscriptions?traffic=${target.id}`)}
          onResetPassword={(user) => setEditing({ mode: 'password', user })}
          onDelete={(user) => askDelete([user])}
          onToggleGroup={(key) =>
            setCollapsed((prev) => {
              const next = new Set(prev);
              if (next.has(key)) next.delete(key);
              else next.add(key);
              return next;
            })
          }
          currentUserId={user?.id}
          onToggleLogin={(user, enabled) => void toggleLogin(user, enabled)}
          onToggleEnabled={(target, enabled) => void toggleEnabled(target, enabled)}
          togglingIds={toggling}
        />
      </PageContainer>

      <UserFormDialog editing={editing} onClose={() => setEditing(null)} />

      <ConfirmDialog
        open={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        onConfirm={confirmDelete}
        tone="danger"
        title={
          deleting?.users.length === 1
            ? `删除用户 ${deleting.users[0].username}？`
            : `删除 ${deleting?.users.length ?? 0} 个用户？`
        }
        description={
          deleting?.users.length === 1
            ? '该用户资料及登录会话将被删除，操作不可撤销。'
            : `这些用户的资料及登录会话将被删除，操作不可撤销。${deleting?.skipped ? '内置管理员已自动排除。' : ''}`
        }
        confirmLabel="删除"
        pendingLabel="删除中…"
        cancelLabel="取消"
      />
    </>
  );
}
