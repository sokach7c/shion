import { CheckIcon as Check, NetworkIcon as Network, TrashIcon as Trash2 } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { CountryFlag } from '@/components/display/country-flag';
import { Pill } from '@/components/display/pill';
import { EmptyState } from '@/components/feedback/notice';
import { Disclosure, FieldCell, FieldStrip, InlineInput } from '@/components/form/compose';
import { EditorSheet } from '@/components/panels/settings';
import { TableSearch } from '@/components/table/table-toolbar';
import { Button } from '@/components/ui/button';
import { SegmentFilter } from '@/components/ui/segmented';
import { InboundFieldRow } from '@/features/subscription/inbound-form';
import { RelayForwardsField } from '@/features/subscription/relay-forwards-field';
import { SourceFilterField } from '@/features/subscription/source-ip-fields';
import { cn } from '@/lib/utils';
import {
  cleanFilter,
  disabledFilter,
  isPlanDecimal,
  modeFactor,
  modeLabel,
  type PlanInbound,
  type ProxyPlan,
  type RelayForwardOption,
  sourceIPError,
  type TrafficMode,
} from '@/services/plans/model';
import { planActions, useRelayForwards } from '@/services/plans/queries';
import type { InboundOption } from '@/services/xray/generate';
import { protocolLabels } from '@/services/xray/model';
import { confirmDialog } from '@/stores/confirmation';
import { errorMessage } from '@/utils/errors';

type Direction = NonNullable<PlanInbound['traffic_direction']>;
type NumberKey = 'traffic_limit_gb' | 'multiplier' | 'speed_limit_mbps' | 'connection_limit' | 'ip_limit';
type RuleDraft = Omit<PlanInbound, NumberKey> & Record<NumberKey, number | null>;

const directionLabels: Record<Direction, string> = { total: '上传 + 下载', upload: '仅上传', download: '仅下载' };
const numberFields: { key: NumberKey; label: string; unit: string; decimal: boolean }[] = [
  { key: 'traffic_limit_gb', label: '流量额度', unit: 'GiB', decimal: true },
  { key: 'multiplier', label: '计费倍率', unit: '×', decimal: true },
  { key: 'speed_limit_mbps', label: '限速', unit: 'Mbps', decimal: true },
  { key: 'connection_limit', label: '连接数上限', unit: '个', decimal: false },
  { key: 'ip_limit', label: '历史 IP 上限', unit: '个', decimal: false },
];
/** 卡片中的用量限制四格（与分配套餐的用户限制同一组字段）；倍率放在计费模式一行。 */
const limitFields = numberFields.filter((field) => field.key !== 'multiplier');

function syncLabel(option: InboundOption) {
  if (!option.serverEnabled) return { text: '服务器已停用', tone: 'text-fg-3', dot: 'bg-fg-4' };
  if (option.online === null) return { text: '探针待接入', tone: 'text-fg-3', dot: 'bg-fg-4' };
  if (!option.online) return { text: '探针离线', tone: 'text-amber', dot: 'bg-amber' };
  if (option.sync === 'pending') return { text: '配置待同步', tone: 'text-amber', dot: 'bg-amber' };
  return { text: '在线', tone: 'text-teal', dot: 'bg-teal' };
}

function newRule(key: string): PlanInbound {
  return {
    key,
    relay_forwards: [],
    traffic_direction: 'total',
    traffic_limit_gb: 0,
    multiplier: 1,
    traffic_mode: null,
    speed_limit_mbps: 0,
    connection_limit: 0,
    ip_limit: 0,
    ip_filter: disabledFilter,
  };
}

