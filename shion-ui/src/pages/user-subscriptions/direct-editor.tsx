import { CheckIcon as Check } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useMutation } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { type DirectBinding, type DirectInput, saveDirectBindingApi } from '@/apis/plans';
import { CountryFlag } from '@/components/display/country-flag';
import { Pill } from '@/components/display/pill';
import {
  ComposeForm,
  ComposeHeader,
  ComposeSection,
  FieldCell,
  FieldDateCell,
  FieldStrip,
  InlineInput,
  optionChip,
  optionIdle,
  optionOn,
  Sentence,
  StatusToggle,
  SubmitKbd,
} from '@/components/form/compose';
import { ChipToggle, FormDialogFooter } from '@/components/form/controls';
import { FormDialogBody, FormDialogContent } from '@/components/form/form-dialog';
import { Button } from '@/components/ui/button';
import { DialogRoot } from '@/components/ui/dialog';
import { SegmentFilter } from '@/components/ui/segmented';
import { InboundFieldRow } from '@/features/subscription/inbound-form';
import { RelayForwardsField } from '@/features/subscription/relay-forwards-field';
import { SourceFilterField } from '@/features/subscription/source-ip-fields';
import { cn } from '@/lib/utils';
import {
  cleanFilter,
  disabledFilter,
  isPlanDecimal,
  localDateTime,
  type RelayForwardRef,
  sourceIPError,
  type TrafficMode,
} from '@/services/plans/model';
import { useRelayForwards } from '@/services/plans/queries';
import type { InboundOption } from '@/services/xray/generate';
import { protocolLabels } from '@/services/xray/model';
import { errorMessage } from '@/utils/errors';

const DAY = 86_400_000;
type TrafficDirection = NonNullable<DirectInput['traffic_direction']>;
type LimitField = 'traffic_limit_gb' | 'speed_limit_mbps' | 'connection_limit' | 'ip_limit' | 'multiplier';
const limitFields: { key: LimitField; label: string; unit: string }[] = [
  { key: 'traffic_limit_gb', label: '流量额度', unit: 'GiB' },
  { key: 'speed_limit_mbps', label: '限速', unit: 'Mbps' },
  { key: 'connection_limit', label: '连接数', unit: '个' },
  { key: 'ip_limit', label: '历史 IP 上限', unit: '个' },
  { key: 'multiplier', label: '计费倍率', unit: '×' },
];
type Invalid = { field?: 'key' | 'time' | 'reset' | LimitField; message: string } | null;

/** 入站卡片单选：已被套餐或其他直绑占用、或不支持按用户授权的入站不可选，并说明原因。 */
function InboundPicker({
  options,
  occupied,
  value,
  locked,
  invalid,
  onChange,
}: {
  options: InboundOption[];
  occupied: Set<string>;
  value: string;
  locked: boolean;
  invalid: boolean;
  onChange: (key: string) => void;
}) {
  const shown = locked ? options.filter((option) => option.key === value) : options;
  if (!shown.length)
    return (
      <p className="rounded-control bg-inset px-3 py-2.5 text-12 text-fg-3 shadow-[inset_0_0_0_1px_var(--line-subtle)]">
        {locked ? '此入站已删除，仍可调整授权期限与限制。' : '暂无可授权的入站，请先在客户端发布 Xray 入站。'}
      </p>
    );
  return (
    <div
      role="radiogroup"
      aria-label="入站"
      aria-invalid={invalid || undefined}
      className={cn(
        '-m-1 grid max-h-[13.5rem] gap-1.5 overflow-y-auto p-1 sm:grid-cols-2',
        invalid && 'rounded-control shadow-[inset_0_0_0_1px_var(--data-rose)]',
      )}
    >
      {shown.map((option) => {
        const on = option.key === value;
        const taken = occupied.has(option.key) && !on;
        const reason = option.authError || (taken ? '已关联' : '');
        return (
          // biome-ignore lint/a11y/useSemanticElements: 卡片式单选，沿用 button + role=radio 的 ARIA 模式
          <button
            key={option.key}
            type="button"
            role="radio"
            aria-checked={on}
            disabled={locked || !!reason}
            title={option.authError || undefined}
            onClick={() => onChange(option.key)}
            className={cn(
              optionChip,
              'h-12 disabled:cursor-not-allowed',
              on ? optionOn : optionIdle,
              !on && reason && 'opacity-50',
            )}
          >
            <span
              aria-hidden="true"
              className={cn(
                'flex size-7 shrink-0 items-center justify-center rounded-pill transition-colors',
                on ? 'bg-accent text-on-accent' : 'bg-raised shadow-[0_0_0_1px_var(--line)]',
              )}
            >
              {on ? (
                <HugeiconsIcon aria-hidden="true" icon={Check} className="size-3.5" strokeWidth={2} />
              ) : (
                <CountryFlag country={option.country} className="size-3.5" />
              )}
            </span>
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-13 font-medium text-fg">{option.serverName}</span>
              <span className="flex min-w-0 items-center gap-1.5 text-11 text-fg-3">
                <span className="truncate font-mono">{option.tag}</span>
                <span className="shrink-0">{protocolLabels[option.protocol]}</span>
              </span>
            </span>
            {reason && !on && (
              <Pill tone={option.authError ? 'amber' : undefined}>{option.authError ? '不支持' : reason}</Pill>
            )}
          </button>
        );
      })}
    </div>
  );
}

