import {
  CheckmarkCircle02Icon as CheckCircle,
  PlusIcon as Plus,
  Settings02Icon as Settings,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { skipToken, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import {
  deleteAlertRuleApi,
  getAlertEventApi,
  getAlertMetricsApi,
  listAlertRulesApi,
  updateAlertRuleApi,
} from '@/apis/alerts';
import { listClientsApi } from '@/apis/clients';
import { LoadingText } from '@/components/feedback/loading';
import { Notice } from '@/components/feedback/notice';
import { TableSearch } from '@/components/table/table-toolbar';
import { ViewTabs } from '@/components/table/view-tabs';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/toast';
import { PageContainer } from '@/layout/components/page-container';
import { cn } from '@/lib/utils';
import { type AlertEvent, FIRING_LIMIT, type Rule } from '@/services/alerts/model';
import { firingAlertsQuery, notificationSettingsQuery } from '@/services/alerts/queries';
import { queryKeys } from '@/services/query-keys';
import { confirmDialog } from '@/stores/confirmation';
import { EventDialog } from './event-dialog';
import { EventsTable } from './events-table';
import { FiringRow } from './firing-list';
import { blankRule, metricName, ruleBody } from './model';
import { AlertNotificationSettings } from './notification-settings';
import { RuleForm } from './rule-form';
import { RulesPanel } from './rules-panel';

type Tab = 'firing' | 'rules' | 'events' | 'notifications';
const tabIds: Tab[] = ['firing', 'rules', 'events', 'notifications'];

/** 页签上方的提示条：通知关闭、指标目录加载失败等。 */
/**
 * 告警配置：页头汇总（告警中 / 启用规则 / 通知渠道），四个页签——
 * 告警中（进行中的告警列表）、告警规则（按类别分组，可启停 / 编辑 / 删除）、告警记录（分页表格）、通知设置（分类开关）。
 * 新增规则为居中弹窗、编辑为右侧抽屉（`RuleForm`），点击告警打开 `EventDialog`。
 */
export default function AlertsPage() {
  const cache = useQueryClient();
  const [params, setParams] = useSearchParams();
  const tab: Tab = tabIds.includes(params.get('tab') as Tab) ? (params.get('tab') as Tab) : 'firing';
  const [editing, setEditing] = useState<Rule | null>(null);
  const [event, setEvent] = useState<AlertEvent | null>(null);
  const [search, setSearch] = useState('');

  const metrics = useQuery({
    queryKey: queryKeys.alerts.metrics,
    queryFn: ({ signal }) => getAlertMetricsApi(signal),
    staleTime: Infinity,
  });
  const notify = useQuery(notificationSettingsQuery());
  const rules = useQuery({
    queryKey: queryKeys.alerts.rules,
    queryFn: ({ signal }) => listAlertRulesApi(signal),
    refetchInterval: 15_000,
  });
  const firing = useQuery({ ...firingAlertsQuery(), refetchInterval: 15_000 });
  const clients = useQuery({
    queryKey: queryKeys.clients.all,
    queryFn: ({ signal }) => listClientsApi(signal),
    enabled: tab === 'events',
  });

  const detail = useQuery({
    queryKey: queryKeys.alerts.event(event?.id ?? null),
    queryFn: event ? ({ signal }) => getAlertEventApi(event.id, signal) : skipToken,
    enabled: !!event,
    refetchInterval: event ? 15_000 : false,
  });

  const allRules = rules.data?.items ?? [];
  const enabledRules = allRules.filter((r) => r.enabled).length;
  const firingItems = firing.data?.items ?? [];
  const firingTotal = firing.data?.total ?? 0;
  const channels = notify.data
    ? [
        notify.data.notifications_enabled &&
          notify.data.bark_enabled &&
          notify.data.bark_key_configured &&
          (notify.data.alert_notifications_enabled || notify.data.offline_notifications_enabled) &&
          'Bark',
      ]
        .filter(Boolean)
        .join(' + ') || null
    : undefined;

  const needle = search.trim().toLowerCase();
  const shownFiring = firingItems.filter(
    (e) =>
      !needle || `${e.rule_name} ${e.client_name} ${metricName(metrics.data, e.metric)}`.toLowerCase().includes(needle),
  );

  const setTab = (next: Tab) =>
    setParams(
      (prev) => {
        const out = new URLSearchParams(prev);
        if (next === 'firing') out.delete('tab');
        else out.set('tab', next);
        return out;
      },
      { replace: true },
    );

  // 命令面板等入口以 ?event=<id> 直达进行中告警的详情；告警已结束时转到告警记录。
  const linkedId = params.get('event');
  useEffect(() => {
    if (!linkedId || !firing.data) return;
    const found = firing.data.items.find((item) => item.id === linkedId);
    if (found) setEvent(found);
    else toast.info('该告警已结束', { description: '可在「告警记录」中查看。' });
    setParams(
      (prev) => {
        const out = new URLSearchParams(prev);
        out.delete('event');
        if (found) out.delete('tab');
        else out.set('tab', 'events');
        return out;
      },
      { replace: true },
    );
  }, [linkedId, firing.data, setParams]);

  const refreshAll = () =>
    Promise.all([
      cache.invalidateQueries({ queryKey: queryKeys.alerts.rules }),
      cache.invalidateQueries({ queryKey: queryKeys.alerts.events }),
    ]);

  const changeRule = useMutation({
    mutationFn: async ({ rule, action }: { rule: Rule; action: 'toggle' | 'delete' }) => {
      if (action === 'delete' || (rule.enabled && rule.active_count)) {
        const ok = await confirmDialog({
          title: `${action === 'delete' ? '删除' : '停用'}「${rule.name}」？`,
          description:
            action === 'delete'
              ? '删除后规则不再评估，未结束的告警会被关闭；已有告警记录保留。'
              : `该规则有 ${rule.active_count} 个未结束的告警，停用后会一并关闭。`,
          confirmText: action === 'delete' ? '删除' : '停用',
          variant: action === 'delete' ? 'destructive' : 'warning',
        });
        if (!ok) return false;
      }
      if (action === 'delete') {
        if (!rule.revision) throw new Error('规则版本缺失，请刷新后重试');
        await deleteAlertRuleApi(rule.id, rule.revision);
      } else await updateAlertRuleApi(rule.id, { ...ruleBody(rule), enabled: !rule.enabled });
      return true;
    },
    onSuccess: async (changed, { rule, action }) => {
      if (!changed) return;
      await refreshAll();
      toast.success(
        action === 'delete' ? '告警规则已删除' : rule.enabled ? `已停用「${rule.name}」` : `已启用「${rule.name}」`,
      );
    },
  });
  const toggle = (rule: Rule) => {
    if (!changeRule.isPending) changeRule.mutate({ rule, action: 'toggle' });
  };
  const remove = (rule: Rule) => {
    if (!changeRule.isPending) changeRule.mutate({ rule, action: 'delete' });
  };

  const openRule = (rule: Rule) => {
    if (metrics.data) setEditing(rule);
  };

  return (
    <PageContainer
      crumbs={[{ label: '系统管理' }, { label: '告警配置' }]}
      title="告警配置"
      description="主控每 30 秒评估启用的规则；触发与恢复独立记录，按通知策略推送。"
      extra={
        <span className="flex flex-wrap items-center gap-x-1.5 tnum">
          <span>
            告警中{' '}
            <span className={cn('font-medium', firingTotal ? 'text-rose' : 'text-fg-2')}>
              {firing.data ? firingTotal : '—'}
            </span>
          </span>
          <span className="text-fg-4">·</span>
          <span>
            启用规则 <span className="text-fg-2">{rules.data ? `${enabledRules} / ${allRules.length}` : '—'}</span>
          </span>
          <span className="text-fg-4">·</span>
          <span>
            通知{' '}
            <span className={channels === null ? 'text-amber' : 'text-fg-2'}>
              {channels === undefined ? '—' : (channels ?? '已关闭')}
            </span>
          </span>
        </span>
      }
      actions={() => (
        <>
          <Button variant="outline" onClick={() => setTab('notifications')}>
            <HugeiconsIcon icon={Settings} strokeWidth={1.75} aria-hidden="true" />
            <span className="max-sm:sr-only">通知设置</span>
          </Button>
          <Button variant="primary" disabled={!metrics.data} onClick={() => openRule({ ...blankRule })}>
            <HugeiconsIcon icon={Plus} strokeWidth={1.75} aria-hidden="true" />
            <span className="max-sm:sr-only">新增规则</span>
          </Button>
        </>
      )}
      tabs={
        <ViewTabs
          label="告警配置"
          value={tab}
          onChange={setTab}
          views={[
            { id: 'firing', label: '告警中', count: firing.data ? firingTotal : undefined },
            { id: 'rules', label: '告警规则', count: rules.data ? allRules.length : undefined },
            { id: 'events', label: '告警记录' },
            { id: 'notifications', label: '通知设置' },
          ]}
        />
      }
      scroll={false}
    >
      {channels === null && (
        <Notice
          tone="warn"
          className="mx-6 mt-3 max-md:mx-3"
          action={
            <Link to="/system/settings#notifications" className="text-accent-text underline-offset-2 hover:underline">
              通知设置
            </Link>
          }
        >
          告警通知未开启或 Bark 尚未配置，告警继续记录。
        </Notice>
      )}
      {metrics.error && (
        <Notice
          tone="error"
          className="mx-6 mt-3 max-md:mx-3"
          action={
            <Button size="xs" variant="outline" onClick={() => void metrics.refetch()}>
              重试
            </Button>
          }
        >
          指标目录加载失败，暂时无法新增或编辑规则。
        </Notice>
      )}

      {tab === 'firing' && (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="flex shrink-0 flex-wrap items-center gap-2 px-6 py-2.5 max-md:px-3">
            <span className="w-full sm:w-60">
              <TableSearch
                value={search}
                onChange={setSearch}
                label="搜索告警"
                placeholder="搜索规则或节点…"
                shortcut={false}
                className="w-full"
              />
            </span>
            {firingTotal > FIRING_LIMIT && (
              <span className="text-12 text-fg-3 tnum">
                共 {firingTotal} 个告警，仅显示最近 {FIRING_LIMIT} 个，完整列表见「告警记录」。
              </span>
            )}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto border-t border-line-subtle">
            {firing.isPending ? (
              <LoadingText className="justify-center px-6 py-10">正在加载告警…</LoadingText>
            ) : firing.error ? (
              <div role="alert" className="flex items-center gap-3 px-6 py-6 text-13 text-rose">
                <span className="min-w-0 flex-1">告警加载失败：{firing.error.message}</span>
                <Button variant="outline" onClick={() => void firing.refetch()}>
                  重试
                </Button>
              </div>
            ) : firingItems.length === 0 ? (
              <div className="flex flex-col items-center gap-2 px-6 py-16 text-center">
                <span className="flex size-10 items-center justify-center rounded-full bg-teal/15 text-teal">
                  <HugeiconsIcon icon={CheckCircle} className="size-5" strokeWidth={1.75} aria-hidden="true" />
                </span>
                <p className="mt-1 text-14 font-medium text-fg">一切正常</p>
                {rules.data && allRules.length === 0 ? (
                  <>
                    <p className="max-w-md text-12 text-pretty text-fg-3">还没有告警规则，节点不会产生告警。</p>
                    <Button
                      className="mt-2"
                      variant="primary"
                      disabled={!metrics.data}
                      onClick={() => openRule({ ...blankRule })}
                    >
                      <HugeiconsIcon icon={Plus} strokeWidth={1.75} aria-hidden="true" />
                      新增规则
                    </Button>
                  </>
                ) : (
                  <p className="max-w-md text-12 text-pretty text-fg-3">
                    {rules.data ? `启用的 ${enabledRules} 条规则当前都没有触发。` : '当前没有进行中的告警。'}
                  </p>
                )}
              </div>
            ) : shownFiring.length === 0 ? (
              <div className="flex flex-col items-center gap-2 px-6 py-12 text-center">
                <p className="text-13 text-fg-2">没有匹配「{search.trim()}」的告警</p>
                <Button onClick={() => setSearch('')}>清除搜索</Button>
              </div>
            ) : (
              <ul className="divide-y divide-line-subtle">
                {shownFiring.map((item) => (
                  <FiringRow key={item.id} event={item} metrics={metrics.data} onOpen={() => setEvent(item)} />
                ))}
              </ul>
            )}
          </div>
        </div>
      )}

      {tab === 'rules' && (
        <RulesPanel
          pending={changeRule.isPending}
          rules={allRules}
          metrics={metrics.data}
          loading={rules.isPending}
          error={rules.error?.message ?? null}
          onRetry={() => void rules.refetch()}
          onCreate={() => openRule({ ...blankRule })}
          onEdit={openRule}
          onToggle={(rule) => void toggle(rule)}
          onDelete={(rule) => void remove(rule)}
        />
      )}

      {tab === 'notifications' && <AlertNotificationSettings />}

      {tab === 'events' && <EventsTable metrics={metrics.data} clients={clients.data ?? []} onOpen={setEvent} />}

      {editing && metrics.data && (
        <RuleForm key={editing.id || 'new'} initial={editing} metrics={metrics.data} onClose={() => setEditing(null)} />
      )}
      {event && (
        <EventDialog
          event={detail.data ?? event}
          metrics={metrics.data}
          error={detail.error?.message}
          onRefresh={() => void detail.refetch()}
          onClose={() => setEvent(null)}
        />
      )}
    </PageContainer>
  );
}