function ruleError(rule: RuleDraft) {
  if (
    rule.traffic_limit_gb === null ||
    rule.multiplier === null ||
    rule.speed_limit_mbps === null ||
    rule.connection_limit === null ||
    rule.ip_limit === null
  )
    return '请填写所有额度与限制值。';
  if (!isPlanDecimal(rule.traffic_limit_gb, 8388607)) return '额度范围为 0–8388607 GiB，最多两位小数。';
  if (!isPlanDecimal(rule.multiplier, 10000) || rule.multiplier < 0.01) return '倍率范围为 0.01–10000，最多两位小数。';
  if (!isPlanDecimal(rule.speed_limit_mbps, 1000000)) return '限速范围为 0–1000000 Mbps，最多两位小数。';
  if (!Number.isInteger(rule.connection_limit) || rule.connection_limit < 0 || rule.connection_limit > 1000000)
    return '连接数上限需为 0–1000000 的整数。';
  return sourceIPError(rule.ip_limit, rule.ip_filter);
}

const numberPattern = { decimal: /^\d*(?:\.\d{0,2})?$/, integer: /^\d*$/ };

/**
 * 数值格：保留输入中的文本（如「1.」），只把可解析的值交给上层；0 时单位位置显示「不限」（倍率除外）。
 * 外部批量改值时由上层更换 key 重新挂载。
 */
function RuleNumber({
  field,
  value,
  invalid,
  onChange,
}: {
  field: (typeof numberFields)[number];
  value: number | null;
  invalid: boolean;
  onChange: (value: number | null) => void;
}) {
  const [draft, setDraft] = useState(Number.isFinite(value) ? String(value) : '');
  const unlimited = field.key !== 'multiplier' && value === 0;
  return (
    <FieldCell
      label={field.label}
      unit={unlimited ? '不限' : field.unit}
      value={draft}
      inputMode={field.decimal ? 'decimal' : 'numeric'}
      placeholder="0"
      aria-invalid={invalid || undefined}
      onChange={(event) => {
        const raw = event.target.value.trim();
        if (!numberPattern[field.decimal ? 'decimal' : 'integer'].test(raw)) return;
        setDraft(raw);
        onChange(raw === '' ? null : Number(raw));
      }}
    />
  );
}

/** 计费倍率：与计费模式同一行的行内输入，同样保留输入文本，只把可解析的值交给上层。 */
function MultiplierInput({
  value,
  label,
  invalid,
  onChange,
}: {
  value: number | null;
  label: string;
  invalid: boolean;
  onChange: (value: number | null) => void;
}) {
  const [draft, setDraft] = useState(Number.isFinite(value) ? String(value) : '');
  return (
    <span className="flex items-center gap-1.5 text-12 text-fg-3">
      计费倍率
      <InlineInput
        inputMode="decimal"
        value={draft}
        placeholder="1"
        aria-label={label}
        aria-invalid={invalid || undefined}
        className="w-16 text-center"
        onChange={(event) => {
          const raw = event.target.value.trim();
          if (!numberPattern.decimal.test(raw)) return;
          setDraft(raw);
          onChange(raw === '' ? null : Number(raw));
        }}
      />
      <span aria-hidden="true">×</span>
    </span>
  );
}

function formula(rule: RuleDraft, plan: ProxyPlan) {
  const mode = rule.traffic_mode ?? plan.traffic_mode;
  const multiplier = Number.isFinite(rule.multiplier) ? rule.multiplier : '?';
  const cap =
    rule.traffic_limit_gb !== null && rule.traffic_limit_gb > 0 ? ` ≤ ${rule.traffic_limit_gb} GiB` : ' · 不限额度';
  return `计费 =（${directionLabels[rule.traffic_direction ?? 'total']}）× ${modeFactor(mode)} × ${multiplier}${cap}`;
}

type Bulk = Record<NumberKey, string> & {
  traffic_direction: Direction | 'keep';
  traffic_mode: TrafficMode | 'inherit' | 'keep';
};
const emptyBulk: Bulk = {
  traffic_limit_gb: '',
  multiplier: '',
  speed_limit_mbps: '',
  connection_limit: '',
  ip_limit: '',
  traffic_direction: 'keep',
  traffic_mode: 'keep',
};

