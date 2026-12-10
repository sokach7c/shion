import {
  ArrowRight01Icon as ArrowRight,
  Cancel01Icon as Cancel,
  Database01Icon as Database,
  Database01Icon,
  Search01Icon as Search,
  SearchRemoveIcon as SearchRemove,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type ComponentProps, Fragment, type ReactNode, useId, useState } from 'react';
import {
  getMetricCatalogApi,
  getMetricStorageSettingsApi,
  type MetricDefinition,
  type MetricStorageSettings,
  saveMetricStorageSettingsApi,
} from '@/apis/monitoring';
import { Pill } from '@/components/display/pill';
import { ConfirmPopover } from '@/components/feedback/confirm-popover';
import { EmptyState } from '@/components/feedback/notice';
import { ChipToggle } from '@/components/form/controls';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Kbd } from '@/components/ui/kbd';
import { toast } from '@/components/ui/toast';
import { cn } from '@/lib/utils';
import { MonitoringPresetCard } from '@/pages/settings/monitoring/monitoring-preset-card';
import { SettingsGroup, SettingsQueryState, SettingsSection } from '@/pages/settings/settings-section';
import { queryKeys } from '@/services/query-keys';
import { errorMessage } from '@/utils/errors';

const section = {
  id: 'metric-storage',
  icon: Database01Icon,
  title: '监控历史存储',
  description: '按聚合粒度和指标设置保留期限。0 表示关闭并清理该指标历史，实时采集和计费账本不受影响。',
};

type StorageKey = Exclude<keyof MetricStorageSettings['storage'], 'revision'>;

/** 聚合层级：从细到粗，较粗粒度的保留窗口不能短于较细粒度。 */
const tiers: { key: StorageKey; label: string; unit: '分钟' | '小时'; min: number; max: number }[] = [
  { key: 'minute_retention_minutes', label: '分钟聚合', unit: '分钟', min: 20, max: 525600 },
  { key: 'five_minute_retention_minutes', label: '5 分钟聚合', unit: '分钟', min: 80, max: 5256000 },
  { key: 'hour_retention_hours', label: '小时聚合', unit: '小时', min: 25, max: 876000 },
];
const DEFAULT_DAYS = { key: 'default_retention_days', min: 0, max: 36500 } as const;
const fields = [DEFAULT_DAYS, ...tiers];

const storagePresets: { name: string; values: Pick<MetricStorageSettings['storage'], StorageKey> }[] = [
  {
    name: '仅实时',
    values: {
      minute_retention_minutes: 20,
      five_minute_retention_minutes: 80,
      hour_retention_hours: 25,
      default_retention_days: 0,
    },
  },
  {
    name: '轻量',
    values: {
      minute_retention_minutes: 180,
      five_minute_retention_minutes: 1440,
      hour_retention_hours: 168,
      default_retention_days: 3,
    },
  },
  {
    name: '均衡',
    values: {
      minute_retention_minutes: 600,
      five_minute_retention_minutes: 3000,
      hour_retention_hours: 600,
      default_retention_days: 7,
    },
  },
  {
    name: '长期',
    values: {
      minute_retention_minutes: 1440,
      five_minute_retention_minutes: 10080,
      hour_retention_hours: 720,
      default_retention_days: 30,
    },
  },
];

function effective(settings: MetricStorageSettings, metric: MetricDefinition) {
  return (
    settings.metrics.overrides[metric.name]?.retention_days ??
    (metric.retention_days === 35 ? 35 : settings.storage.default_retention_days)
  );
}

/** 把分钟数换算成便于阅读的时长。 */
function humanize(minutes: number) {
  if (!Number.isFinite(minutes) || minutes <= 0) return '—';
  if (minutes < 60) return `${minutes} 分钟`;
  if (minutes < 60 * 48) return `${+(minutes / 60).toFixed(1)} 小时`;
  return `${+(minutes / 1440).toFixed(1)} 天`;
}

