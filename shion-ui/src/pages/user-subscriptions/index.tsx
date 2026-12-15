import { RotateCwIcon as RotateCw, UserGroupIcon as UserGroup } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import { rotateUserCredentialsApi, setUserPlanEnabledApi, unassignUserPlanApi } from '@/apis/plans';
import { Monogram } from '@/components/display/monogram';
import { ConfirmPopover } from '@/components/feedback/confirm-popover';
import { Notice } from '@/components/feedback/notice';
import { useDataView } from '@/components/table/hooks/use-data-view';
import { useDetailPanel } from '@/components/table/hooks/use-detail-panel';
import { useRowSelection } from '@/components/table/hooks/use-row-selection';
import { useTableHotkeys } from '@/components/table/hooks/use-table-hotkeys';
import { DataViewToolbar, ManagementTable, type TableState } from '@/components/table/management-table';
import { Button, ButtonLink, IconButton } from '@/components/ui/button';
import { toast } from '@/components/ui/toast';
import { useDocumentTitle } from '@/hooks/use-document-title';
import { PageContainer } from '@/layout/components/page-container';
import { cn } from '@/lib/utils';
import { type SubscriberRow, subscriberRow } from '@/pages/user-subscriptions/model';
import { RenewDialog } from '@/pages/user-subscriptions/plans/renew-dialog';
import { UserPlanDialog } from '@/pages/user-subscriptions/plans/user-plan-dialog';
import { UsageDialog, type UserPlanRow } from '@/pages/user-subscriptions/plans/user-plans';
import { PortalLinkDialog } from '@/pages/user-subscriptions/portal-link-dialog';
import { SubscriberPanel } from '@/pages/user-subscriptions/subscriber-panel';
import {
  type SubscriberActions,
  SubscriberRowActions,
  subscriberColumns,
} from '@/pages/user-subscriptions/subscriber-table';
import { SubscriptionDialog } from '@/pages/user-subscriptions/subscription-dialog';
import { UserTrafficDialog } from '@/pages/user-subscriptions/user-traffic-dialog';
import { refreshPlans, usePlans } from '@/services/plans/queries';
import { queryKeys } from '@/services/query-keys';
import { useManagedNodes } from '@/services/xray/queries';
import { confirmDialog } from '@/stores/confirmation';
import { hueOf, initialsOf } from '@/utils/avatar';

type BulkOperation = 'enable' | 'disable' | 'remove';
const bulkLabels: Record<BulkOperation, { button: string; title: string; confirm: string }> = {
  enable: { button: '启用套餐', title: '启用所选用户的套餐？', confirm: '启用' },
  disable: { button: '暂停套餐', title: '暂停所选用户的套餐？', confirm: '暂停' },
  remove: { button: '解绑套餐', title: '解绑所选用户的套餐？', confirm: '解绑' },
};

/**
 * 用户订阅：页头 → 通用工具栏（搜索 / 筛选 / 排序 / 分组 / 字段）→ 用户表格（状态、套餐、授权来源、合计用量、到期），
 * 选中后可批量处理套餐；点击行打开右侧详情（套餐、入站授权与出口、订阅外链、连接凭据），J / K 切换。
 * 用户流量在弹窗中按用户查看，所选用户记在地址参数 traffic 中，可直接分享。
 */