/** 批量设置：留空 / 「不改」的项保持各入站原值，应用后各入站仍可单独调整。 */
function BulkEditor({
  count,
  plan,
  onApply,
}: {
  count: number;
  plan: ProxyPlan;
  onApply: (patch: Partial<RuleDraft>) => void;
}) {
  const [bulk, setBulk] = useState<Bulk>(emptyBulk);
  const patch: Partial<RuleDraft> = {};
  for (const field of numberFields) if (bulk[field.key] !== '') patch[field.key] = Number(bulk[field.key]);
  if (bulk.traffic_direction !== 'keep') patch.traffic_direction = bulk.traffic_direction;
  if (bulk.traffic_mode !== 'keep') patch.traffic_mode = bulk.traffic_mode === 'inherit' ? null : bulk.traffic_mode;
  const changes = Object.keys(patch).length;
  return (
    <Disclosure title="批量设置" summary={changes ? `将修改 ${changes} 项` : `应用到全部 ${count} 个入站`}>
      <div className="flex flex-col gap-3">
        <FieldStrip className="grid-cols-2 sm:grid-cols-3 xl:grid-cols-5">
          {numberFields.map((field) => (
            <FieldCell
              key={field.key}
              label={field.label}
              unit={field.unit}
              value={bulk[field.key]}
              placeholder="不改"
              inputMode={field.decimal ? 'decimal' : 'numeric'}
              onChange={(event) => {
                const raw = event.target.value.trim();
                if (numberPattern[field.decimal ? 'decimal' : 'integer'].test(raw))
                  setBulk({ ...bulk, [field.key]: raw });
              }}
            />
          ))}
        </FieldStrip>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-12 text-fg-3">
          <span className="flex items-center gap-2">
            统计方向
            <SegmentFilter
              label="批量统计方向"
              value={bulk.traffic_direction}
              onChange={(traffic_direction) => setBulk({ ...bulk, traffic_direction })}
              options={[
                { value: 'keep', label: '不改' },
                ...(Object.keys(directionLabels) as Direction[]).map((value) => ({
                  value,
                  label: directionLabels[value],
                })),
              ]}
            />
          </span>
          <span className="flex items-center gap-2">
            计费模式
            <SegmentFilter
              label="批量计费模式"
              value={bulk.traffic_mode}
              onChange={(traffic_mode) => setBulk({ ...bulk, traffic_mode })}
              options={[
                { value: 'keep', label: '不改' },
                { value: 'inherit', label: `继承 ${modeLabel(plan.traffic_mode)}` },
                { value: 'oneway', label: '单向 ×1' },
                { value: 'twoway', label: '双向 ×2' },
              ]}
            />
          </span>
          <Button
            size="sm"
            variant="primary"
            className="ml-auto"
            disabled={!changes}
            onClick={() => {
              onApply(patch);
              setBulk(emptyBulk);
            }}
          >
            应用到 {count} 个入站
          </Button>
        </div>
      </div>
    </Disclosure>
  );
}