/** 绑定 / 编辑直绑入站（居中表单弹窗）：入站 → 有效期 → 限制 → 计费 → 流量重置。 */
function DirectForm({
  uid,
  initial,
  options,
  occupied,
  onClose,
  onSaved,
}: {
  uid: string;
  initial?: DirectBinding;
  options: InboundOption[];
  occupied: Set<string>;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [key, setKey] = useState(initial?.key ?? '');
  const [enabled, setEnabled] = useState(initial?.enabled ?? true);
  const [startsAt, setStartsAt] = useState(() => localDateTime(initial?.starts_at ?? Date.now()));
  const [expiresAt, setExpiresAt] = useState(() => localDateTime(initial?.expires_at ?? Date.now() + 30 * DAY));
  const [limits, setLimits] = useState<Record<LimitField, string>>(() => ({
    traffic_limit_gb: String(initial?.traffic_limit_gb ?? 0),
    speed_limit_mbps: String(initial?.speed_limit_mbps ?? 0),
    connection_limit: String(initial?.connection_limit ?? 0),
    ip_limit: String(initial?.ip_limit ?? 0),
    multiplier: String(initial?.multiplier ?? 1),
  }));
  const [ipFilter, setIpFilter] = useState(initial?.ip_filter ?? disabledFilter);
  const [relayForwards, setRelayForwards] = useState<RelayForwardRef[]>(() => initial?.relay_forwards ?? []);
  const relayQuery = useRelayForwards();
  const relayOptions = relayQuery.data ?? [];
  const [direction, setDirection] = useState<TrafficDirection>(initial?.traffic_direction ?? 'total');
  const [mode, setMode] = useState<TrafficMode>(initial?.traffic_mode ?? 'oneway');
  const [isReset, setIsReset] = useState(initial?.is_reset ?? false);
  const [resetDay, setResetDay] = useState(String(initial?.reset_day ?? 1));
  const [invalid, setInvalid] = useState<Invalid>(null);
  const { mutate: save, isPending: saving } = useMutation({
    mutationFn: async (payload: DirectInput) => {
      await saveDirectBindingApi(uid, payload);
      await onSaved();
    },
    onSuccess: () => onClose(),
    onError: (error) => setInvalid({ message: errorMessage(error, '保存失败') }),
  });

  const starts = Date.parse(startsAt);
  const expires = Date.parse(expiresAt);
  const span = Number.isFinite(starts) && Number.isFinite(expires) ? Math.round((expires - starts) / DAY) : null;
  const selected = options.find((option) => option.key === key);

  function extendFrom(days: number) {
    const from = Number.isFinite(starts) ? starts : Date.now();
    if (!Number.isFinite(starts)) setStartsAt(localDateTime(from));
    setExpiresAt(localDateTime(from + days * DAY));
    setInvalid(null);
  }

  function validate(): Invalid {
    if (!key) return { field: 'key', message: '请选择入站。' };
    if (!Number.isFinite(starts) || !Number.isFinite(expires) || expires <= starts)
      return { field: 'time', message: '请填写有效时间，到期时间必须晚于生效时间。' };
    const value = (field: LimitField) => Number(limits[field]);
    if (limits.traffic_limit_gb === '' || !isPlanDecimal(value('traffic_limit_gb'), 8388607))
      return { field: 'traffic_limit_gb', message: '流量额度为 0–8388607 GiB，最多两位小数；0 表示不限。' };
    if (limits.speed_limit_mbps === '' || !isPlanDecimal(value('speed_limit_mbps'), 1000000))
      return { field: 'speed_limit_mbps', message: '限速为 0–1000000 Mbps，最多两位小数；0 表示不限。' };
    const connections = value('connection_limit');
    if (limits.connection_limit === '' || !Number.isInteger(connections) || connections < 0 || connections > 1000000)
      return { field: 'connection_limit', message: '连接数为 0–1000000 的整数；0 表示不限。' };
    if (limits.ip_limit === '' || sourceIPError(value('ip_limit'), disabledFilter))
      return { field: 'ip_limit', message: '历史 IP 上限为 0–1000000 的整数；0 表示不限。' };
    const filterIssue = sourceIPError(value('ip_limit'), ipFilter);
    if (filterIssue) return { message: filterIssue };
    if (limits.multiplier === '' || !isPlanDecimal(value('multiplier'), 10000) || value('multiplier') <= 0)
      return { field: 'multiplier', message: '计费倍率需大于 0、不超过 10000，最多两位小数。' };
    const day = Number(resetDay);
    if (isReset && (!Number.isInteger(day) || day < 1 || day > 31))
      return { field: 'reset', message: '重置日需为 1–31 的整数。' };
    return null;
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    const issue = validate();
    if (issue) return setInvalid(issue);
    if (saving) return;
    const payload: DirectInput = {
      key,
      relay_forwards: relayForwards,
      enabled,
      starts_at: new Date(starts).toISOString(),
      expires_at: new Date(expires).toISOString(),
      is_reset: isReset,
      reset_day: isReset ? Number(resetDay) : (initial?.reset_day ?? 1),
      traffic_limit_gb: Number(limits.traffic_limit_gb),
      speed_limit_mbps: Number(limits.speed_limit_mbps),
      connection_limit: Number(limits.connection_limit),
      ip_limit: Number(limits.ip_limit),
      ip_filter: cleanFilter(ipFilter),
      multiplier: Number(limits.multiplier),
      traffic_mode: mode,
      traffic_direction: direction,
      expected_updated_at: initial?.updated_at,
    };
    save(payload);
  }

  const footer = selected
    ? `${selected.serverName} / ${selected.tag}${span !== null && span > 0 ? ` · ${span} 天` : ''} · 保存后等待探针拉取授权配置`
    : '选择一个入站';

  return (
    <ComposeForm onSubmit={(event) => void submit(event)}>
      <FormDialogBody>
        <ComposeHeader
          title={initial ? '编辑直绑入站' : '绑定入站'}
          description="套餐包含的入站不可重复绑定；额度按用户 × 入站独立计费，改名或换套餐不清零。"
        />

        <ComposeSection
          label="入站"
          help={
            initial
              ? '已绑定的入站不可更换，如需更换请解除后重新绑定。'
              : '置灰的入站已由套餐或其他直绑占用，或不支持按用户授权。'
          }
          aside={<StatusToggle checked={enabled} onCheckedChange={setEnabled} label="启用直绑授权" />}
        >
          <InboundPicker
            options={options}
            occupied={occupied}
            value={key}
            locked={!!initial}
            invalid={invalid?.field === 'key'}
            onChange={(next) => {
              setKey(next);
              if (next !== key) setRelayForwards([]);
              setInvalid(null);
            }}
          />
        </ComposeSection>

        <ComposeSection
          label="授权配置"
          help="有效期为本地时间；用量限制填 0 表示不限，上下行共享限速预算；计费方向只影响用量计算，不影响限速。"
        >
          <div className="flex flex-col gap-3 rounded-card bg-raised p-3.5 shadow-[inset_0_0_0_1px_var(--line)]">
            <InboundFieldRow label="有效期">
              <FieldStrip className="grid-cols-1 sm:grid-cols-2">
                <FieldDateCell
                  label="生效时间"
                  withTime
                  value={startsAt}
                  onChange={(next) => {
                    setStartsAt(next);
                    setInvalid(null);
                  }}
                  invalid={invalid?.field === 'time'}
                />
                <FieldDateCell
                  label="到期时间"
                  withTime
                  align="end"
                  value={expiresAt}
                  onChange={(next) => {
                    setExpiresAt(next);
                    setInvalid(null);
                  }}
                  invalid={invalid?.field === 'time'}
                />
              </FieldStrip>
              <Sentence>
                {[30, 90, 180, 365].map((value) => (
                  <ChipToggle key={value} pressed={span === value} onPressedChange={() => extendFrom(value)}>
                    {value} 天
                  </ChipToggle>
                ))}
              </Sentence>
            </InboundFieldRow>

            <InboundFieldRow label="用量限制">
              <FieldStrip className="grid-cols-2 sm:grid-cols-3">
                {limitFields.map((field) => (
                  <FieldCell
                    key={field.key}
                    label={field.label}
                    unit={field.unit}
                    inputMode={field.key === 'connection_limit' || field.key === 'ip_limit' ? 'numeric' : 'decimal'}
                    value={limits[field.key]}
                    aria-invalid={invalid?.field === field.key ? true : undefined}
                    onChange={(event) => {
                      const value = event.target.value.trim();
                      setLimits((current) => ({ ...current, [field.key]: value }));
                      setInvalid(null);
                    }}
                  />
                ))}
              </FieldStrip>
            </InboundFieldRow>

            <InboundFieldRow label="来源名单">
              <SourceFilterField
                filter={ipFilter}
                onFilter={(next) => {
                  setIpFilter(next ?? disabledFilter);
                  setInvalid(null);
                }}
              />
            </InboundFieldRow>

            {key && (
              <RelayForwardsField
                targetKey={key}
                options={relayOptions}
                loading={relayQuery.isPending}
                error={relayQuery.isError}
                value={relayForwards}
                ipLimit={Number(limits.ip_limit) || 0}
                ipFilter={ipFilter}
                onChange={(next) => {
                  setRelayForwards(next);
                  setInvalid(null);
                }}
              />
            )}

            <InboundFieldRow label="统计方向">
              <SegmentFilter<TrafficDirection>
                label="计费方向"
                value={direction}
                onChange={setDirection}
                options={[
                  { value: 'total', label: '上传 + 下载' },
                  { value: 'upload', label: '上传' },
                  { value: 'download', label: '下载' },
                ]}
              />
            </InboundFieldRow>

            <InboundFieldRow label="计费模式">
              <SegmentFilter<TrafficMode>
                label="计费模式"
                value={mode}
                onChange={setMode}
                options={[
                  { value: 'oneway', label: '单向 ×1' },
                  { value: 'twoway', label: '双向 ×2' },
                ]}
              />
            </InboundFieldRow>

            <InboundFieldRow label="流量重置">
              <Sentence>
                <StatusToggle
                  checked={isReset}
                  onCheckedChange={setIsReset}
                  label="按月重置流量"
                  on="按月重置"
                  off="不重置"
                />
                {isReset ? (
                  <>
                    <span>每月</span>
                    <InlineInput
                      inputMode="numeric"
                      value={resetDay}
                      onChange={(event) => {
                        setResetDay(event.target.value);
                        setInvalid(null);
                      }}
                      aria-label="每月重置日"
                      aria-invalid={invalid?.field === 'reset' ? true : undefined}
                      className="w-12 text-center"
                    />
                    <span className="text-12 text-fg-3">日 00:00 UTC，短月取月末</span>
                  </>
                ) : (
                  <span className="text-12 text-fg-3">已用流量在有效期内累计</span>
                )}
              </Sentence>
            </InboundFieldRow>
          </div>
        </ComposeSection>
      </FormDialogBody>
      <FormDialogFooter error={invalid?.message} message={footer}>
        <Button type="button" variant="ghost" size="sm" onClick={onClose}>
          取消
        </Button>
        <Button type="submit" size="sm" variant="primary" disabled={saving}>
          {initial ? '保存' : '绑定入站'}
          <SubmitKbd />
        </Button>
      </FormDialogFooter>
    </ComposeForm>
  );
}

export function DirectEditor({
  open,
  ...props
}: {
  open: boolean;
  uid: string;
  initial?: DirectBinding;
  options: InboundOption[];
  occupied: Set<string>;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  return (
    <DialogRoot open={open} onOpenChange={(next) => !next && props.onClose()}>
      <FormDialogContent className="sm:max-w-150">
        <DirectForm {...props} />
      </FormDialogContent>
    </DialogRoot>
  );
}
