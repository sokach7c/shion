import { Clock01Icon, Layers01Icon, Notification01Icon, Shield01Icon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon, type IconSvgElement } from '@hugeicons/react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { getHistorySettingsApi, type HistorySettings, updateHistorySettingsApi } from '@/apis/system-settings';
import { Pill } from '@/components/display/pill';
import { FieldCell, FieldStrip, InlineInput } from '@/components/form/compose';
import { ChipToggle } from '@/components/form/controls';
import { Switch } from '@/components/ui/switch';
import { toast } from '@/components/ui/toast';
import { cn } from '@/lib/utils';
import {
  SettingsFooter,
  SettingsGroup,
  SettingsQueryState,
  SettingsRow,
  SettingsSection,
} from '@/pages/settings/settings-section';
import { queryKeys } from '@/services/query-keys';

const queryKey = queryKeys.settings.history;
const section = {
  id: 'history',
  icon: Clock01Icon,
  title: '历史清理',
  description: '按保留期限分批清理过期的审计、事件和历史快照。',
};

type NumberKey = 'audit_days' | 'event_days' | 'snapshot_days' | 'batch_size' | 'interval_seconds';

const retention: { key: NumberKey; label: string; description: string; icon: IconSvgElement }[] = [
  { key: 'audit_days', label: '操作审计', description: '后台操作与系统审计日志', icon: Shield01Icon },
  { key: 'event_days', label: '事件记录', description: '已结束的告警、通知、任务和过期短链', icon: Notification01Icon },
  { key: 'snapshot_days', label: '历史快照', description: 'Xray、证书与 WARP 的历史版本和回执', icon: Layers01Icon },
];
const presets = [
  { days: 30, label: '30 天' },
  { days: 90, label: '90 天' },
  { days: 180, label: '180 天' },
  { days: 365, label: '1 年' },
];
const limits: Record<NumberKey, { label: string; min: number; max: number }> = {
  audit_days: { label: '操作审计保留天数', min: 7, max: 3650 },
  event_days: { label: '事件记录保留天数', min: 7, max: 3650 },
  snapshot_days: { label: '历史快照保留天数', min: 7, max: 3650 },
  batch_size: { label: '每批清理条数', min: 10, max: 1000 },
  interval_seconds: { label: '扫描间隔', min: 300, max: 86400 },
};
const protectedItems = ['当前配置', '未确认操作', '引用快照', '计费账本'];

const outOfRange = (key: NumberKey, value: number | null) =>
  value === null || !Number.isInteger(value) || value < limits[key].min || value > limits[key].max;

function formatInterval(seconds: number | null) {
  if (seconds === null || !Number.isFinite(seconds) || seconds <= 0) return '—';
  if (seconds < 3600) return `${Math.round(seconds / 60)} 分钟`;
  const hours = seconds / 3600;
  return `${Number.isInteger(hours) ? hours : hours.toFixed(1)} 小时`;
}