/** 单个入站的配置卡：标题行（服务器 / 入站 / 协议 / 状态）→ 用量限制四格 → 来源名单 → 统计方向 → 计费模式与倍率 → 计费公式。 */
function RuleCard({
  rule,
  option,
  plan,
  version,
  relayOptions,
  relayLoading,
  relayError,
  onChange,
  onRemove,
}: {
  rule: RuleDraft;
  option: InboundOption | undefined;
  plan: ProxyPlan;
  version: number;
  relayOptions: RelayForwardOption[];
  relayLoading: boolean;
  relayError: boolean;
  onChange: (patch: Partial<RuleDraft>) => void;
  onRemove: () => void;
}) {
  const status = option ? syncLabel(option) : null;
  const issue = ruleError(rule);
  const relayCount = rule.relay_forwards?.length ?? 0;
  return (
    <section
      aria-label={option ? `${option.serverName} ${option.tag}` : rule.key}
      className={cn(
        'flex flex-col overflow-hidden rounded-card bg-raised shadow-[inset_0_0_0_1px_var(--line)]',
        issue && 'shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--data-rose)_45%,transparent)]',
      )}
    >
      <header className="flex items-center gap-3 border-b border-line-subtle bg-inset/40 py-2.5 pr-2.5 pl-3.5">
        {option && (
          <span className="flex size-8 shrink-0 items-center justify-center rounded-control bg-raised shadow-[inset_0_0_0_1px_var(--line-subtle)]">
            <CountryFlag country={option.country} className="size-4" />
          </span>
        )}
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h3 className="flex min-w-0 items-center gap-2 text-13 font-medium">
            <span className="truncate">{option ? option.serverName : '入站已删除'}</span>
            {option && (
              <Pill mono>
                {protocolLabels[option.protocol]} · {option.port}
              </Pill>
            )}
            {relayCount > 0 && <Pill tone="violet">中转 +{relayCount}</Pill>}
          </h3>
          <p className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-12 text-fg-3">
            <span className="truncate font-mono text-11">{option?.tag ?? rule.key}</span>
            {option && status ? (
              <>
                <span aria-hidden="true" className={cn('ml-1 size-1.5 rounded-full', status.dot)} />
                <span className={status.tone}>{status.text}</span>
                {!option.enabled && <span>· 入站已停用</span>}
                {option.authError && <span className="text-rose">· {option.authError}</span>}
              </>
            ) : (
              <span>· 服务器或入站已被删除，关联仍保留；不再需要时请移除。</span>
            )}
          </p>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={`移除 ${option?.tag ?? rule.key}`}
          className="text-fg-3 hover:text-rose"
          onClick={onRemove}
        >
          <HugeiconsIcon aria-hidden="true" icon={Trash2} />
        </Button>
      </header>

      <div className="flex flex-col gap-3 p-3.5">
        <InboundFieldRow label="用量限制">
          <FieldStrip className="grid-cols-2 sm:grid-cols-4">
            {limitFields.map((field) => (
              <RuleNumber
                key={`${field.key}-${version}`}
                field={field}
                value={rule[field.key]}
                invalid={Boolean(issue) && ruleError({ ...newRule(rule.key), [field.key]: rule[field.key] }) !== null}
                onChange={(value) => onChange({ [field.key]: value })}
              />
            ))}
          </FieldStrip>
        </InboundFieldRow>
        <InboundFieldRow label="来源名单">
          <SourceFilterField
            filter={rule.ip_filter}
            onFilter={(ip_filter) => onChange({ ip_filter: ip_filter ?? disabledFilter })}
          />
        </InboundFieldRow>
        <RelayForwardsField
          targetKey={rule.key}
          options={relayOptions}
          loading={relayLoading}
          error={relayError}
          value={rule.relay_forwards ?? []}
          ipLimit={rule.ip_limit}
          ipFilter={rule.ip_filter}
          onChange={(relay_forwards) => onChange({ relay_forwards })}
        />
        <InboundFieldRow label="统计方向">
          <SegmentFilter
            label="计费统计方向"
            value={rule.traffic_direction ?? 'total'}
            onChange={(traffic_direction) => onChange({ traffic_direction })}
            options={(Object.keys(directionLabels) as Direction[]).map((value) => ({
              value,
              label: directionLabels[value],
            }))}
          />
        </InboundFieldRow>
        <InboundFieldRow label="计费模式">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <SegmentFilter
              label="计费模式"
              value={rule.traffic_mode ?? 'inherit'}
              onChange={(value) => onChange({ traffic_mode: value === 'inherit' ? null : value })}
              options={[
                { value: 'inherit', label: `继承 ${modeLabel(plan.traffic_mode)}` },
                { value: 'oneway', label: '单向 ×1' },
                { value: 'twoway', label: '双向 ×2' },
              ]}
            />
            <MultiplierInput
              key={`multiplier-${version}`}
              value={rule.multiplier}
              label={`${option?.tag ?? rule.key} 计费倍率`}
              invalid={Boolean(issue) && ruleError({ ...newRule(rule.key), multiplier: rule.multiplier }) !== null}
              onChange={(multiplier) => onChange({ multiplier })}
            />
          </div>
        </InboundFieldRow>
      </div>

      <p
        className={cn(
          'border-t border-line-subtle bg-inset/40 px-3.5 py-2 font-mono text-11',
          issue ? 'text-rose' : 'text-fg-3',
        )}
      >
        {issue ?? formula(rule, plan)}
      </p>
    </section>
  );
}