/** 带单位后缀的数字输入。 */
function UnitInput({
  id,
  unit,
  className,
  ...props
}: { id: string; unit: string; className?: string } & Omit<ComponentProps<typeof Input>, 'id' | 'type'>) {
  return (
    <div className={cn('relative', className)}>
      <Input id={id} type="number" step={1} className="pr-10 text-right tnum" {...props} />
      <span aria-hidden className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-12 text-fg-3">
        {unit}
      </span>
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

/** 聚合流水线中不可配置的一级（原始采样、日聚合）。 */
function FixedTier({ label, value, hint }: { label: string; value: string; hint: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-control bg-inset/60 px-3 py-2.5 shadow-[inset_0_0_0_1px_var(--line-subtle)]">
      <span className="text-12 font-medium text-fg-2">{label}</span>
      <span className="text-13 text-fg tnum">{value}</span>
      <span className="text-11 text-fg-4">{hint}</span>
    </div>
  );
}

function StorageForm({ initial, metrics }: { initial: MetricStorageSettings; metrics: MetricDefinition[] }) {
  const [draft, setDraft] = useState(initial);
  const [error, setError] = useState('');
  const mutation = useMutation({
    mutationFn: saveMetricStorageSettingsApi,
    onSuccess: async (saved) => {
      cache.setQueryData(queryKeys.monitoring.storage, saved);
      await cache.invalidateQueries({ queryKey: queryKeys.monitoring.all });
      toast.success('历史存储策略已保存');
    },
    onError: (reason) => setError(errorMessage(reason, '保存失败')),
  });
  const busy = mutation.isPending;
  const [filter, setFilter] = useState('');
  const [overriddenOnly, setOverriddenOnly] = useState(false);
  const id = useId();
  const cache = useQueryClient();
  const dirty = JSON.stringify(initial) !== JSON.stringify(draft);
  const { storage, metrics: metricSettings } = draft;
  const matchedPreset = storagePresets.find((preset) => fields.every(({ key }) => storage[key] === preset.values[key]));
  const outOfRange = (key: StorageKey, min: number, max: number) =>
    !Number.isInteger(storage[key]) || storage[key] < min || storage[key] > max;
  const orderError =
    storage.minute_retention_minutes > storage.five_minute_retention_minutes
      ? 'five_minute_retention_minutes'
      : storage.five_minute_retention_minutes > storage.hour_retention_hours * 60
        ? 'hour_retention_hours'
        : null;
  const invalid =
    fields.some(({ key, min, max }) => outOfRange(key, min, max)) ||
    Object.values(metricSettings.overrides).some(
      ({ retention_days: days }) => !Number.isInteger(days) || days < 0 || days > 36500,
    ) ||
    Boolean(orderError);
  const shortening =
    metrics.some((metric) => effective(draft, metric) < effective(initial, metric)) ||
    tiers.some(({ key }) => storage[key] < initial.storage[key]);

  async function save() {
    if (busy || invalid || !dirty) return;
    setError('');
    // Resolves once settled (the error is shown inline) so the confirm popover stays pending meanwhile.
    await mutation.mutateAsync(draft).catch(() => undefined);
  }

  const setStorage = (key: StorageKey, value: number) =>
    setDraft((current) => ({ ...current, storage: { ...current.storage, [key]: value } }));
  const setOverride = (name: string, text: string) =>
    setDraft((current) => {
      const overrides = { ...current.metrics.overrides };
      if (text === '') delete overrides[name];
      else overrides[name] = { retention_days: Number(text) };
      return { ...current, metrics: { ...current.metrics, overrides } };
    });

  const needle = filter.trim().toLowerCase();
  const shown = metrics.filter(
    (metric) =>
      (!needle || `${metric.name} ${metric.group}`.toLowerCase().includes(needle)) &&
      (!overriddenOnly || metric.name in metricSettings.overrides),
  );
  const groups = [...new Set(shown.map((metric) => metric.group))];
  const overrideCount = Object.keys(metricSettings.overrides).length;
  const inherited = (metric: MetricDefinition) => (metric.retention_days === 35 ? 35 : storage.default_retention_days);

  return (
    <SettingsSection
      {...section}
      onSubmit={(event) => {
        event.preventDefault();
        if (!shortening) void save();
      }}
      footer={
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 bg-inset/60 px-5 py-3 shadow-[inset_0_1px_0_var(--line-subtle)]">
          <p
            className={cn('min-w-0 flex-1 text-12 break-words', error || invalid ? 'text-rose' : 'text-fg-3')}
            role={error || invalid ? 'alert' : undefined}
          >
            {error ||
              (invalid
                ? '请输入范围内整数，并确保较粗粒度保留窗口不短于较细粒度。'
                : shortening && dirty
                  ? '缩短期限会分批清理历史，已删除数据无法恢复。'
                  : dirty
                    ? '有未保存的修改。'
                    : '已是最新设置。')}
          </p>
          <div className="flex shrink-0 items-center gap-2">
            <Button type="button" variant="ghost" disabled={!dirty || busy} onClick={() => setDraft(initial)}>
              还原
            </Button>
            {shortening ? (
              <ConfirmPopover
                title="缩短历史保留期限？"
                description="超出新期限的历史将被清理，无法恢复。"
                confirmText="保存并清理"
                variant="destructive"
                onConfirm={save}
                trigger={
                  <Button type="button" variant="primary" disabled={busy || invalid || !dirty}>
                    {busy ? '保存中…' : '保存'}
                  </Button>
                }
              />
            ) : (
              <Button type="submit" variant="primary" disabled={busy || invalid || !dirty} aria-busy={busy}>
                {busy ? '保存中…' : '保存'}
                <Kbd variant="on-accent" className="ml-0.5 max-sm:hidden">
                  ⌘↵
                </Kbd>
              </Button>
            )}
          </div>
        </div>
      }
    >
      <Block
        title="存储预设"
        aside={
          <span className="text-12 text-fg-3" aria-live="polite">
            当前：{matchedPreset?.name ?? '自定义'}
          </span>
        }
      >
        <fieldset className="grid grid-cols-2 gap-2 sm:grid-cols-4" aria-label="监控历史存储预设">
          {storagePresets.map((preset) => (
            <MonitoringPresetCard
              key={preset.name}
              name={preset.name}
              summary={
                preset.values.default_retention_days === 0
                  ? '默认历史关闭 · 10 分钟实时'
                  : `${preset.values.default_retention_days} 天默认 · 分钟聚合 ${humanize(preset.values.minute_retention_minutes)}`
              }
              isDefault={preset.name === '均衡'}
              selected={matchedPreset === preset}
              disabled={busy}
              onSelect={() =>
                setDraft((current) => ({ ...current, storage: { ...current.storage, ...preset.values } }))
              }
            />
          ))}
        </fieldset>
        {storage.default_retention_days === 0 && overrideCount > 0 && (
          <p className="text-12 text-amber">单指标覆盖仍按各自期限生效，不受默认保留 0 天影响。</p>
        )}
      </Block>

      <Block title="聚合保留">
        {/* 从原始采样到日聚合的流水线，箭头表示逐级汇总。 */}
        <ol className="grid grid-cols-2 gap-2 sm:grid-cols-[repeat(5,minmax(0,1fr))]">
          <li className="contents">
            <FixedTier label="原始采样" value="10 分钟" hint="仅内存，重启后重新积累" />
          </li>
          {tiers.map((tier) => {
            const minutes = tier.unit === '小时' ? storage[tier.key] * 60 : storage[tier.key];
            const bad = outOfRange(tier.key, tier.min, tier.max) || orderError === tier.key;
            return (
              <li
                key={tier.key}
                className={cn(
                  'relative flex min-w-0 flex-col gap-1 rounded-control bg-raised px-3 py-2.5 shadow-[inset_0_0_0_1px_var(--line)]',
                  bad && 'shadow-[inset_0_0_0_1px_var(--data-rose)]',
                )}
              >
                <HugeiconsIcon
                  icon={ArrowRight}
                  className="absolute top-1/2 -left-2 z-[1] size-3 -translate-y-1/2 rounded-full bg-surface text-fg-4 max-sm:hidden"
                  aria-hidden
                />
                <label htmlFor={`${id}-${tier.key}`} className="text-12 font-medium text-fg-2">
                  {tier.label}
                </label>
                <UnitInput
                  id={`${id}-${tier.key}`}
                  unit={tier.unit}
                  required
                  min={tier.min}
                  max={tier.max}
                  disabled={busy}
                  value={storage[tier.key]}
                  aria-invalid={bad}
                  onChange={(event) => setStorage(tier.key, Number(event.target.value))}
                />
                <span className="text-11 text-fg-4 tnum">≈ {humanize(minutes)}</span>
              </li>
            );
          })}
          <li className="contents">
            <FixedTier label="日聚合" value="按指标期限" hint="见下方默认与覆盖" />
          </li>
        </ol>
      </Block>

      <SettingsGroup>
        <div className="flex min-w-0 items-center gap-4 px-3.5 py-3">
          <div className="min-w-0 flex-1">
            <label htmlFor={`${id}-default`} className="text-13 font-medium text-fg">
              默认保留天数
            </label>
            <p className="mt-0.5 text-12 text-pretty text-fg-3">
              未单独设置的指标按此期限保留；网卡周期流量默认 35 天。
            </p>
          </div>
          <UnitInput
            id={`${id}-default`}
            unit="天"
            className="w-28 shrink-0"
            required
            min={DEFAULT_DAYS.min}
            max={DEFAULT_DAYS.max}
            disabled={busy}
            value={storage.default_retention_days}
            aria-invalid={outOfRange('default_retention_days', DEFAULT_DAYS.min, DEFAULT_DAYS.max)}
            onChange={(event) => setStorage('default_retention_days', Number(event.target.value))}
          />
        </div>
      </SettingsGroup>

      <Block title="按指标覆盖" aside={<span className="text-12 text-fg-3 tnum">已覆盖 {overrideCount} 个指标</span>}>
        <div className="overflow-hidden rounded-control shadow-[inset_0_0_0_1px_var(--line-subtle)]">
          <div className="flex h-10 items-center gap-2 bg-inset/60 px-3 shadow-[inset_0_-1px_0_var(--line-subtle)]">
            <HugeiconsIcon icon={Search} className="size-3.5 shrink-0 text-fg-3" strokeWidth={1.75} aria-hidden />
            <input
              id={`${id}-filter`}
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              placeholder="筛选指标名称或分组"
              aria-label="筛选指标"
              className="h-full min-w-0 flex-1 bg-transparent text-13 text-fg outline-none placeholder:text-fg-4"
            />
            <ChipToggle pressed={overriddenOnly} onPressedChange={setOverriddenOnly}>
              仅看已覆盖
            </ChipToggle>
          </div>
          <div className="max-h-96 overflow-y-auto overscroll-contain">
            {shown.length === 0 ? (
              <EmptyState
                framed={false}
                size="sm"
                icon={overriddenOnly && !needle ? Database : SearchRemove}
                description={overriddenOnly && !needle ? '还没有单独设置期限的指标。' : '没有匹配的指标。'}
              />
            ) : (
              groups.map((group) => (
                <Fragment key={group}>
                  <p className="sticky top-0 z-[1] bg-inset/95 px-3 py-1.5 text-11 font-medium text-fg-3 backdrop-blur">
                    {group}
                  </p>
                  <ul className="divide-y divide-line-subtle">
                    {shown
                      .filter((metric) => metric.group === group)
                      .map((metric) => {
                        const override = metricSettings.overrides[metric.name];
                        const days = override?.retention_days;
                        const bad = days !== undefined && (!Number.isInteger(days) || days < 0 || days > 36500);
                        return (
                          <li key={metric.name} className="flex min-w-0 items-center gap-3 px-3 py-2">
                            <div className="min-w-0 flex-1">
                              <label
                                htmlFor={`${id}-${metric.name}`}
                                className="block truncate font-mono text-12 text-fg"
                                title={metric.name}
                              >
                                {metric.name}
                              </label>
                              <p className="truncate text-11 text-fg-4">
                                {metric.kind === 'counter' ? '计数' : '瞬时'} · {metric.unit || '无单位'}
                              </p>
                            </div>
                            {override ? (
                              <Pill tone={days === 0 ? 'rose' : 'accent'}>{days === 0 ? '关闭' : '已覆盖'}</Pill>
                            ) : (
                              <span className="text-11 text-fg-4 tnum max-sm:hidden">继承</span>
                            )}
                            <UnitInput
                              id={`${id}-${metric.name}`}
                              unit="天"
                              className="w-24 shrink-0"
                              min={0}
                              max={36500}
                              disabled={busy}
                              placeholder={String(inherited(metric))}
                              value={days ?? ''}
                              aria-invalid={bad}
                              onChange={(event) => setOverride(metric.name, event.target.value)}
                            />
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-xs"
                              aria-label={`${metric.name} 恢复继承`}
                              title="恢复继承"
                              disabled={busy || !override}
                              className={cn('text-fg-3', !override && 'invisible')}
                              onClick={() => setOverride(metric.name, '')}
                            >
                              <HugeiconsIcon icon={Cancel} aria-hidden />
                            </Button>
                          </li>
                        );
                      })}
                  </ul>
                </Fragment>
              ))
            )}
          </div>
        </div>
        <p className="text-12 text-fg-3">留空继承默认期限（输入框内灰色数字），填写 0 关闭该指标的历史。</p>
      </Block>
    </SettingsSection>
  );
}

export function MetricStorageSection() {
  const storage = useQuery({
    queryKey: queryKeys.monitoring.storage,
    queryFn: ({ signal }) => getMetricStorageSettingsApi(signal),
  });
  const catalog = useQuery({
    queryKey: queryKeys.monitoring.catalog,
    queryFn: ({ signal }) => getMetricCatalogApi(signal),
  });
  if (!storage.data || !catalog.data)
    return (
      <SettingsSection {...section}>
        <SettingsQueryState
          pending={storage.isPending || catalog.isPending}
          error={storage.error || catalog.error}
          retrying={storage.isFetching || catalog.isFetching}
          onRetry={() => {
            void storage.refetch();
            void catalog.refetch();
          }}
        />
      </SettingsSection>
    );
  return (
    <StorageForm
      key={`${storage.data.storage.revision}:${storage.data.metrics.revision}`}
      initial={storage.data}
      metrics={catalog.data}
    />
  );
}
