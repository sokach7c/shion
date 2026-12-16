import { ArrowRight01Icon as ArrowRight, BellIcon as Bell, Search01Icon as Search } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useMemo, useState } from 'react';
import { createAlertRuleApi, updateAlertRuleApi } from '@/apis/alerts';
import { listClientsApi } from '@/apis/clients';
import { LoadingText } from '@/components/feedback/loading';
import {
  ComposeCard,
  ComposeForm,
  ComposeHeader,
  ComposeSection,
  ComposeTitle,
  Disclosure,
  InlineInput,
  optionChip,
  optionIdle,
  optionOn,
  Sentence,
  StatusToggle,
  SubmitKbd,
} from '@/components/form/compose';
import { FormDialogFooter } from '@/components/form/controls';
import { FormDialogBody, FormDialogContent } from '@/components/form/form-dialog';
import { EditorSheet } from '@/components/panels/settings';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { DialogRoot } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { SegmentFilter } from '@/components/ui/segmented';
import { toast } from '@/components/ui/toast';
import { cn } from '@/lib/utils';
import type { MetricCatalog, Rule } from '@/services/alerts/model';
import { queryKeys } from '@/services/query-keys';
import { errorMessage } from '@/utils/errors';
import { groupOf, metricIcon, ruleGroups } from './meta';
import {
  conditionText,
  durationOptions,
  MAX_RULE_CLIENTS,
  metricName,
  metricUnit,
  ruleBody,
  thresholdText,
} from './model';
import { TemplateEditor } from './template-editor';

type Scope = 'all' | 'some';

function validate(draft: Rule, scope: Scope, metrics: MetricCatalog): string | null {
  const name = draft.name.trim();
  if (name.length > 100) return '规则名称最多 100 个字符。';
  if (draft.metric !== 'offline') {
    if (!/^\d+(\.\d{1,2})?$/.test(draft.threshold.trim())) return '阈值须为非负数，最多两位小数。';
    if (metricUnit(metrics, draft.metric) === '%' && Number(draft.threshold) > 100) return '百分比阈值范围为 0–100。';
  }
  if (scope === 'some' && draft.client_ids.length === 0) return '请至少选择一个节点，或改为全部节点。';
  if (draft.client_ids.length > MAX_RULE_CLIENTS) return `最多指定 ${MAX_RULE_CLIENTS} 个节点。`;
  return null;
}

function ClientPicker({ value, onChange }: { value: string[]; onChange: (ids: string[]) => void }) {
  const [search, setSearch] = useState('');
  const nodes = useQuery({
    queryKey: queryKeys.clients.all,
    queryFn: ({ signal }) => listClientsApi(signal),
  });
  const selected = new Set(value);
  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (nodes.data ?? []).filter((n) => !q || n.name.toLowerCase().includes(q) || n.id.includes(q));
  }, [nodes.data, search]);
  const known = new Set((nodes.data ?? []).map((n) => n.id));
  const missing = value.filter((id) => nodes.data && !known.has(id));

  if (nodes.isPending) return <LoadingText>正在加载节点…</LoadingText>;
  if (nodes.error)
    return (
      <p role="alert" className="flex items-center gap-2 text-12 text-rose">
        节点加载失败
        <Button size="xs" variant="outline" onClick={() => void nodes.refetch()}>
          重试
        </Button>
      </p>
    );

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <span className="relative flex min-w-0 flex-1 items-center">
          <HugeiconsIcon
            icon={Search}
            className="pointer-events-none absolute left-2.5 size-3.5 text-fg-3"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <Input
            aria-label="搜索节点"
            placeholder="搜索节点名称…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="pl-8"
          />
        </span>
        <Button
          size="sm"
          variant="ghost"
          disabled={!rows.length}
          onClick={() => onChange([...new Set([...value, ...rows.map((n) => n.id)])].slice(0, MAX_RULE_CLIENTS))}
        >
          全选结果
        </Button>
        <Button size="sm" variant="ghost" disabled={!value.length} onClick={() => onChange([])}>
          清空
        </Button>
      </div>
      <ul className="max-h-60 overflow-y-auto overscroll-contain rounded-control bg-inset/60 p-1 shadow-[inset_0_0_0_1px_var(--line-subtle)]">
        {rows.length === 0 && (
          <li className="px-2.5 py-3 text-center text-12 text-fg-3">
            {nodes.data.length ? '没有匹配的节点' : '还没有节点'}
          </li>
        )}
        {rows.map((n) => {
          const on = selected.has(n.id);
          const full = !on && value.length >= MAX_RULE_CLIENTS;
          return (
            <li key={n.id}>
              {/* biome-ignore lint/a11y/noLabelWithoutControl: the Base UI checkbox inside is the labelled control */}
              <label
                className={cn(
                  'flex h-8 items-center gap-2.5 rounded-control px-2.5 text-13 hover:bg-hover',
                  full && 'opacity-45',
                )}
              >
                <Checkbox
                  checked={on}
                  disabled={full}
                  onCheckedChange={(checked) =>
                    onChange(checked ? [...value, n.id] : value.filter((id) => id !== n.id))
                  }
                />
                <span className={cn('min-w-0 flex-1 truncate', on ? 'text-fg' : 'text-fg-2')}>{n.name}</span>
              </label>
            </li>
          );
        })}
      </ul>
      <p className="text-12 text-fg-3">
        已选 <span className="text-fg tnum">{value.length}</span> / {MAX_RULE_CLIENTS} 个节点
        {missing.length > 0 && <span className="text-amber">，其中 {missing.length} 个已不存在（保存时保留编号）</span>}
      </p>
    </div>
  );
}

