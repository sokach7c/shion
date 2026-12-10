import {
  AlertCircleIcon as AlertCircle,
  PencilIcon as Pencil,
  PlusIcon as Plus,
  TrashIcon as Trash,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useState } from 'react';
import { StatusDot } from '@/components/display/cells';
import { LoadingText } from '@/components/feedback/loading';
import { TableSearch } from '@/components/table/table-toolbar';
import { Button, IconButton } from '@/components/ui/button';
import { SegmentFilter } from '@/components/ui/segmented';
import { Switch } from '@/components/ui/switch';
import { tintClasses } from '@/constants/tint';
import { cn } from '@/lib/utils';
import type { MetricCatalog, Rule } from '@/services/alerts/model';
import { durationShort, groupOf, metricIcon, ruleGroups } from './meta';
import { conditionText, evaluationMeta, metricName, metricUnit } from './model';

type RuleFilter = 'all' | 'firing' | 'enabled' | 'disabled';

function RuleRow({
  rule,
  metrics,
  onEdit,
  onToggle,
  onDelete,
  pending,
}: {
  pending: boolean;
  rule: Rule;
  metrics?: MetricCatalog;
  onEdit: () => void;
  onToggle: () => void;
  onDelete: () => void;
}) {
  const firing = rule.active_count ?? 0;
  const evaluation =
    evaluationMeta[rule.enabled ? (rule.evaluation_status ?? 'pending') : 'disabled'] ?? evaluationMeta.pending;
  const unit = metricUnit(metrics, rule.metric);
  const offline = rule.metric === 'offline';
  const threshold = offline
    ? '离线'
    : `${rule.operator === 'gt' ? '>' : '<'} ${rule.threshold}${unit === '%' ? '%' : unit ? ` ${unit}` : ''}`;

  return (
    <li className="group/row relative flex items-center gap-3.5 px-6 py-3 transition-colors hover:bg-hover/60 max-md:px-3">
      <span
        className={cn(
          'flex size-8 shrink-0 items-center justify-center rounded-full',
          firing
            ? cn(tintClasses.rose.soft, tintClasses.rose.text)
            : rule.enabled
              ? 'bg-inset text-fg-2'
              : 'bg-inset text-fg-4',
        )}
      >
        <HugeiconsIcon icon={metricIcon(rule.metric)} className="size-4" strokeWidth={1.75} aria-hidden="true" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            onClick={onEdit}
            title={`编辑 ${rule.name}`}
            className={cn(
              'min-w-0 truncate text-left text-13 font-medium outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-[var(--focus)] focus-visible:after:ring-inset',
              rule.enabled ? 'text-fg' : 'text-fg-3',
            )}
          >
            {rule.name}
          </button>
          {firing > 0 && (
            <span className="inline-flex h-[18px] shrink-0 items-center gap-1 rounded-pill bg-rose-soft px-1.5 text-11 font-medium text-rose tnum">
              <span
                aria-hidden="true"
                className="size-1.5 animate-pulse rounded-full bg-rose motion-reduce:animate-none"
              />
              {firing} 告警中
            </span>
          )}
        </div>
        <p className="mt-0.5 flex min-w-0 items-center gap-1.5 text-12 text-fg-3" title={conditionText(metrics, rule)}>
          {!offline && <span className="truncate">{metricName(metrics, rule.metric)}</span>}
          <span
            className={cn(
              'shrink-0 rounded-xs px-1.5 font-mono text-11 leading-[18px]',
              firing
                ? 'bg-rose-soft text-rose'
                : rule.enabled
                  ? 'bg-inset text-fg shadow-[inset_0_0_0_1px_var(--line)]'
                  : 'bg-inset text-fg-3',
            )}
          >
            {threshold}
          </span>
          <span className="shrink-0">{rule.duration ? `持续 ${durationShort(rule.duration)}` : '立即'}</span>
          <span className="text-fg-4 max-sm:hidden">·</span>
          <span className="truncate max-sm:hidden">
            {rule.client_ids.length ? `${rule.client_ids.length} 个节点` : '全部节点'} · 恢复{' '}
            {durationShort(rule.recovery)}
            {rule.notification_templates && ' · 自定义通知'}
          </span>
        </p>
      </div>
      <span className="w-24 shrink-0 max-md:hidden">
        <StatusDot tint={evaluation.tint} label={evaluation.label} hollow={evaluation.hollow} />
      </span>
      <span className="relative z-10 flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-focus-within/row:opacity-100 group-hover/row:opacity-100 max-md:opacity-100">
        <IconButton size="xs" label={`编辑 ${rule.name}`} onClick={onEdit}>
          <HugeiconsIcon icon={Pencil} strokeWidth={1.75} aria-hidden="true" />
        </IconButton>
        <IconButton disabled={pending} size="xs" label={`删除 ${rule.name}`} onClick={onDelete}>
          <HugeiconsIcon icon={Trash} strokeWidth={1.75} aria-hidden="true" />
        </IconButton>
      </span>
      <span className="relative z-10 shrink-0">
        <Switch
          disabled={pending}
          checked={rule.enabled}
          onChange={onToggle}
          aria-label={`${rule.enabled ? '停用' : '启用'}${rule.name}`}
        />
      </span>
    </li>
  );
}