/**
 * 管理入站：左侧按服务器搜索 / 勾选入站（可整台全选），右侧为已选入站的配置卡；
 * 两个以上入站时可展开「批量设置」一次改额度、倍率、限速、连接数、历史 IP 上限、统计方向与计费模式。
 */
export function PlanInboundsSheet({
  plan,
  options,
  onClose,
}: {
  plan: ProxyPlan;
  options: InboundOption[];
  onClose: () => void;
}) {
  const [rules, setRules] = useState<RuleDraft[]>(plan.inbounds);
  const [error, setError] = useState<string | null>(null);
  const relayQuery = useRelayForwards();
  const relayOptions = relayQuery.data ?? [];
  const { mutate: saveInbounds, isPending: saving } = useMutation({
    mutationFn: (inbounds: PlanInbound[]) => planActions.patchPlan(plan.id, { inbounds }, plan.updated_at),
    onSuccess: () => onClose(),
    onError: (reason) => setError(errorMessage(reason, '保存失败')),
  });
  const [query, setQuery] = useState('');
  // 批量应用后递增，使数值格按新值重新挂载
  const [version, setVersion] = useState(0);
  const selected = new Set(rules.map((rule) => rule.key));
  const order = new Map(options.map((option, index) => [option.key, index]));
  const sorted = [...rules].sort(
    (a, b) => (order.get(a.key) ?? Number.MAX_SAFE_INTEGER) - (order.get(b.key) ?? Number.MAX_SAFE_INTEGER),
  );

  const needle = query.trim().toLowerCase();
  const matches = (option: InboundOption) =>
    !needle ||
    [option.serverName, option.tag, protocolLabels[option.protocol], String(option.port)].some((text) =>
      text.toLowerCase().includes(needle),
    );
  const servers = [...new Map(options.map((option) => [option.serverId, option])).values()]
    .map((server) => ({
      server,
      all: options.filter((option) => option.serverId === server.serverId),
      inbounds: options.filter((option) => option.serverId === server.serverId && matches(option)),
    }))
    .filter((group) => group.inbounds.length > 0);

  const add = (list: InboundOption[]) =>
    setRules((current) => [
      ...current,
      ...list
        .filter((option) => !option.authError && !current.some((rule) => rule.key === option.key))
        .map((option) => newRule(option.key)),
    ]);
  const remove = (keys: string[]) => setRules((current) => current.filter((rule) => !keys.includes(rule.key)));
  const toggle = (option: InboundOption) => {
    setError(null);
    if (selected.has(option.key)) remove([option.key]);
    else add([option]);
  };
  const change = (key: string, patch: Partial<RuleDraft>) => {
    setRules((current) => current.map((rule) => (rule.key === key ? { ...rule, ...patch } : rule)));
    setError(null);
  };

  const invalid = sorted.filter((rule) => ruleError(rule)).length;
  const serverCount = new Set(
    sorted.map((rule) => options.find((option) => option.key === rule.key)?.serverId ?? rule.key),
  ).size;
  const limited = sorted.filter((rule) => rule.traffic_limit_gb !== null && rule.traffic_limit_gb > 0).length;

  async function submit() {
    const first = sorted.find((rule) => ruleError(rule));
    if (first) {
      const option = options.find((item) => item.key === first.key);
      return setError(`${option ? `${option.serverName} · ${option.tag}` : first.key}：${ruleError(first)}`);
    }
    if (!rules.length && plan.inbounds.length) {
      const ok = await confirmDialog({
        title: '清空入站授权？',
        description: '保存空列表会撤销此套餐全部用户的访问授权。',
        confirmText: '仍然保存',
        variant: 'warning',
      });
      if (!ok) return;
    }
    if (saving) return;
    saveInbounds(
      sorted.map((rule) => ({
        ...rule,
        relay_forwards: rule.relay_forwards ?? [],
        traffic_limit_gb: Number(rule.traffic_limit_gb),
        multiplier: Number(rule.multiplier),
        speed_limit_mbps: Number(rule.speed_limit_mbps),
        connection_limit: Number(rule.connection_limit),
        ip_limit: Number(rule.ip_limit),
        ip_filter: cleanFilter(rule.ip_filter),
      })),
    );
  }

  return (
    <EditorSheet
      open
      wide
      onOpenChange={(open) => !open && onClose()}
      title={`管理入站 · ${plan.name}`}
      description="额度、倍率、限速、连接数与历史 IP 按「每位用户 × 每个入站」独立执行，0 表示不限。HTTP / Mixed 关联后关闭匿名访问；SS 2022 使用独立用户密钥。"
      icon={Network}
      error={error}
      submitLabel={saving ? '保存中…' : `保存 ${rules.length} 个入站`}
      onSubmit={submit}
    >
      <dl className="grid shrink-0 grid-cols-2 overflow-hidden rounded-card bg-raised shadow-[inset_0_0_0_1px_var(--line)] sm:grid-cols-4 [&>div+div]:border-l [&>div+div]:border-line-subtle">
        {[
          ['已选入站', `${rules.length}`],
          ['涉及服务器', `${serverCount}`],
          ['限额入站', `${limited} / ${rules.length}`],
          ['套餐计费', modeLabel(plan.traffic_mode)],
        ].map(([label, value]) => (
          <div key={label} className="flex min-w-0 flex-col gap-0.5 px-3.5 py-2.5 max-sm:[&:nth-child(3)]:border-l-0">
            <dt className="text-11 text-fg-3">{label}</dt>
            <dd className="truncate text-14 font-medium text-fg tnum">{value}</dd>
          </div>
        ))}
      </dl>

      <div className="grid min-w-0 items-start gap-4 lg:grid-cols-[17rem_minmax(0,1fr)]">
        <nav
          aria-label="服务器与入站"
          className="flex max-h-80 flex-col overflow-hidden rounded-card bg-raised shadow-[inset_0_0_0_1px_var(--line)] lg:sticky lg:top-0 lg:max-h-[calc(100dvh-16rem)]"
        >
          <div className="shrink-0 border-b border-line-subtle p-2">
            <TableSearch
              value={query}
              onChange={setQuery}
              label="搜索入站"
              placeholder="服务器、标签、协议或端口"
              shortcut={false}
              className="w-full"
            />
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5">
            {options.length === 0 && <p className="px-2 py-3 text-12 text-fg-3">还没有服务器入站。</p>}
            {options.length > 0 && servers.length === 0 && (
              <p className="px-2 py-3 text-12 text-fg-3">没有匹配的入站。</p>
            )}
            {servers.map(({ server, all, inbounds }) => {
              const pickable = inbounds.filter((option) => !option.authError);
              const count = all.filter((option) => selected.has(option.key)).length;
              const allOn = pickable.length > 0 && pickable.every((option) => selected.has(option.key));
              const status = syncLabel(server);
              return (
                <div key={server.serverId} className="flex flex-col pb-1">
                  <div className="flex h-8 items-center gap-2 px-2 text-13">
                    <CountryFlag country={server.country} className="size-3.5" />
                    <span className="min-w-0 flex-1 truncate font-medium">{server.serverName}</span>
                    <span
                      aria-hidden="true"
                      title={status.text}
                      className={cn('size-1.5 shrink-0 rounded-full', status.dot)}
                    />
                    <span className="text-11 text-fg-3 tnum">{count ? `${count}/${all.length}` : all.length}</span>
                    {pickable.length > 1 && (
                      <button
                        type="button"
                        className="rounded-xs px-1 text-11 text-accent-text hover:underline"
                        onClick={() => (allOn ? remove(pickable.map((option) => option.key)) : add(pickable))}
                      >
                        {allOn ? '取消' : '全选'}
                      </button>
                    )}
                  </div>
                  <ul className="ml-[18px] flex flex-col gap-px border-l border-line-subtle pl-1.5">
                    {inbounds.map((option) => {
                      const checked = selected.has(option.key);
                      const disabled = !checked && Boolean(option.authError);
                      return (
                        <li key={option.key}>
                          <label
                            title={
                              option.authError || `${option.tag} · ${protocolLabels[option.protocol]}:${option.port}`
                            }
                            className={cn(
                              'flex h-7 w-full min-w-0 cursor-pointer items-center gap-2 rounded-xs px-1.5 text-12 has-focus-visible:ring-2 has-focus-visible:ring-accent',
                              checked ? 'bg-accent-soft text-fg' : 'text-fg-2 hover:bg-hover',
                              disabled && 'cursor-not-allowed opacity-50 hover:bg-transparent',
                            )}
                          >
                            <input
                              type="checkbox"
                              className="sr-only"
                              checked={checked}
                              disabled={disabled}
                              onChange={() => toggle(option)}
                            />
                            <span
                              aria-hidden
                              className={cn(
                                'flex size-3.5 shrink-0 items-center justify-center rounded-xs',
                                checked ? 'bg-accent text-on-accent' : 'shadow-[inset_0_0_0_1px_var(--line-strong)]',
                              )}
                            >
                              {checked && (
                                <HugeiconsIcon aria-hidden="true" icon={Check} className="size-2.5" strokeWidth={3} />
                              )}
                            </span>
                            <span className="min-w-0 flex-1 truncate font-mono text-11">{option.tag}</span>
                            <span className="shrink-0 text-11 text-fg-3 tnum">
                              {protocolLabels[option.protocol]} · {option.port}
                            </span>
                          </label>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              );
            })}
          </div>
        </nav>

        <div className="flex min-w-0 flex-col gap-3">
          {rules.length === 0 ? (
            <EmptyState
              icon={Network}
              title="还没有关联入站"
              description="从左侧勾选服务器入站开始配置。保存空列表会撤销此套餐的访问授权。"
            />
          ) : (
            <>
              <div className="flex items-center justify-between gap-3 text-12 text-fg-3">
                <span>
                  已选 {rules.length} 个入站
                  {invalid > 0 && <span className="text-rose"> · {invalid} 个配置有误</span>}
                </span>
                <Button size="xs" variant="ghost" className="text-fg-3" onClick={() => setRules([])}>
                  清空
                </Button>
              </div>
              {rules.length > 1 && (
                <div className="rounded-card bg-raised px-3.5 py-2.5 shadow-[inset_0_0_0_1px_var(--line)]">
                  <BulkEditor
                    count={rules.length}
                    plan={plan}
                    onApply={(patch) => {
                      setRules((current) => current.map((rule) => ({ ...rule, ...patch })));
                      setVersion((value) => value + 1);
                      setError(null);
                    }}
                  />
                </div>
              )}
              {sorted.map((rule) => (
                <RuleCard
                  key={rule.key}
                  rule={rule}
                  option={options.find((item) => item.key === rule.key)}
                  plan={plan}
                  version={version}
                  relayOptions={relayOptions}
                  relayLoading={relayQuery.isPending}
                  relayError={relayQuery.isError}
                  onChange={(patch) => change(rule.key, patch)}
                  onRemove={() => remove([rule.key])}
                />
              ))}
            </>
          )}
        </div>
      </div>
    </EditorSheet>
  );
}