/** 未填写名称时的建议名称，例如「CPU 使用率 > 80%」「节点离线」。 */
export function suggestedName(metrics: MetricCatalog, draft: Pick<Rule, 'metric' | 'operator' | 'threshold'>) {
  if (draft.metric === 'offline') return '节点离线';
  const condition = thresholdText(metrics, { ...draft, threshold: draft.threshold.trim() || '?' });
  return `${metricName(metrics, draft.metric)} ${condition}`;
}

const thresholdPresets = ['50', '70', '80', '90', '95', '100'];
const durationSegments = durationOptions.map((o) => ({
  value: o.value,
  label: o.value === '0' ? '立即' : `${Number(o.value) / 60} 分`,
}));

/** 指标选择：按类别分组的单选卡片。 */
function MetricPicker({
  metrics,
  value,
  onChange,
}: {
  metrics: MetricCatalog;
  value: string;
  onChange: (metric: string) => void;
}) {
  const keys = Object.keys(metrics);
  const groups = [...ruleGroups, { id: 'other', label: '其他', match: () => false }]
    .map((group) => ({ ...group, items: keys.filter((key) => groupOf(key) === group.id) }))
    .filter((group) => group.items.length > 0);
  return (
    <div className="flex flex-col gap-2.5">
      {groups.map((group) => (
        <fieldset key={group.id} className="flex min-w-0 flex-col gap-1.5">
          <legend className="mb-1.5 text-11 text-fg-3">{group.label}</legend>
          <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
            {group.items.map((key) => {
              const on = key === value;
              return (
                <button
                  key={key}
                  type="button"
                  aria-pressed={on}
                  onClick={() => onChange(key)}
                  title={metrics[key]}
                  className={cn(optionChip, 'h-9', on ? optionOn : optionIdle)}
                >
                  <HugeiconsIcon
                    icon={metricIcon(key)}
                    className={cn('size-3.5 shrink-0', on ? 'text-accent-text' : 'text-fg-3')}
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                  <span className={cn('min-w-0 flex-1 truncate text-12', on ? 'font-medium text-fg' : 'text-fg-2')}>
                    {metricName(metrics, key)}
                  </span>
                  {metricUnit(metrics, key) && (
                    <span className="shrink-0 text-10 text-fg-4">{metricUnit(metrics, key)}</span>
                  )}
                </button>
              );
            })}
          </div>
        </fieldset>
      ))}
    </div>
  );
}

/** 通知流程：触发与恢复两条小时间线，直观说明条件、持续时间与通知时机。 */
function NotifyFlow({ draft, metrics, scope }: { draft: Rule; metrics: MetricCatalog; scope: Scope }) {
  const offline = draft.metric === 'offline';
  const steps = [
    {
      tone: 'bg-rose',
      label: '触发',
      parts: [
        offline ? '节点离线' : suggestedName(metrics, draft),
        draft.duration ? `持续 ${draft.duration / 60} 分钟` : '立即',
        '发送告警通知',
      ],
    },
    {
      tone: 'bg-teal',
      label: '恢复',
      parts: [
        offline ? '重新上线' : '条件不再满足',
        draft.recovery ? `持续 ${draft.recovery / 60} 分钟` : '立即',
        '发送恢复通知',
      ],
    },
  ];
  return (
    <div className="flex flex-col gap-2 rounded-control bg-inset/60 px-3 py-2.5 shadow-[inset_0_0_0_1px_var(--line-subtle)]">
      {steps.map((step) => (
        <div key={step.label} className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-12 text-fg-2">
          <span className="inline-flex w-12 shrink-0 items-center gap-1.5 font-medium text-fg">
            <span aria-hidden="true" className={cn('size-1.5 rounded-full', step.tone)} />
            {step.label}
          </span>
          {step.parts.map((part, index) => (
            <span key={part} className="inline-flex items-center gap-1.5">
              {index > 0 && (
                <HugeiconsIcon icon={ArrowRight} className="size-3 text-fg-4" strokeWidth={2} aria-hidden="true" />
              )}
              <span className={index === 0 ? 'text-fg' : undefined}>{part}</span>
            </span>
          ))}
        </div>
      ))}
      <p className="text-11 text-fg-3">
        {scope === 'all' ? '适用全部节点（含之后新增的节点）' : `适用所选 ${draft.client_ids.length} 个节点`}
        ，每个节点、每个维度（如单块磁盘、单个网卡）独立判断；无有效数据不视为恢复。
        {offline && '主控重启后有 90 秒接入等待期。'}
      </p>
    </div>
  );
}

