import { PackageIcon as Package, PlusIcon as Plus } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useState } from 'react';
import { LoadingText } from '@/components/feedback/loading';
import { EmptyState, Notice } from '@/components/feedback/notice';
import { SelectMenu } from '@/components/form/controls';
import { TableSearch } from '@/components/table/table-toolbar';
import { Button } from '@/components/ui/button';
import { SegmentFilter } from '@/components/ui/segmented';
import { toast } from '@/components/ui/toast';
import { useDocumentTitle } from '@/hooks/use-document-title';
import { PageContainer } from '@/layout/components/page-container';
import { queryClient } from '@/lib/query-client';
import { type PlanCardActions, PlanCards } from '@/pages/plans/plan-cards';
import { PlanDialog } from '@/pages/plans/plan-dialog';
import { PlanInboundsSheet } from '@/pages/plans/plan-inbounds-sheet';
import type { ProxyPlan } from '@/services/plans/model';
import { plansQuery as plansQueryOptions, planActions as planWrites, usePlans } from '@/services/plans/queries';
import { useManagedNodes } from '@/services/xray/queries';
import { useXrayStore } from '@/services/xray/store';
import { confirmDialog } from '@/stores/confirmation';
import { errorMessage } from '@/utils/errors';

type Sheet = { type: 'plan'; plan?: ProxyPlan } | { type: 'inbounds'; plan: ProxyPlan };
const ALL_GROUPS = '__all';
const UNGROUPED = '__none';
export default function PlansPage() {
  useDocumentTitle('套餐管理');
  const {
    query: plansQuery,
    data: { plans, userPlans, authorizations },
  } = usePlans(30_000);
  const managed = useManagedNodes(30_000);
  const warnings = new Map<string, string>();
  const drafts = useXrayStore((s) => s.drafts);
  const options = managed.entries.map(({ option, state }) => {
    const authorization = authorizations[option.serverId];
    const fresh = authorization?.fresh;
    if (fresh && authorization) {
      const issues = [
        authorization.client_traffic_sample_error && '网卡采样失败，流量统计可能不完整',
        authorization.source_geoip_pending && '正在等待 GeoIP 数据或分类',
      ].filter(Boolean);
      if (issues.length) warnings.set(option.serverId, `${option.serverName}：${issues.join('，')}`);
    }
    const acknowledged =
      fresh && authorization?.applied_revision === authorization?.revision && authorization?.keys?.includes(option.key);
    const syncReason = authorization?.error
      ? `授权阻塞 · ${authorization.error}`
      : !option.enabled
        ? '入站已停用'
        : drafts[option.serverId] || state.latest > (state.publication?.version ?? 0)
          ? '草稿未发布'
          : state.runtime && !state.runtime.running
            ? 'Xray 未运行'
            : undefined;
    return {
      ...option,
      syncReason,
      sync:
        !option.serverEnabled || option.online === false || authorization?.error
          ? ('blocked' as const)
          : !syncReason && acknowledged && option.sync === 'applied'
            ? ('applied' as const)
            : ('pending' as const),
    };
  });
  const failed = (error: unknown) => toast.error(errorMessage(error, '操作失败'));
  const [query, setQuery] = useState('');
  const [groupFilter, setGroupFilter] = useState(ALL_GROUPS);
  const [revision, setRevision] = useState(0);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  function reload() {
    const latest = queryClient.getQueryData(plansQueryOptions.queryKey);
    if (sheet?.plan && !latest?.plans.some((plan) => plan.id === sheet.plan?.id)) {
      toast.error('套餐已删除');
      setSheet(null);
      return;
    }
    setRevision((previous) => previous + 1);
  }
  /** 推荐切换请求进行中的套餐 → 目标状态。 */
  const [favoritePending, setFavoritePending] = useState<Record<string, boolean>>({});
  const userCounts = Object.fromEntries(plans.map((p) => [p.id, userPlans.filter((a) => a.plan_id === p.id).length]));
  // Plan grid: search and group filter.
  const groups = [...new Set(plans.map((plan) => plan.group_name))].sort((a, b) =>
    a === '' ? 1 : b === '' ? -1 : a.localeCompare(b, 'zh-CN'),
  );
  const groupOptions = [
    { value: ALL_GROUPS, label: '全部' },
    ...groups.map((group) => ({ value: group || UNGROUPED, label: group || '未分组' })),
  ];
  const activeGroup =
    groupFilter === ALL_GROUPS || groups.includes(groupFilter === UNGROUPED ? '' : groupFilter)
      ? groupFilter
      : ALL_GROUPS;
  const needle = query.trim().toLowerCase();
  const visiblePlans = plans.filter(
    (plan) =>
      (activeGroup === ALL_GROUPS || plan.group_name === (activeGroup === UNGROUPED ? '' : activeGroup)) &&
      (!needle || `${plan.name} ${plan.description} ${plan.group_name}`.toLowerCase().includes(needle)),
  );

  const planActions: PlanCardActions = {
    onEdit: (plan) => setSheet({ type: 'plan', plan }),
    onInbounds: (plan) => setSheet({ type: 'inbounds', plan }),
    onFavorite: (plan) => {
      if (plan.id in favoritePending) return;
      // 先在界面上切换推荐状态并播放过渡，服务端确认（含 expected_updated_at 冲突检查）后以刷新结果为准，失败则还原。
      setFavoritePending((current) => ({ ...current, [plan.id]: !plan.is_favorite }));
      void planWrites
        .patchPlan(plan.id, { is_favorite: !plan.is_favorite }, plan.updated_at)
        .catch(failed)
        .finally(() =>
          setFavoritePending((current) => {
            const next = { ...current };
            delete next[plan.id];
            return next;
          }),
        );
    },
    onDelete: async (plan) => {
      const count = userCounts[plan.id] ?? 0;
      if (count) {
        toast.error('无法删除套餐', {
          description: `仍有 ${count} 位用户使用「${plan.name}」，请先解绑或更换这些用户的套餐。`,
        });
        return;
      }
      const ok = await confirmDialog({
        title: `删除套餐「${plan.name}」？`,
        description: '将永久删除套餐及入站关联，不可恢复。',
        confirmText: '删除',
        variant: 'destructive',
      });
      if (!ok) return;
      try {
        await planWrites.removePlan(plan.id);
        toast.success(`已删除 ${plan.name}`);
      } catch (error) {
        failed(error);
      }
    },
  };

  const createPlan = () => setSheet({ type: 'plan' });
  return (
    <>
      <PageContainer
        title="套餐管理"
        description="配置套餐入站、额度与限速。用户授权在用户订阅中管理。"
        crumbs={[{ label: '代理管理' }, { label: '套餐管理' }]}
        actions={() => (
          <Button variant="primary" onClick={createPlan}>
            新增套餐
          </Button>
        )}
      >
        {Array.from(warnings, ([id, message]) => (
          <Notice key={id} tone="warn">
            {message}
          </Notice>
        ))}
        {(plansQuery.isPending || managed.loading) && <LoadingText>正在加载套餐…</LoadingText>}
        {(plansQuery.error || managed.error) && (
          <Notice
            tone="error"
            action={
              <Button
                onClick={() => {
                  void plansQuery.refetch();
                  managed.retry();
                }}
              >
                重试
              </Button>
            }
          >
            {plansQuery.error?.message || managed.error?.message}
          </Notice>
        )}
        <div className="flex h-12 items-center gap-2 px-6 max-md:px-3">
          <TableSearch
            value={query}
            onChange={setQuery}
            label="搜索套餐"
            placeholder="搜索名称、描述或分组…"
            clearLabel="清除搜索"
          />
          {groups.length > 1 && (
            <>
              <SelectMenu
                className="max-w-36 md:hidden"
                ariaLabel="按分组筛选"
                options={groupOptions}
                value={activeGroup}
                onChange={setGroupFilter}
              />
              <SegmentFilter
                label="按分组筛选"
                value={activeGroup}
                onChange={setGroupFilter}
                className="max-md:hidden"
                options={groupOptions}
              />{' '}
            </>
          )}
          <span className="ml-auto min-w-0 truncate text-12 text-fg-3 tnum" aria-live="polite">
            {visiblePlans.length === plans.length
              ? `${plans.length} 个套餐`
              : `${visiblePlans.length} / ${plans.length} 个套餐`}
          </span>
        </div>
        <div className="flex-1 px-6 pt-3 pb-12 max-md:px-3">
          {visiblePlans.length ? (
            <PlanCards
              plans={visiblePlans}
              userCounts={userCounts}
              options={options}
              actions={planActions}
              favoritePending={favoritePending}
              onCreate={createPlan}
            />
          ) : plans.length ? (
            <EmptyState
              icon={Package}
              title="没有匹配的套餐"
              description="换个关键词，或切换到其他分组。"
              action={
                <Button
                  variant="outline"
                  onClick={() => {
                    setQuery('');
                    setGroupFilter(ALL_GROUPS);
                  }}
                >
                  清除筛选
                </Button>
              }
            />
          ) : plansQuery.isPending || managed.loading || plansQuery.error || managed.error ? null : (
            <EmptyState
              icon={Package}
              title="还没有套餐"
              description="创建套餐并关联服务器入站，再为用户分配；按入站独立计费、限速与限制连接数。"
              action={
                <Button variant="outline" onClick={createPlan}>
                  <HugeiconsIcon aria-hidden="true" icon={Plus} strokeWidth={1.5} />
                  新增套餐
                </Button>
              }
            />
          )}
        </div>
      </PageContainer>{' '}
      {sheet?.type === 'plan' && (
        <PlanDialog
          key={revision}
          onReload={reload}
          plan={plans.find((plan) => plan.id === sheet.plan?.id) ?? sheet.plan}
          onClose={() => setSheet((current) => (current === sheet ? null : current))}
          onSaved={(id) => {
            if (sheet.plan) return void toast.success('套餐已保存');
            const created = queryClient.getQueryData(plansQueryOptions.queryKey)?.plans.find((plan) => plan.id === id);
            toast.success('套餐已创建', {
              description: '下一步：关联服务器入站。',
              action: created
                ? { label: '管理入站', onClick: () => setSheet({ type: 'inbounds', plan: created }) }
                : undefined,
            });
          }}
        />
      )}
      {sheet?.type === 'inbounds' && (
        <PlanInboundsSheet
          key={revision}
          onReload={reload}
          plan={plans.find((plan) => plan.id === sheet.plan.id) ?? sheet.plan}
          options={options}
          onClose={() => setSheet((current) => (current === sheet ? null : current))}
        />
      )}
    </>
  );
}