/**
 * 告警规则页签：状态筛选 + 搜索，按指标类别分组的规则列表；每行可启停、编辑、删除。
 */
export function RulesPanel({
  rules,
  metrics,
  loading,
  error,
  onRetry,
  onCreate,
  onEdit,
  onToggle,
  onDelete,
  pending,
}: {
  pending: boolean;
  rules: Rule[];
  metrics?: MetricCatalog;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  onCreate: () => void;
  onEdit: (rule: Rule) => void;
  onToggle: (rule: Rule) => void;
  onDelete: (rule: Rule) => void;
}) {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<RuleFilter>('all');
  const counts: Record<RuleFilter, number> = {
    all: rules.length,
    firing: rules.filter((r) => r.active_count).length,
    enabled: rules.filter((r) => r.enabled).length,
    disabled: rules.filter((r) => !r.enabled).length,
  };
  const needle = search.trim().toLowerCase();
  const visible = rules
    .filter((r) =>
      filter === 'firing'
        ? Boolean(r.active_count)
        : filter === 'enabled'
          ? r.enabled
          : filter === 'disabled'
            ? !r.enabled
            : true,
    )
    .filter((r) => !needle || `${r.name} ${conditionText(metrics, r)}`.toLowerCase().includes(needle))
    .sort(
      (a, b) =>
        (b.active_count ?? 0) - (a.active_count ?? 0) ||
        Number(b.enabled) - Number(a.enabled) ||
        a.name.localeCompare(b.name, 'zh-CN'),
    );
  const grouped = [...ruleGroups, { id: 'other', label: '其他' }]
    .map((group) => ({ ...group, rules: visible.filter((r) => groupOf(r.metric) === group.id) }))
    .filter((group) => group.rules.length > 0);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 px-6 py-2.5 max-md:px-3">
        <SegmentFilter
          label="规则状态"
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'all', label: '全部', count: counts.all },
            { value: 'firing', label: '告警中', count: counts.firing },
            { value: 'enabled', label: '启用', count: counts.enabled },
            { value: 'disabled', label: '停用', count: counts.disabled },
          ]}
        />
        <span className="ml-auto w-full sm:w-60">
          <TableSearch
            value={search}
            onChange={setSearch}
            label="搜索规则"
            placeholder="搜索名称或条件…"
            shortcut={false}
            className="w-full"
          />
        </span>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto border-t border-line-subtle">
        {loading ? (
          <LoadingText className="justify-center px-6 py-10">正在加载规则…</LoadingText>
        ) : error ? (
          <div role="alert" className="flex items-center gap-3 px-6 py-6 text-13 text-rose">
            <span className="min-w-0 flex-1">告警规则加载失败：{error}</span>
            <Button variant="outline" onClick={onRetry}>
              重试
            </Button>
          </div>
        ) : rules.length === 0 ? (
          <div className="flex flex-col items-center gap-2 px-6 py-16 text-center">
            <span className="flex size-10 items-center justify-center rounded-full bg-inset text-fg-3 shadow-[inset_0_0_0_1px_var(--line)]">
              <HugeiconsIcon icon={AlertCircle} className="size-5" strokeWidth={1.5} aria-hidden="true" />
            </span>
            <p className="mt-1 text-14 font-medium text-fg">还没有告警规则</p>
            <p className="max-w-md text-12 text-pretty text-fg-3">
              为 CPU、内存、磁盘、网络、三网延迟或客户端离线设置阈值，触发和恢复时各通知一次。
            </p>
            <Button className="mt-2" variant="primary" disabled={!metrics} onClick={onCreate}>
              <HugeiconsIcon icon={Plus} strokeWidth={1.75} aria-hidden="true" />
              新增规则
            </Button>
          </div>
        ) : grouped.length === 0 ? (
          <div className="flex flex-col items-center gap-2 px-6 py-12 text-center">
            <p className="text-13 text-fg-2">没有符合条件的规则</p>
            <Button
              onClick={() => {
                setSearch('');
                setFilter('all');
              }}
            >
              清除筛选
            </Button>
          </div>
        ) : (
          grouped.map((group) => (
            <section key={group.id} aria-label={group.label}>
              <h3 className="flex items-center gap-2 bg-inset/50 px-6 py-1.5 text-11 font-medium text-fg-3 max-md:px-3">
                {group.label}
                <span className="text-fg-4 tnum">{group.rules.length}</span>
              </h3>
              <ul className="divide-y divide-line-subtle">
                {group.rules.map((rule) => (
                  <RuleRow
                    pending={pending}
                    key={rule.id}
                    rule={rule}
                    metrics={metrics}
                    onEdit={() => onEdit(rule)}
                    onToggle={() => onToggle(rule)}
                    onDelete={() => onDelete(rule)}
                  />
                ))}
              </ul>
            </section>
          ))
        )}
        {rules.length > 0 && (
          <p className="px-6 py-3 text-12 text-fg-3 tnum max-md:px-3">
            {counts.enabled} 条启用 · 共 {rules.length} / 100 条 · 主控每 30 秒评估一次启用的规则，重启后重新计时。
          </p>
        )}
      </div>
    </div>
  );
}
