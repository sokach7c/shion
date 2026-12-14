import { PlusIcon as Plus, RotateCwIcon as RotateCw, UserGroupIcon as UsersIcon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import type { User } from '@/apis/auth';
import { UserAvatar } from '@/components/display/user-avatar';
import { Notice } from '@/components/feedback/notice';
import { useDataView } from '@/components/table/hooks/use-data-view';
import { useTableHotkeys } from '@/components/table/hooks/use-table-hotkeys';
import { DataViewToolbar, ManagementTable, type TableState } from '@/components/table/management-table';
import { ViewTabs } from '@/components/table/view-tabs';
import { Button, IconButton } from '@/components/ui/button';
import { useToast } from '@/components/ui/toast';
import type { UserRole } from '@/constants/users';
import { roleLabels } from '@/constants/users';
import { PageContainer } from '@/layout/components/page-container';
import { cn } from '@/lib/utils';
import {
  useDeleteUsers,
  usersKey,
  useSetUserLoginEnabled,
  useSetUsersEnabled,
  useUsersQuery,
} from '@/pages/users/queries';
import type { UserEditing } from '@/pages/users/user-form-dialog';
import { UserFormDialog } from '@/pages/users/user-form-dialog';
import { UserRowActions, userColumns } from '@/pages/users/users-table';
import { useAuthStore } from '@/stores/auth';
import { confirmDialog } from '@/stores/confirmation';
import { displayName } from '@/utils/user';

type RoleTab = 'all' | UserRole;

export default function UsersPage() {
  const { toast } = useToast();
  const currentUser = useAuthStore((state) => state.user);
  const usersQuery = useUsersQuery();
  const deleteUsers = useDeleteUsers();
  const setUsersEnabled = useSetUsersEnabled();
  const setLoginEnabled = useSetUserLoginEnabled();
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  const [tab, setTab] = useState<RoleTab>('all');
  const [toggling, setToggling] = useState<ReadonlySet<string>>(() => new Set());
  const [activeId, setActiveId] = useState<string | null>(null);
  const [editing, setEditing] = useState<UserEditing | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const users = usersQuery.data ?? [];
  const counts = {
    all: users.length,
    admin: users.filter((u) => u.role === 'admin').length,
    user: users.filter((u) => u.role === 'user').length,
    disabled: users.filter((u) => !u.enabled).length,
  };

  const tabUsers = tab === 'all' ? users : users.filter((u) => u.role === tab);

  const toggleLogin = async (target: User, enabled: boolean) => {
    if (target.role === 'admin' || toggling.has(target.id)) return;
    setToggling((prev) => new Set(prev).add(target.id));
    try {
      await setLoginEnabled.mutateAsync({ user: target, enabled });
      toast({
        title: enabled ? '密码登录已开启' : '密码登录已关闭',
        description: enabled ? target.username : '密码会话已失效，免密门户链接与会话不受影响。',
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
        next.delete(target.id);
        return next;
      });
    }
  };

  const toggleEnabled = async (target: User, enabled: boolean) => {
    const id = String(target.id);
    if (target.builtin || toggling.has(id)) return;
    setToggling((prev) => new Set(prev).add(id));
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

  const removeUser = async (target: User) => {
    const ok = await confirmDialog({
      title: `删除用户 ${target.username}？`,
      description: '该用户资料及登录会话将被删除，操作不可撤销。',
      confirmText: '删除',
      variant: 'destructive',
    });
    if (!ok) return;
    try {
      const result = await deleteUsers.mutateAsync([target]);
      if (!result.done.length) throw new Error(result.failed[0]?.message ?? '删除失败');
      if (activeId === String(target.id)) setActiveId(null);
      toast({ title: '用户已删除', description: target.username });
    } catch (error) {
      toast({ tone: 'error', title: '删除失败', description: error instanceof Error ? error.message : undefined });
    }
  };

  const columns = userColumns({
    currentUserId: currentUser?.id,
    toggling,
    onToggleEnabled: (target, enabled) => void toggleEnabled(target, enabled),
    onToggleLogin: (target, enabled) => void toggleLogin(target, enabled),
  });

  const view = useDataView({
    rows: tabUsers,
    columns,
    storageKey: 'shion.users.columns',
    defaultSort: { key: 'created', dir: 'desc' },
    searchText: (u) => `${u.username} ${u.nickname} ${u.email} ${u.phone}`,
  });

  const create = () => setEditing({ mode: 'create' });
  const edit = (target: User) => setEditing({ mode: 'edit', user: target });

  useTableHotkeys({
    rows: view.flat,
    rowId: (u) => String(u.id),
    activeId,
    setActiveId,
    onOpen: edit,
    searchRef,
    enabled: editing === null,
  });

  let state: TableState = { kind: 'ready' };
  if (usersQuery.isPending) state = { kind: 'loading' };
  else if (usersQuery.isError && !usersQuery.data)
    state = {
      kind: 'error',
      message: usersQuery.error.message,
      onRetry: () => void usersQuery.refetch(),
      retrying: usersQuery.isFetching,
    };

  const views = [
    { id: 'all' as const, label: '全部', count: counts.all },
    { id: 'admin' as const, label: roleLabels.admin, count: counts.admin },
    { id: 'user' as const, label: roleLabels.user, count: counts.user },
  ];

  const shownAdmins = view.rows.filter((u) => u.role === 'admin').length;
  const shownDisabled = view.rows.filter((u) => !u.enabled).length;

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
        <DataViewToolbar
          view={view}
          searchRef={searchRef}
          searchLabel="搜索用户"
          searchPlaceholder="搜索用户名、昵称、邮箱…"
        >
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
        </DataViewToolbar>

        {usersQuery.isError && usersQuery.data && (
          <Notice
            tone="error"
            className="mx-6 mb-2 max-md:mx-3"
            action={
              <Button size="xs" variant="outline" onClick={() => void usersQuery.refetch()}>
                重试
              </Button>
            }
          >
            刷新失败：{usersQuery.error.message}
          </Notice>
        )}

        <ManagementTable
          view={view}
          label="用户列表"
          rowId={(u) => String(u.id)}
          rowLabel={(u) => u.username}
          rowMark={(u) => <UserAvatar name={displayName(u)} src={u.avatar} size={20} />}
          state={state}
          empty={{
            icon: UsersIcon,
            title: '还没有用户',
            description: '新增账号后，对方即可使用用户名和密码登录控制台。',
            action: (
              <Button variant="primary" onClick={create}>
                <HugeiconsIcon aria-hidden="true" icon={Plus} strokeWidth={1.75} />
                新增用户
              </Button>
            ),
          }}
          sourceCount={tabUsers.length}
          onClearNarrowing={() => {
            setTab('all');
            view.clearNarrowing();
          }}
          activeId={activeId}
          onActivate={setActiveId}
          onOpen={edit}
          actions={(u) => (
            <UserRowActions
              user={u}
              onMonitor={(target) => void navigate(`/user-subscriptions?traffic=${target.id}`)}
              onEdit={edit}
              onResetPassword={(target) => setEditing({ mode: 'password', user: target })}
              onDelete={(target) => void removeUser(target)}
            />
          )}
          summary={
            <>
              <span className="text-fg">{view.rows.length}</span> 个用户 <span className="text-fg-4">·</span>{' '}
              <span className="text-fg-2">{shownAdmins}</span> 个管理员 <span className="text-fg-4">·</span>{' '}
              <span className="text-fg-2">{shownDisabled}</span> 个已停用
            </>
          }
        />
      </PageContainer>

      <UserFormDialog editing={editing} onClose={() => setEditing(null)} />
    </>
  );
}