function RuleFields({
  draft,
  set,
  scope,
  setScope,
  metrics,
}: {
  draft: Rule;
  set: (patch: Partial<Rule>) => void;
  scope: Scope;
  setScope: (scope: Scope) => void;
  metrics: MetricCatalog;
}) {
  const offline = draft.metric === 'offline';
  const unit = metricUnit(metrics, draft.metric);
  const percentage = unit === '%';
  const custom = Object.values(draft.notification_templates ?? {}).filter((v) => v?.trim()).length;
  return (
    <>
      <ComposeCard>
        <ComposeTitle
          aria-label="规则名称"
          maxLength={100}
          placeholder={`规则名称，留空使用「${suggestedName(metrics, draft)}」`}
          value={draft.name}
          onChange={(e) => set({ name: e.target.value })}
        />
        <div className="flex items-center gap-2 px-3 pb-2.5">
          <StatusToggle
            label="启用规则"
            checked={draft.enabled}
            onCheckedChange={(enabled) => set({ enabled })}
            on="已启用"
            off="未启用"
          />
          <span className="min-w-0 truncate text-11 text-fg-3">
            {draft.enabled ? '主控每 30 秒评估一次' : '保存后不评估；停用会关闭未结束的告警'}
          </span>
        </div>
      </ComposeCard>

      <ComposeSection label="监控指标">
        <MetricPicker metrics={metrics} value={draft.metric} onChange={(metric) => set({ metric })} />
      </ComposeSection>

      <ComposeSection label="触发条件">
        <div className="flex flex-col gap-3">
          {!offline && (
            <div className="flex flex-col gap-2">
              <Sentence>
                <span className="font-medium text-fg">{metricName(metrics, draft.metric)}</span>
                <SegmentFilter
                  label="比较方式"
                  value={draft.operator}
                  onChange={(operator) => set({ operator })}
                  options={[
                    { value: 'gt', label: '大于' },
                    { value: 'gte', label: '大于等于' },
                    { value: 'lt', label: '小于' },
                    { value: 'lte', label: '小于等于' },
                  ]}
                />
                <InlineInput
                  inputMode="decimal"
                  aria-label="阈值"
                  value={draft.threshold}
                  onChange={(e) => set({ threshold: e.target.value })}
                  className="w-24 text-right"
                />
                {unit && <span className="text-fg-3">{unit}</span>}
              </Sentence>
              {percentage && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-11 text-fg-3">常用</span>
                  {thresholdPresets.map((value) => (
                    <button
                      key={value}
                      type="button"
                      aria-pressed={draft.threshold.trim() === value}
                      onClick={() => set({ threshold: value })}
                      className={cn(
                        'h-6 rounded-pill px-2 text-11 tnum transition-colors outline-none focus-visible:outline-2 focus-visible:outline-accent',
                        draft.threshold.trim() === value
                          ? 'bg-accent-soft font-medium text-accent-text'
                          : 'text-fg-2 shadow-[inset_0_0_0_1px_var(--line)] hover:text-fg',
                      )}
                    >
                      {value}%
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-2 text-13 text-fg-2">
            <span>{offline ? '离线持续' : '持续满足'}</span>
            <SegmentFilter
              label="触发持续时间"
              value={String(draft.duration)}
              onChange={(v) => set({ duration: Number(v) })}
              options={durationSegments}
            />
            <span>{offline ? '上线持续' : '恢复持续'}</span>
            <SegmentFilter
              label="恢复持续时间"
              value={String(draft.recovery)}
              onChange={(v) => set({ recovery: Number(v) })}
              options={durationSegments}
            />
          </div>
          <NotifyFlow draft={draft} metrics={metrics} scope={scope} />
        </div>
      </ComposeSection>

      <ComposeSection
        label="适用节点"
        help="全部节点包含之后新增的节点；维护中或停用的节点暂停评估。"
        aside={
          <SegmentFilter
            label="适用范围"
            value={scope}
            onChange={setScope}
            options={[
              { value: 'all', label: '全部节点' },
              { value: 'some', label: '指定节点' },
            ]}
          />
        }
      >
        {scope === 'some' ? (
          <ClientPicker value={draft.client_ids} onChange={(client_ids) => set({ client_ids })} />
        ) : (
          <p className="text-12 text-fg-3">规则对全部节点生效，之后新增的节点自动纳入。</p>
        )}
      </ComposeSection>

      <Disclosure
        title="自定义通知模板"
        summary={custom ? `已自定义 ${custom} 项` : '使用默认模板'}
        defaultOpen={custom > 0}
      >
        <TemplateEditor
          value={draft.notification_templates}
          onChange={(notification_templates) => set({ notification_templates })}
        />
      </Disclosure>
    </>
  );
}

/** Create (centered dialog) or edit (side sheet) an alert rule. */
export function RuleForm({
  initial,
  metrics,
  onClose,
}: {
  initial: Rule;
  metrics: MetricCatalog;
  onClose: () => void;
}) {
  const cache = useQueryClient();
  const [draft, setDraft] = useState(initial);
  const [scope, setScopeState] = useState<Scope>(initial.client_ids.length ? 'some' : 'all');
  const [kept, setKept] = useState<string[]>(initial.client_ids);
  const [error, setError] = useState('');
  const editing = Boolean(initial.id);
  const mutation = useMutation({
    mutationFn: (body: ReturnType<typeof ruleBody>) =>
      editing ? updateAlertRuleApi(initial.id, body) : createAlertRuleApi(body),
    onSuccess: async () => {
      await Promise.all([
        cache.invalidateQueries({ queryKey: queryKeys.alerts.rules }),
        cache.invalidateQueries({ queryKey: queryKeys.alerts.events }),
      ]);
      toast.success(editing ? '告警规则已保存' : draft.enabled ? '告警规则已创建并启用' : '告警规则已创建（未启用）');
      onClose();
    },
    onError: (e) => setError(errorMessage(e, '保存失败')),
  });
  const busy = mutation.isPending;

  const set = (patch: Partial<Rule>) => {
    setDraft((d) => ({ ...d, ...patch }));
    setError('');
  };
  const setScope = (next: Scope) => {
    setScopeState(next);
    if (next === 'all') {
      setKept(draft.client_ids);
      set({ client_ids: [] });
    } else set({ client_ids: kept });
  };

  async function save() {
    if (busy) return;
    const problem = validate(draft, scope, metrics);
    if (problem) {
      setError(problem);
      return;
    }
    setError('');
    const name = draft.name.trim() || suggestedName(metrics, draft).slice(0, 100);
    // Resolves once settled (errors are shown inline) so the editor wrapper keeps its saving state.
    await mutation.mutateAsync({ ...ruleBody(draft), name, threshold: draft.threshold.trim() }).catch(() => undefined);
  }

  const fields = <RuleFields draft={draft} set={set} scope={scope} setScope={setScope} metrics={metrics} />;

  if (editing)
    return (
      <EditorSheet
        open
        icon={Bell}
        title="编辑告警规则"
        description={draft.name || initial.name}
        onOpenChange={(open) => !open && !busy && onClose()}
        onSubmit={save}
        error={error}
        submitLabel={busy ? '保存中…' : '保存'}
      >
        <div className="flex flex-col gap-5 rounded-card bg-raised p-4 shadow-[inset_0_0_0_1px_var(--line)] [&>*]:shrink-0">
          {fields}
        </div>
        <p className="text-12 text-pretty text-fg-3">
          仅修改名称或通知模板不会重置评估状态；修改条件、启用状态或节点范围会关闭该规则未结束的告警。
        </p>
      </EditorSheet>
    );

  return (
    <DialogRoot open onOpenChange={(open) => !open && !busy && onClose()}>
      <FormDialogContent className="sm:max-w-[680px]">
        <ComposeForm
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            void save();
          }}
        >
          <FormDialogBody className="gap-5 pt-5">
            <ComposeHeader title="新增告警规则" description="针对当前监控数据设置单条件告警，触发与恢复各通知一次。" />
            {fields}
          </FormDialogBody>
          <FormDialogFooter
            error={error}
            message={`${scope === 'all' ? '全部节点' : `${draft.client_ids.length} 个节点`} · ${conditionText(metrics, draft)}`}
          >
            <Button variant="ghost" disabled={busy} onClick={onClose}>
              取消
            </Button>
            <Button type="submit" variant="primary" disabled={busy} aria-busy={busy}>
              {busy ? '保存中…' : '创建规则'}
              <SubmitKbd />
            </Button>
          </FormDialogFooter>
        </ComposeForm>
      </FormDialogContent>
    </DialogRoot>
  );
}