function HistoryForm({ initial }: { initial: HistorySettings }) {
  const id = useId();
  const cache = useQueryClient();
  const [draft, setDraft] = useState<Omit<HistorySettings, NumberKey> & Record<NumberKey, number | null>>(initial);
  const firstInvalid = (Object.keys(limits) as NumberKey[]).find((key) => outOfRange(key, draft[key]));
  const invalid = firstInvalid !== undefined;
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);
  const save = useMutation({
    mutationFn: updateHistorySettingsApi,
    meta: { inlineError: true },
    onSuccess: (value) => {
      cache.setQueryData(queryKey, value);
      setDraft(value);
      toast.success('历史清理策略已保存');
    },
  });
  const setNumber = (key: NumberKey, raw: string) => {
    if (raw !== '' && !/^\d+$/.test(raw)) return;
    setDraft((value) => ({ ...value, [key]: raw === '' ? null : Number(raw) }));
  };
  const shown = (key: NumberKey) => draft[key] ?? '';
  const rangeError = firstInvalid
    ? `${limits[firstInvalid].label}需为 ${limits[firstInvalid].min}–${limits[firstInvalid].max} 的整数。`
    : undefined;

  return (
    <SettingsSection
      {...section}
      onSubmit={(event) => {
        event.preventDefault();
        if (!invalid && !save.isPending)
          save.mutate({
            ...draft,
            audit_days: Number(draft.audit_days),
            event_days: Number(draft.event_days),
            snapshot_days: Number(draft.snapshot_days),
            batch_size: Number(draft.batch_size),
            interval_seconds: Number(draft.interval_seconds),
          });
      }}
      footer={
        <SettingsFooter
          dirty={dirty}
          pending={save.isPending}
          invalid={invalid}
          error={save.error?.message || rangeError}
          message="修改后在下一次扫描时生效，最长约一分钟；已开始的批次使用启动时的策略。"
          onReset={() => setDraft(initial)}
        />
      }
    >
      <SettingsGroup>
        <SettingsRow
          title="自动清理"
          titleId={`${id}-enabled`}
          description={
            draft.enabled
              ? `每 ${formatInterval(draft.interval_seconds)}扫描一次，每批最多清理 ${Number.isNaN(draft.batch_size) ? '—' : draft.batch_size} 条。`
              : '已暂停，历史记录不会被自动删除。'
          }
          trailing={
            <Switch
              aria-labelledby={`${id}-enabled`}
              checked={draft.enabled}
              onChange={(enabled) => setDraft((value) => ({ ...value, enabled }))}
            />
          }
        />
      </SettingsGroup>

      <div
        className={cn(
          'flex flex-col gap-5 transition-opacity duration-150',
          !draft.enabled && 'opacity-60 focus-within:opacity-100 hover:opacity-100',
        )}
      >
        <div className="flex flex-col gap-2">
          <h3 className="text-12 font-medium text-fg-2">保留期限</h3>
          <SettingsGroup>
            {retention.map(({ key, label, description, icon }) => (
              <div key={key} className="flex flex-wrap items-center gap-x-4 gap-y-2.5 px-3.5 py-3">
                <div className="flex min-w-48 flex-1 items-center gap-3">
                  <span className="flex size-7 shrink-0 items-center justify-center rounded-control bg-raised text-fg-2 shadow-[inset_0_0_0_1px_var(--line-subtle)]">
                    <HugeiconsIcon icon={icon} className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                  </span>
                  <div className="min-w-0">
                    <p className="text-13 font-medium text-fg">{label}</p>
                    <p className="mt-0.5 text-12 text-pretty text-fg-3">{description}</p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {presets.map((preset) => (
                    <ChipToggle
                      key={preset.days}
                      pressed={draft[key] === preset.days}
                      onPressedChange={() => setDraft((value) => ({ ...value, [key]: preset.days }))}
                    >
                      {preset.label}
                    </ChipToggle>
                  ))}
                  <span className="ml-1 flex items-center gap-1.5 text-12 text-fg-3">
                    <InlineInput
                      inputMode="numeric"
                      value={shown(key)}
                      onChange={(event) => setNumber(key, event.target.value.trim())}
                      aria-label={limits[key].label}
                      aria-invalid={outOfRange(key, draft[key]) || undefined}
                      className="w-16 text-right"
                    />
                    天
                  </span>
                </div>
              </div>
            ))}
          </SettingsGroup>
        </div>

        <div className="flex flex-col gap-2">
          <h3 className="text-12 font-medium text-fg-2">执行节奏</h3>
          <FieldStrip className="grid-cols-1 sm:grid-cols-2">
            <FieldCell
              label={`扫描间隔 · 约 ${formatInterval(draft.interval_seconds)}`}
              unit="秒"
              inputMode="numeric"
              value={shown('interval_seconds')}
              onChange={(event) => setNumber('interval_seconds', event.target.value.trim())}
              aria-invalid={outOfRange('interval_seconds', draft.interval_seconds) || undefined}
            />
            <FieldCell
              label="每批清理条数"
              unit="条"
              inputMode="numeric"
              value={shown('batch_size')}
              onChange={(event) => setNumber('batch_size', event.target.value.trim())}
              aria-invalid={outOfRange('batch_size', draft.batch_size) || undefined}
            />
          </FieldStrip>
          <p className="text-12 text-fg-3">扫描间隔 300–86400 秒，每批 10–1000 条；保留期限 7–3650 天。</p>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1.5 text-12 text-fg-3">
        <HugeiconsIcon icon={Shield01Icon} className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
        <span className="mr-0.5">始终保护</span>
        {protectedItems.map((item) => (
          <Pill key={item}>{item}</Pill>
        ))}
      </div>
    </SettingsSection>
  );
}

export function HistorySection() {
  const query = useQuery({ queryKey, queryFn: ({ signal }) => getHistorySettingsApi(signal) });
  if (!query.data)
    return (
      <SettingsSection {...section}>
        <SettingsQueryState
          pending={query.isPending}
          error={query.error}
          retrying={query.isFetching}
          onRetry={() => void query.refetch()}
        />
      </SettingsSection>
    );
  return <HistoryForm initial={query.data} />;
}
