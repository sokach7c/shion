import {
  Activity01Icon as Activity,
  CpuIcon as Cpu,
  Clock01Icon as History,
  NetworkIcon as Network,
  RadioTowerIcon as RadioTower,
  ZapIcon as Zap,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon, type IconSvgElement } from '@hugeicons/react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useId, useState } from 'react';
import {
  type GlobalProbeSettings,
  getMetricSettingsApi,
  getMonitoringMaintenanceApi,
  getNetworkProbeSettingsApi,
  type MonitoringGroups,
  saveMetricSettingsApi,
} from '@/apis/monitoring';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { toast } from '@/components/ui/toast';
import { cn } from '@/lib/utils';
import { MonitoringPresetCard } from '@/pages/settings/monitoring/monitoring-preset-card';
import {
  SettingsFooter,
  SettingsGroup,
  SettingsQueryState,
  SettingsRow,
  SettingsSection,
  SettingsStatus,
} from '@/pages/settings/settings-section';
import { monitoringGroups } from '@/services/clients/monitoring';
import { queryKeys } from '@/services/query-keys';
import { errorMessage } from '@/utils/errors';
import { formatDateTime, relativeTime } from '@/utils/format';

export const metricsSettingsKey = queryKeys.settings.metrics;
export const networkProbeSettingsKey = queryKeys.settings.networkProbes;
const section = {
  id: 'probe',
  icon: Activity,
  title: '监控采集',
  description:
    '四个采集组统一作用于所有客户端，新客户端与新入站自动纳入。保存后经 Agent 同步生效，客户端详情显示应用状态。',
} as const;
const groupIcons: Record<keyof MonitoringGroups, IconSvgElement> = {
  system: Cpu,
  network: Network,
  probe: RadioTower,
  xray: Zap,
};
function GroupCard({
  group,
  checked,
  disabled,
  warning,
  onChange,
  children,
}: {
  group: (typeof monitoringGroups)[number];
  checked: boolean;
  disabled: boolean;
  warning?: string;
  onChange: (checked: boolean) => void;
  children?: ReactNode;
}) {
  const id = useId();
  return (
    <li
      className={cn(
        'flex min-w-0 flex-col gap-2 rounded-control p-3 transition-[background-color,box-shadow] duration-150',
        checked
          ? 'bg-teal/5 shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--data-teal)_35%,transparent)]'
          : 'bg-inset/60 shadow-[inset_0_0_0_1px_var(--line-subtle)]',
      )}
    >
      <div className="flex items-center gap-2.5">
        <span
          className={cn(
            'flex size-7 shrink-0 items-center justify-center rounded-control shadow-[inset_0_0_0_1px_var(--line-subtle)] transition-colors',
            checked ? 'bg-raised text-teal' : 'bg-raised text-fg-3',
          )}
        >
          <HugeiconsIcon icon={groupIcons[group.key]} className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
        </span>
        <span id={id} className="min-w-0 flex-1 truncate text-13 font-medium text-fg">
          {group.label}
        </span>
        <Switch aria-labelledby={id} checked={checked} disabled={disabled} onChange={onChange} />
      </div>
      <p id={`${id}-desc`} className="text-12 text-pretty text-fg-3">
        {group.description}
      </p>
      {warning && <p className="text-12 text-amber">{warning}</p>}
      {children}
    </li>
  );
}
const frequencies = [
  {
    key: 'speed_interval_seconds',
    label: '速度采样',
    min: 1,
    max: 60,
    fallback: 3,
    scope: 'agent',
    description: '网卡、入站及用户入站的本地采样。',
  },
  {
    key: 'report_interval_seconds',
    label: '数据上报',
    min: 1,
    max: 60,
    fallback: 5,
    scope: 'agent',
    description: '合并各组最新数据发送给主控；不能短于速度采样，越短主控写入越多。',
  },
  {
    key: 'system_interval_seconds',
    label: '系统采样',
    min: 3,
    max: 300,
    fallback: 10,
    scope: 'agent',
    description: 'CPU、内存、负载及连接数；磁盘至少间隔 60 秒。',
  },
  {
    key: 'probe_interval_seconds',
    label: '三网探测',
    min: 10,
    max: 300,
    fallback: 180,
    scope: 'agent',
    description: '独立执行网络质量探测。',
  },
  {
    key: 'refresh_interval_seconds',
    label: '页面刷新',
    min: 1,
    max: 60,
    fallback: 5,
    scope: 'page',
    description: '仅影响页面的实时数值；历史曲线低频刷新，页面在后台时暂停轮询。',
  },
] as const;
type Frequency = (typeof frequencies)[number];
const frequencyPresets: {
  name: string;
  values: Pick<GlobalProbeSettings, Frequency['key']>;
}[] = [
  {
    name: '极简省流',
    values: {
      speed_interval_seconds: 15,
      report_interval_seconds: 30,
      system_interval_seconds: 60,
      probe_interval_seconds: 300,
      refresh_interval_seconds: 15,
    },
  },
  {
    name: '均衡',
    values: {
      speed_interval_seconds: 5,
      report_interval_seconds: 10,
      system_interval_seconds: 20,
      probe_interval_seconds: 240,
      refresh_interval_seconds: 10,
    },
  },
  {
    name: '实时',
    values: {
      speed_interval_seconds: 3,
      report_interval_seconds: 5,
      system_interval_seconds: 10,
      probe_interval_seconds: 180,
      refresh_interval_seconds: 5,
    },
  },
  {
    name: '高实时',
    values: {
      speed_interval_seconds: 1,
      report_interval_seconds: 2,
      system_interval_seconds: 5,
      probe_interval_seconds: 120,
      refresh_interval_seconds: 2,
    },
  },
];