export default function UserSubscriptionsPage() {
  useDocumentTitle('用户订阅');
  const {
    query,
    data: { plans, users, userPlans },
  } = usePlans(30_000);
  const cache = useQueryClient();
  const managed = useManagedNodes(30_000);
  const searchRef = useRef<HTMLInputElement>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [formRevision, reloadForm] = useState(0);
  const [planForUserId, setPlanForUserId] = useState<string | null>(null);
  const [usage, setUsage] = useState<UserPlanRow | null>(null);
  const [linksFor, setLinksFor] = useState<string | null>(null);
  const [portalFor, setPortalFor] = useState<string | null>(null);
  const [renewing, setRenewing] = useState<UserPlanRow | null>(null);
  const [params, setParams] = useSearchParams();
  const trafficFor = params.get('traffic');
  const showTraffic = (uid: string | null) =>
    setParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        if (uid) next.set('traffic', uid);
        else next.delete('traffic');
        return next;
      },
      { replace: true },
    );

  const [refreshing, setRefreshing] = useState(false);
  const refresh = async () => {
    await Promise.all([cache.invalidateQueries({ queryKey: queryKeys.userSubscriptions.all }), refreshPlans()]);
  };
  const { mutateAsync: runAction, isPending: pending } = useMutation({
    mutationFn: async (action: () => Promise<unknown>) => {
      await action();
      await refresh();
    },
  });
  // Failures are toasted by the global mutation handler; callers only wait for settlement.
  const run = async (action: () => Promise<unknown>) => {
    if (!pending) await runAction(action).catch(() => undefined);
  };

  const rows = users.map((user) => {
    const assignment = userPlans.find((item) => item.user_id === user.id);
    return subscriberRow(
      user,
      assignment,
      plans.find((plan) => plan.id === assignment?.plan_id),
    );
  });
  const columns = subscriberColumns(plans);
  const view = useDataView({
    rows,
    columns,
    storageKey: 'shion.user-subscriptions.columns',
    defaultSort: { key: 'user', dir: 'asc' },
    searchText: (row) =>
      `${row.user.username} ${row.user.uuid} ${row.plan?.name ?? ''} ${(row.plan?.inbounds ?? [])
        .map((binding) => managed.options.find((option) => option.key === binding.key)?.tag ?? '')
        .join(' ')}`,
  });
  const planFor = rows.find((row) => row.id === planForUserId);
  const rowIds = view.flat.map((row) => row.id);
  const selection = useRowSelection(rowIds);
  const panel = useDetailPanel(view.flat, (row) => row.id, rows);
  const current = panel.selected;

  const planRow = (row: SubscriberRow): UserPlanRow | null =>
    row.assignment ? { user: row.user, assignment: row.assignment, plan: row.plan } : null;
  const toggle = ({ assignment }: SubscriberRow) =>
    assignment ? run(() => setUserPlanEnabledApi(assignment.id, !assignment.enabled)) : Promise.resolve();
  const unassign = ({ assignment }: SubscriberRow) =>
    assignment ? run(() => unassignUserPlanApi(assignment.id)) : Promise.resolve();

  const rowActions: SubscriberActions = {
    onSubscription: (row) => setLinksFor(row.id),
    onTraffic: (row) => showTraffic(row.id),
    onPortal: (row) => setPortalFor(row.id),
    onPlan: (row) => setPlanForUserId(row.id),
    onRenew: (row) => setRenewing(planRow(row)),
    onUsage: (row) => setUsage(planRow(row)),
    onToggle: (row) => void toggle(row),
    onUnassign: async (row) => {
      const ok = await confirmDialog({
        title: `解除「${row.user.username}」的套餐关联？`,
        description: '撤销套餐授权和旧订阅外链，历史用量保留。',
        confirmText: '解除',
        variant: 'destructive',
      });
      if (ok) await unassign(row);
    },
  };

  const bulk = (operation: BulkOperation) =>
    run(async () => {
      const targets = userPlans.filter(
        (item) =>
          selection.isSelected(item.user_id) && (operation === 'remove' || item.enabled !== (operation === 'enable')),
      );
      if (!targets.length) {
        toast.info('所选用户没有需要变更的套餐');
        return;
      }
      const results = await Promise.allSettled(
        targets.map((item) =>
          operation === 'remove'
            ? unassignUserPlanApi(item.id)
            : setUserPlanEnabledApi(item.id, operation === 'enable'),
        ),
      );
      const succeeded = targets.filter((_, index) => results[index].status === 'fulfilled').map((item) => item.user_id);
      selection.deselect(succeeded);
      const failed = targets.length - succeeded.length;
      const summary = `${bulkLabels[operation].button}成功 ${succeeded.length} 位，失败 ${failed} 位`;
      if (failed) toast.warning(summary);
      else toast.success(summary);
    });
  const selectedWithPlan = selection.selectedIds.filter((uid) => userPlans.some((item) => item.user_id === uid)).length;

  const dialogOpen = !!planFor || !!usage || !!renewing || !!linksFor || !!trafficFor || !!portalFor;
  useTableHotkeys({
    rows: view.flat,
    rowId: (row) => row.id,
    selection,
    activeId,
    setActiveId,
    onOpen: (row) => panel.open(row.id),
    searchRef,
    enabled: !panel.selected && !dialogOpen,
  });

  const loading = query.isPending;
  const loadError = query.error;
  let state: TableState = { kind: 'ready' };
  if (loading) state = { kind: 'loading' };
  else if (loadError && !rows.length)
    state = {
      kind: 'error',
      message: loadError.message,
      onRetry: () => {
        void query.refetch();
      },
    };

  const counts = {
    active: rows.filter((row) => row.status === 'active' || row.status === 'expiring').length,
    expiring: rows.filter((row) => row.status === 'expiring').length,
    unassigned: rows.filter((row) => row.status === 'unassigned').length,
  };
  const shownGrants = view.rows.reduce((sum, row) => sum + (row.assignment ? (row.plan?.inbounds.length ?? 0) : 0), 0);
  const linksRow = linksFor ? rows.find((row) => row.id === linksFor) : undefined;
  const portalUser = portalFor ? users.find((user) => user.id === portalFor) : undefined;

  return (
    <>
      <PageContainer
        title="用户订阅"
        crumbs={[{ label: '代理管理' }, { label: '用户订阅' }]}
        description={
          query.data ? (
            <>
              <span className="text-fg tnum">{users.length}</span> 位用户，
              <span className="text-fg tnum">{counts.active}</span> 位授权生效
              {counts.expiring > 0 && <span className="text-amber">，{counts.expiring} 位 7 天内到期</span>}
              {counts.unassigned > 0 && <>，{counts.unassigned} 位未授权</>}。
            </>
          ) : (
            '管理用户套餐、连接地址、订阅与连接凭据。'
          )
        }
      >
        <DataViewToolbar
          view={view}
          searchRef={searchRef}
          searchLabel="搜索用户订阅"
          searchPlaceholder="搜索用户、UUID、套餐或入站…"
        >
          <IconButton
            label="刷新用户订阅"
            title="刷新"
            disabled={refreshing}
            onClick={() => {
              setRefreshing(true);
              void refresh().finally(() => setRefreshing(false));
            }}
          >
            <HugeiconsIcon
              aria-hidden="true"
              icon={RotateCw}
              strokeWidth={1.5}
              className={cn(refreshing && !loading && 'animate-spin')}
            />
          </IconButton>
        </DataViewToolbar>

        {selection.count > 0 && (
          <div
            role="toolbar"
            aria-label="批量操作"
            className="mx-6 mb-2 flex flex-wrap items-center gap-2 rounded-control bg-accent-soft px-3 py-1.5 text-12 max-md:mx-3"
          >
            <span className="text-fg-2">
              {pending && '处理中… '}已选 <span className="font-medium text-fg tnum">{selection.count}</span> 位用户
              {selectedWithPlan < selection.count && (
                <span className="text-fg-3">（{selectedWithPlan} 位有套餐，仅处理套餐，已用量保留）</span>
              )}
            </span>
            <span className="ml-auto flex flex-wrap items-center gap-1.5">
              {(Object.keys(bulkLabels) as BulkOperation[]).map((operation) =>
                operation === 'remove' ? (
                  <ConfirmPopover
                    key={operation}
                    title={bulkLabels[operation].title}
                    description="仅处理所选用户的套餐，已用量保留。"
                    confirmText={bulkLabels[operation].confirm}
                    variant="destructive"
                    onConfirm={() => bulk(operation)}
                    trigger={
                      <Button size="xs" variant="outline" disabled={pending || selectedWithPlan === 0}>
                        {bulkLabels[operation].button}
                      </Button>
                    }
                  />
                ) : (
                  <Button
                    key={operation}
                    size="xs"
                    variant="outline"
                    disabled={pending || selectedWithPlan === 0}
                    onClick={() => void bulk(operation)}
                  >
                    {bulkLabels[operation].button}
                  </Button>
                ),
              )}
              <Button size="xs" variant="ghost" disabled={pending} onClick={selection.clear}>
                取消选择
              </Button>
            </span>
          </div>
        )}

        {loadError && rows.length > 0 && (
          <Notice
            tone="error"
            className="mx-6 mb-2 max-md:mx-3"
            action={
              <Button
                size="xs"
                variant="outline"
                onClick={() => {
                  void query.refetch();
                }}
              >
                重试
              </Button>
            }
          >
            刷新失败：{loadError.message}
          </Notice>
        )}
        {managed.error && (
          <Notice
            tone="error"
            className="mx-6 mb-2 max-md:mx-3"
            action={
              <Button size="xs" variant="outline" onClick={managed.retry}>
                重试
              </Button>
            }
          >
            服务器入站加载失败，入站名称与连接地址暂不可用：{managed.error.message}
          </Notice>
        )}

        <ManagementTable
          view={view}
          label="用户订阅"
          rowId={(row) => row.id}
          rowLabel={(row) => row.user.username}
          rowMark={(row) => (
            <Monogram
              label={row.user.username}
              initials={initialsOf(row.user.username)}
              hue={hueOf(row.user.username)}
              size={20}
              shape="circle"
            />
          )}
          state={state}
          empty={{
            icon: UserGroup,
            title: '暂无用户',
            description: '请先在用户管理中创建账号，再分配套餐。',
            action: (
              <ButtonLink to="/users" variant="outline">
                前往用户管理
              </ButtonLink>
            ),
          }}
          sourceCount={rows.length}
          onClearNarrowing={view.clearNarrowing}
          activeId={panel.selectedId ?? activeId}
          onActivate={setActiveId}
          onOpen={(row) => panel.open(row.id)}
          selection={selection}
          actions={(row) => (
            <SubscriberRowActions row={row} actions={rowActions} disabled={pending} canAssign={plans.length > 0} />
          )}
          summary={
            <>
              <span className="text-fg">{view.rows.length}</span> 位用户 <span className="text-fg-4">·</span>{' '}
              <span className="text-fg-2">{shownGrants}</span> 个入站授权
            </>
          }
        />
      </PageContainer>

      {current && (
        <SubscriberPanel
          key={current.id}
          row={current}
          index={panel.index}
          total={panel.total}
          onPrev={() => panel.move(-1)}
          onNext={() => panel.move(1)}
          onClose={panel.close}
          options={managed.options}
          pending={pending}
          canAssign={plans.length > 0}
          actions={{
            onPlan: () => setPlanForUserId(current.id),
            onRenew: () => setRenewing(planRow(current)),
            onUsage: () => setUsage(planRow(current)),
            onToggle: () => toggle(current),
            onUnassign: () => unassign(current),
            onSubscription: () => setLinksFor(current.id),
            onTraffic: () => showTraffic(current.id),
            onPortal: () => setPortalFor(current.id),
            onRotate: () => {
              const version = current.user.credential_version;
              return run(async () => {
                await rotateUserCredentialsApi(current.id, version);
                toast.success('凭据轮转已保存，等待授权同步');
              });
            },
          }}
        />
      )}

      {planFor && (
        <UserPlanDialog
          key={`${planFor.id}:${formRevision}`}
          onReload={() => reloadForm(formRevision + 1)}
          user={planFor.user}
          assignment={planFor.assignment}
          plans={plans}
          users={users}
          userPlans={userPlans}
          onClose={() => setPlanForUserId(null)}
        />
      )}
      {linksRow && (
        <SubscriptionDialog
          key={linksRow.id}
          row={linksRow}
          available={linksRow.user.enabled && !!linksRow.plan?.inbounds.length}
          onClose={() => setLinksFor(null)}
        />
      )}
      {portalUser && <PortalLinkDialog key={portalUser.id} user={portalUser} onClose={() => setPortalFor(null)} />}
      {usage && <UsageDialog row={usage} options={managed.options} onClose={() => setUsage(null)} />}
      {trafficFor && query.data && (
        <UserTrafficDialog
          users={users}
          userId={trafficFor}
          onUserChange={showTraffic}
          onClose={() => showTraffic(null)}
        />
      )}
      <RenewDialog target={renewing} onOpenChange={(open) => !open && setRenewing(null)} />
    </>
  );
}