/** 频率行：说明在左，带「秒」单位的数字输入在右。 */
function FrequencyRow({
  item,
  id,
  value,
  min,
  invalid,
  disabled,
  onChange,
}: {
  item: Frequency;
  id: string;
  value: number;
  min: number;
  invalid: boolean;
  disabled: boolean;
  onChange: (value: number) => void;
}) {
  return (
    <div className="flex min-w-0 items-center gap-4 px-3.5 py-3">
      <div className="min-w-0 flex-1">
        <label htmlFor={id} className="text-13 font-medium text-fg">
          {item.label}
        </label>
        <p className="mt-0.5 text-12 text-pretty text-fg-3">
          {item.description}
          <span className="text-fg-4 tnum">
            {' '}
            范围 {item.min}–{item.max}，默认 {item.fallback}。
          </span>
        </p>
      </div>
      <div className="relative w-24 shrink-0">
        <Input
          id={id}
          type="number"
          min={min}
          max={item.max}
          step={1}
          required
          disabled={disabled}
          value={value}
          aria-invalid={invalid}
          className="pr-8 text-right tnum"
          onChange={(event) => onChange(Number(event.target.value))}
        />
        <span aria-hidden className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-12 text-fg-3">
          秒
        </span>
      </div>
    </div>
  );
}
function Block({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex min-h-6 items-center justify-between gap-3">
        <h3 className="text-12 font-medium text-fg-2">{title}</h3>
        {aside}
      </div>
      {children}
    </div>
  );
}
function Form({ initial, onReset }: { initial: GlobalProbeSettings; onReset: () => void }) {
  const cache = useQueryClient();
  const [draft, setDraft] = useState(initial);
  const [error, setError] = useState('');
  const mutation = useMutation({
    mutationFn: saveMetricSettingsApi,
    onSuccess: async (saved) => {
      cache.setQueryData(metricsSettingsKey, saved);
      await Promise.all([
        cache.invalidateQueries({
          queryKey: queryKeys.clients.all,
        }),
        cache.invalidateQueries({
          queryKey: queryKeys.xrayMetrics.all,
        }),
        cache.invalidateQueries({
          queryKey: queryKeys.monitoring.all,
        }),
      ]);
      toast.success('监控设置已保存', {
        description: '客户端将在下次同步后应用。',
      });
    },
    onError: (e) => setError(errorMessage(e, '保存失败')),
  });
  const busy = mutation.isPending;
  const probes = useQuery({
    queryKey: networkProbeSettingsKey,
    queryFn: getNetworkProbeSettingsApi,
  });
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);
  const frequencyError = frequencies.some(
    ({ key, min, max }) => !Number.isInteger(draft[key]) || draft[key] < min || draft[key] > max,
  )
    ? '请输入范围内的整数秒数。'
    : draft.report_interval_seconds < draft.speed_interval_seconds
      ? '上报间隔不能短于速度采样间隔。'
      : '';
  const id = useId();
  const enabledCount = Object.values(draft.groups).filter(Boolean).length;
  const matchedPreset = frequencyPresets.find((preset) =>
    frequencies.every(({ key }) => draft[key] === preset.values[key]),
  );
  function save() {
    if (busy || !dirty || frequencyError) return;
    setError('');
    mutation.mutate(draft);
  }
  return (
    <SettingsSection
      {...section}
      status={
        <SettingsStatus tone={Object.values(initial.groups).some(Boolean) ? 'ok' : 'idle'}>
          上报 {initial.report_interval_seconds} 秒
        </SettingsStatus>
      }
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
      footer={
        <SettingsFooter
          dirty={dirty}
          pending={busy}
          invalid={Boolean(frequencyError)}
          error={error || frequencyError}
          message="采集设置不影响用户额度和计费账本。"
          onReset={onReset}
        />
      }
    >
      <Block
        title="采集组"
        aside={
          <span className="text-12 text-fg-3 tnum">
            已启用 {enabledCount} / {monitoringGroups.length}
          </span>
        }
      >
        <ul className="grid gap-2 sm:grid-cols-2">
          {monitoringGroups.map((group) => (
            <GroupCard
              key={group.key}
              group={group}
              checked={draft.groups[group.key]}
              disabled={busy}
              warning={
                group.key === 'probe' && draft.groups.probe && probes.data && !probes.data.province
                  ? '请先选择三网目标省份。'
                  : undefined
              }
              onChange={(enabled) =>
                setDraft((v) => ({
                  ...v,
                  groups: {
                    ...v.groups,
                    [group.key]: enabled,
                  },
                  user_details: group.key === 'xray' && !enabled ? false : v.user_details,
                }))
              }
            >
              {group.key === 'xray' && (
                <div className="mt-1 flex items-center gap-3 rounded-control bg-raised px-3 py-2 shadow-[inset_0_0_0_1px_var(--line-subtle)]">
                  <div className="min-w-0 flex-1">
                    <label htmlFor={`${id}-users`} className="text-12 font-medium text-fg">
                      用户 × 入站明细
                    </label>
                    <p className="text-11 text-pretty text-fg-3">
                      {draft.groups.xray ? '每个用户在各入站的速度与流量。' : '需先启用 Xray 入站。'}
                    </p>
                  </div>
                  <Switch
                    id={`${id}-users`}
                    checked={draft.user_details}
                    disabled={busy || !draft.groups.xray}
                    onChange={(user_details) =>
                      setDraft((v) => ({
                        ...v,
                        user_details,
                      }))
                    }
                  />
                </div>
              )}
            </GroupCard>
          ))}
        </ul>
      </Block>

      <Block
        title="采集频率"
        aside={
          <span className="text-12 text-fg-3" aria-live="polite">
            当前：{matchedPreset?.name ?? '自定义'}
          </span>
        }
      >
        <fieldset className="grid grid-cols-2 gap-2 sm:grid-cols-4" aria-label="采集频率预设">
          {frequencyPresets.map((preset) => (
            <MonitoringPresetCard
              key={preset.name}
              name={preset.name}
              summary={`${preset.values.report_interval_seconds}s 上报 · ${preset.values.system_interval_seconds}s 系统`}
              isDefault={preset.name === '实时'}
              selected={matchedPreset === preset}
              disabled={busy}
              onSelect={() =>
                setDraft((current) => ({
                  ...current,
                  ...preset.values,
                }))
              }
            />
          ))}
        </fieldset>
        {(['agent', 'page'] as const).map((scope) => (
          <SettingsGroup key={scope}>
            <p className="bg-inset/80 px-3.5 py-1.5 text-11 font-medium text-fg-3">
              {scope === 'agent' ? 'Agent · 保存后经同步生效' : '页面'}
            </p>
            {frequencies
              .filter((item) => item.scope === scope)
              .map((item) => (
                <FrequencyRow
                  key={item.key}
                  item={item}
                  id={`${id}-${item.key}`}
                  value={draft[item.key]}
                  min={
                    item.key === 'report_interval_seconds' ? Math.max(item.min, draft.speed_interval_seconds) : item.min
                  }
                  disabled={busy}
                  invalid={
                    !Number.isInteger(draft[item.key]) ||
                    draft[item.key] < item.min ||
                    draft[item.key] > item.max ||
                    (item.key === 'report_interval_seconds' && draft[item.key] < draft.speed_interval_seconds)
                  }
                  onChange={(value) =>
                    setDraft((d) => ({
                      ...d,
                      [item.key]: value,
                    }))
                  }
                />
              ))}
          </SettingsGroup>
        ))}
      </Block>

      <SettingsGroup>
        <SettingsRow
          icon={History}
          title="历史维护"
          description="历史按指标保留策略进行分钟、5 分钟、小时和日聚合；速度为最近采样窗口的平均值。"
          trailing={<MonitoringMaintenance />}
        />
      </SettingsGroup>
    </SettingsSection>
  );
}
export function ProbeSettingsSection() {
  const settings = useQuery({
    queryKey: metricsSettingsKey,
    queryFn: ({ signal }) => getMetricSettingsApi(signal),
    refetchOnWindowFocus: false,
  });
  const [seq, setSeq] = useState(0);
  if (!settings.data)
    return (
      <SettingsSection {...section}>
        <SettingsQueryState
          pending={settings.isPending}
          error={settings.error}
          retrying={settings.isFetching}
          onRetry={() => void settings.refetch()}
        />
      </SettingsSection>
    );
  return <Form key={`${seq}:${settings.data.revision}`} initial={settings.data} onReset={() => setSeq((v) => v + 1)} />;
}
function MonitoringMaintenance() {
  const query = useQuery({
    queryKey: queryKeys.monitoring.maintenance,
    queryFn: ({ signal }) => getMonitoringMaintenanceApi(signal),
    refetchInterval: 60000,
  });
  const jobs = query.data ?? [];
  const pending = jobs.find((job) => job.job === 'rollup')?.backlog_count ?? 0;
  const completed = jobs.find((job) => job.job === 'cleanup')?.completed_at;
  if (query.isError)
    return (
      <span className="flex items-center gap-1 text-12 text-rose" role="alert">
        状态加载失败
        <Button size="xs" variant="ghost" onClick={() => void query.refetch()}>
          重试
        </Button>
      </span>
    );
  return (
    <span className="flex flex-col items-end gap-0.5 text-right text-12 text-fg-3 tnum" aria-live="polite">
      {query.isPending ? (
        '正在读取…'
      ) : (
        <>
          <SettingsStatus tone={pending ? 'busy' : 'ok'}>
            {pending ? `${pending} 个聚合桶待处理` : '聚合已完成'}
          </SettingsStatus>
          <span title={completed ? formatDateTime(completed) : undefined}>
            {completed ? `最近清理 ${relativeTime(completed)}` : '等待首次清理'}
          </span>
        </>
      )}
    </span>
  );
}
