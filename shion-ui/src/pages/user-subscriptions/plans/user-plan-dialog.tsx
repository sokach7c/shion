import { CheckIcon as Check, PackageIcon as Package, Search01Icon as Search } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useMutation } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { CountryFlag } from '@/components/display/country-flag';
import { Monogram } from '@/components/display/monogram';
import { Pill } from '@/components/display/pill';
import {
  ComposeForm,
  ComposeHeader,
  ComposeSection,
  Disclosure,
  FieldCell,
  FieldDateCell,
  FieldStrip,
  IconInput,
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
import { InboundFieldRow } from '@/features/subscription/inbound-form';
import { SourceFilterField } from '@/features/subscription/source-ip-fields';
import { cn } from '@/lib/utils';
import {
  cleanFilter,
  DAY,
  digitsOnly,
  type IPFilter,
  isInt,
  isPlanDecimal,
  type LimitOverrides,
  localDateTime,
  modeLabel,
  type PlanInbound,
  type ProxyPlan,
  type ProxyUser,
  sourceIPError,
  type UserPlan,
  type UserPlanPayload,
} from '@/services/plans/model';
import { planActions } from '@/services/plans/queries';
import type { InboundOption } from '@/services/xray/generate';
import { protocolLabels } from '@/services/xray/model';
import { useClientInbounds } from '@/services/xray/queries';
import { confirmDialog } from '@/stores/confirmation';
import { hueOf, initialsOf } from '@/utils/avatar';
import { errorMessage } from '@/utils/errors';

/**
 * 分配 / 编辑用户套餐（居中表单弹窗）：选用户、选套餐，再确认有效期与重置规则；用户限制默认收起，展开后逐入站覆盖。
 * 更换套餐不清零共同入站的用量。
 */
export function UserPlanDialog(props: {
  user?: ProxyUser;
  assignment?: UserPlan;
  plans: ProxyPlan[];
  users: ProxyUser[];
  userPlans: UserPlan[];
  onClose: () => void;
}) {
  return (
    <DialogRoot open onOpenChange={(open) => !open && props.onClose()}>
      <FormDialogContent className="sm:max-w-160">
        <UserPlanForm {...props} />
      </FormDialogContent>
    </DialogRoot>
  );
}

function UserChip({ user, on, onSelect }: { user: ProxyUser; on: boolean; onSelect?: () => void }) {
  const content = (
    <>
      <Monogram
        label={user.username}
        initials={initialsOf(user.username)}
        hue={hueOf(user.username)}
        size={24}
        shape="circle"
        className="text-10"
      />
      <span className="flex min-w-0 flex-col">
        <span className="truncate text-13 font-medium text-fg">{user.username}</span>
        <span className={cn('truncate text-11', user.enabled ? 'text-fg-3' : 'text-amber')}>
          {user.enabled ? `UUID ${user.uuid.slice(0, 8)}…` : '已停用'}
        </span>
      </span>
    </>
  );
  if (!onSelect) return <div className={cn(optionChip, 'h-12 cursor-default', optionOn)}>{content}</div>;
  return (
    // biome-ignore lint/a11y/useSemanticElements: 卡片式单选按钮，沿用 button + role=radio 的 ARIA 模式
    <button
      type="button"
      role="radio"
      aria-checked={on}
      onClick={onSelect}
      className={cn(optionChip, 'h-12', on ? optionOn : optionIdle)}
    >
      {content}
    </button>
  );
}

/* ---------------------------------------------------------------- user limits */

type LimitKey = 'traffic_limit_gb' | 'speed_limit_mbps' | 'connection_limit' | 'ip_limit';
/** 个人覆盖的编辑态：数值保留输入文本（如「1.」），空串表示继承套餐；名单 null 表示继承。 */
type OverrideDraft = Record<LimitKey, string> & { ip_filter: IPFilter | null };

/** 与「管理入站」的用量限制同一组字段、同一顺序。 */
const limitFields: { key: LimitKey; label: string; unit: string; decimal: boolean; max: number }[] = [
  { key: 'traffic_limit_gb', label: '流量额度', unit: 'GiB', decimal: true, max: 8388607 },
  { key: 'speed_limit_mbps', label: '限速', unit: 'Mbps', decimal: true, max: 1000000 },
  { key: 'connection_limit', label: '连接数上限', unit: '个', decimal: false, max: 1000000 },
  { key: 'ip_limit', label: '历史 IP 上限', unit: '个', decimal: false, max: 1000000 },
];

const limitPattern = { decimal: /^\d*(?:\.\d{0,2})?$/, integer: /^\d*$/ };

const inheritDraft: OverrideDraft = {
  traffic_limit_gb: '',
  speed_limit_mbps: '',
  connection_limit: '',
  ip_limit: '',
  ip_filter: null,
};

function draftsFrom(overrides: Record<string, LimitOverrides> | undefined): Record<string, OverrideDraft> {
  const text = (value: number | null) => (value === null ? '' : String(value));
  return Object.fromEntries(
    Object.entries(overrides ?? {}).map(([key, limits]) => [
      key,
      {
        traffic_limit_gb: text(limits.traffic_limit_gb),
        speed_limit_mbps: text(limits.speed_limit_mbps),
        connection_limit: text(limits.connection_limit),
        ip_limit: text(limits.ip_limit),
        ip_filter: limits.ip_filter,
      },
    ]),
  );
}

function fieldInvalid(field: (typeof limitFields)[number], text: string) {
  if (text === '') return false;
  const value = Number(text);
  return field.decimal ? !isPlanDecimal(value, field.max) : !isInt(value, 0, field.max);
}

function draftError(draft: OverrideDraft) {
  const field = limitFields.find((item) => fieldInvalid(item, draft[item.key]));
  if (field)
    return field.decimal
      ? `${field.label}需为 0–${field.max} ${field.unit}，最多两位小数。`
      : `${field.label}需为 0–${field.max} 的整数。`;
  return draft.ip_filter ? sourceIPError(0, draft.ip_filter) : null;
}

const overrideCount = (draft: OverrideDraft | undefined) =>
  draft ? limitFields.filter((field) => draft[field.key] !== '').length + (draft.ip_filter ? 1 : 0) : 0;

function toOverrides(draft: OverrideDraft): LimitOverrides {
  const value = (text: string) => (text === '' ? null : Number(text));
  return {
    traffic_limit_gb: value(draft.traffic_limit_gb),
    speed_limit_mbps: value(draft.speed_limit_mbps),
    connection_limit: value(draft.connection_limit),
    ip_limit: value(draft.ip_limit),
    ip_filter: draft.ip_filter ? cleanFilter(draft.ip_filter) : null,
  };
}

const inboundName = (rule: PlanInbound, option: InboundOption | undefined) =>
  option ? `${option.serverName} · ${option.tag}` : rule.key;

/**
 * 单个入站的个人限制：标题行（服务器 / 入站 / 协议 / 覆盖数）→ 用量限制四格 → 来源名单。
 * 留空的格子以占位文字显示套餐值；填 0 表示对此用户不限。
 */
function OverrideCard({
  rule,
  option,
  draft,
  onChange,
  onReset,
}: {
  rule: PlanInbound;
  option: InboundOption | undefined;
  draft: OverrideDraft;
  onChange: (patch: Partial<OverrideDraft>) => void;
  onReset: () => void;
}) {
  const count = overrideCount(draft);
  const issue = draftError(draft);
  const name = inboundName(rule, option);
  return (
    <section
      aria-label={name}
      className={cn(
        'flex shrink-0 flex-col overflow-hidden rounded-card bg-raised shadow-[inset_0_0_0_1px_var(--line)]',
        issue && 'shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--data-rose)_45%,transparent)]',
      )}
    >
      <header className="flex min-h-9 items-center gap-2 border-b border-line-subtle bg-inset/40 py-1 pr-1.5 pl-3">
        {option && <CountryFlag country={option.country} className="size-3.5" />}
        <span className="min-w-0 truncate text-13 font-medium text-fg">{option?.serverName ?? '入站已删除'}</span>
        <span className="min-w-0 truncate font-mono text-11 text-fg-3">{option?.tag ?? rule.key}</span>
        {option && <Pill mono>{protocolLabels[option.protocol]}</Pill>}
        <span className="ml-auto flex shrink-0 items-center gap-1">
          {count > 0 ? (
            <>
              <Pill tone="violet">已覆盖 {count} 项</Pill>
              <Button type="button" variant="ghost" size="xs" className="text-fg-3" onClick={onReset}>
                恢复继承
              </Button>
            </>
          ) : (
            <span className="pr-1.5 text-11 text-fg-3">继承套餐</span>
          )}
        </span>
      </header>
      <div className="flex flex-col gap-3 p-3">
        <InboundFieldRow label="用量限制">
          <FieldStrip className="grid-cols-2 sm:grid-cols-4">
            {limitFields.map((field) => {
              const text = draft[field.key];
              const inherited = rule[field.key];
              return (
                <FieldCell
                  key={field.key}
                  label={field.label}
                  unit={text === '' ? (inherited ? field.unit : undefined) : Number(text) === 0 ? '不限' : field.unit}
                  value={text}
                  placeholder={`继承 ${inherited || '不限'}`}
                  inputMode={field.decimal ? 'decimal' : 'numeric'}
                  aria-label={`${name} ${field.label}`}
                  aria-invalid={fieldInvalid(field, text) || undefined}
                  onChange={(event) => {
                    const raw = event.target.value.trim();
                    if (limitPattern[field.decimal ? 'decimal' : 'integer'].test(raw)) onChange({ [field.key]: raw });
                  }}
                />
              );
            })}
          </FieldStrip>
        </InboundFieldRow>
        <InboundFieldRow label="来源名单">
          <SourceFilterField
            filter={draft.ip_filter}
            inherited={rule.ip_filter}
            onFilter={(ip_filter) => onChange({ ip_filter })}
          />
          {!draft.ip_filter && rule.ip_filter.mode !== 'off' && (
            <p className="text-11 break-all text-fg-3">
              套餐{rule.ip_filter.mode === 'allow' ? '白' : '黑'}名单：{rule.ip_filter.entries.join('、') || '（空）'}
            </p>
          )}
        </InboundFieldRow>
        {issue && (
          <p role="alert" className="text-12 text-rose">
            {issue}
          </p>
        )}
      </div>
    </section>
  );
}

function UserPlanForm({
  user: initialUser,
  assignment,
  plans,
  users,
  userPlans,
  onClose,
}: {
  user?: ProxyUser;
  assignment?: UserPlan;
  plans: ProxyPlan[];
  users: ProxyUser[];
  userPlans: UserPlan[];
  onClose: () => void;
}) {
  const { options } = useClientInbounds();
  const [drafts, setDrafts] = useState(() => draftsFrom(assignment?.limit_overrides));
  // 已有个人覆盖时默认展开；提交时发现覆盖有误也会展开。
  const [limitsOpen, setLimitsOpen] = useState(() =>
    Object.values(draftsFrom(assignment?.limit_overrides)).some((draft) => overrideCount(draft) > 0),
  );
  const [userQuery, setUserQuery] = useState('');
  function updateDraft(key: string, patch: Partial<OverrideDraft>) {
    setDrafts((current) => ({ ...current, [key]: { ...(current[key] ?? inheritDraft), ...patch } }));
    setInvalid(null);
  }
  function resetDraft(key: string) {
    setDrafts((current) => {
      const next = { ...current };
      delete next[key];
      return next;
    });
    setInvalid(null);
  }

  const available = users.filter((user) => !userPlans.some((item) => item.user_id === user.id));
  const keyword = userQuery.trim().toLowerCase();
  const shownUsers = keyword
    ? available.filter((item) => `${item.username} ${item.uuid}`.toLowerCase().includes(keyword))
    : available;
  const [userId, setUserId] = useState(initialUser?.id ?? available[0]?.id ?? '');
  const user = initialUser ?? users.find((item) => item.id === userId);
  const initialPlan = plans.find((plan) => plan.id === assignment?.plan_id);
  const [planId, setPlanId] = useState(assignment?.plan_id ?? '');
  const [startsAt, setStartsAt] = useState(() => (assignment ? localDateTime(assignment.starts_at) : ''));
  const [expiresAt, setExpiresAt] = useState(() => (assignment ? localDateTime(assignment.expires_at) : ''));
  const [isReset, setIsReset] = useState(assignment?.is_reset ?? initialPlan?.is_reset ?? true);
  const [resetDay, setResetDay] = useState(String(assignment?.reset_day ?? initialPlan?.reset_day ?? 1));
  const [invalid, setInvalid] = useState<{ field?: 'time' | 'reset'; message: string } | null>(null);
  const { mutate: save, isPending: saving } = useMutation({
    mutationFn: ({ userId, payload }: { userId: string; payload: UserPlanPayload }) =>
      planActions.assign(userId, payload, assignment?.id),
    onSuccess: () => onClose(),
    onError: (error) => setInvalid({ message: errorMessage(error, '保存失败') }),
  });
  const selectedPlan = plans.find((plan) => plan.id === planId);
  const overridden = selectedPlan?.inbounds.filter((rule) => overrideCount(drafts[rule.key]) > 0).length ?? 0;
  const starts = Date.parse(startsAt);
  const expires = Date.parse(expiresAt);
  const span = Number.isFinite(starts) && Number.isFinite(expires) ? Math.round((expires - starts) / DAY) : null;

  function choosePlan(nextId: string) {
    const plan = plans.find((item) => item.id === nextId);
    setPlanId(nextId);
    setInvalid(null);
    if (!plan) return;
    const original = assignment && nextId === assignment.plan_id;
    setDrafts(original ? draftsFrom(assignment.limit_overrides) : {});
    const from = original ? assignment.starts_at : new Date().toISOString();
    setStartsAt(localDateTime(from));
    setExpiresAt(localDateTime(original ? assignment.expires_at : Date.parse(from) + plan.cycle_days * DAY));
    setIsReset(original ? assignment.is_reset : plan.is_reset);
    setResetDay(String(original ? assignment.reset_day : plan.reset_day));
  }

  /** 快捷时长：从开始时间起算。 */
  function extendFrom(days: number) {
    const from = Number.isFinite(starts) ? starts : Date.now();
    if (!Number.isFinite(starts)) setStartsAt(localDateTime(from));
    setExpiresAt(localDateTime(from + days * DAY));
    setInvalid(null);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    const day = Number(resetDay);
    const issue: typeof invalid = !user
      ? { message: '请选择用户。' }
      : !selectedPlan
        ? { message: '请选择套餐。' }
        : !Number.isFinite(starts) || !Number.isFinite(expires) || expires <= starts
          ? { field: 'time', message: '请填写有效时间，到期时间必须晚于开始时间。' }
          : isReset && !isInt(day, 1, 31)
            ? { field: 'reset', message: '重置日需为 1–31 的整数。' }
            : null;
    if (issue || !user || !selectedPlan) return setInvalid(issue);
    if (assignment && planId !== assignment.plan_id) {
      const ok = await confirmDialog({
        title: '确认更换套餐？',
        description: `将 ${user.username} 的套餐从「${initialPlan?.name ?? '已删除的套餐'}」更换为「${selectedPlan.name}」。共同入站的已用量不清零，UUID 保持不变。`,
        confirmText: '确认更换',
        variant: 'warning',
      });
      if (!ok) return;
    }
    if (saving) return;
    for (const rule of selectedPlan.inbounds) {
      const issue = drafts[rule.key] && draftError(drafts[rule.key]);
      if (issue) {
        setLimitsOpen(true);
        const option = options.find((item) => item.key === rule.key);
        return setInvalid({ message: `${inboundName(rule, option)}：${issue}` });
      }
    }
    // 只提交有覆盖项的入站；未覆盖的入站不写记录，即继承套餐。
    const currentOverrides = Object.fromEntries(
      selectedPlan.inbounds
        .filter((rule) => overrideCount(drafts[rule.key]) > 0)
        .map((rule) => [rule.key, toOverrides(drafts[rule.key])]),
    );
    const payload: UserPlanPayload = {
      limit_overrides: currentOverrides,
      plan_id: planId,
      starts_at: new Date(starts).toISOString(),
      expires_at: new Date(expires).toISOString(),
      is_reset: isReset,
      reset_day: isReset ? day : (assignment?.reset_day ?? selectedPlan.reset_day),
      ...(assignment ? { expected_updated_at: assignment.updated_at } : {}),
    };
    save({ userId: user.id, payload });
  }

  const footer = !user
    ? '选择用户后分配套餐'
    : !user.enabled
      ? '此用户已停用：可以保存关联，但不会获得套餐授权'
      : selectedPlan
        ? `${user.username} → ${selectedPlan.name}${span !== null && span > 0 ? ` · ${span} 天` : ''} · 保存后等待探针拉取授权配置`
        : '选择一个套餐';

  return (
    <ComposeForm onSubmit={(event) => void submit(event)}>
      <FormDialogBody>
        <ComposeHeader
          title={assignment ? `编辑 ${user?.username ?? ''} 的套餐` : '分配套餐'}
          description="每位用户一个套餐；更换套餐或续期不会重置已用量，订阅 UUID 保持不变。"
        />

        <ComposeSection label="用户" help={initialUser ? undefined : '仅显示尚未分配套餐的用户。'}>
          {initialUser ? (
            <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
              <UserChip user={initialUser} on />
            </div>
          ) : available.length ? (
            <>
              {available.length > 6 && (
                <IconInput
                  icon={Search}
                  value={userQuery}
                  onChange={(event) => setUserQuery(event.target.value)}
                  placeholder={`搜索 ${available.length} 位用户的用户名或 UUID`}
                  aria-label="搜索用户"
                />
              )}
              {shownUsers.length ? (
                <div
                  role="radiogroup"
                  aria-label="用户"
                  className="-m-1 grid max-h-[7.5rem] grid-cols-2 gap-1.5 overflow-y-auto p-1 sm:grid-cols-3"
                >
                  {shownUsers.map((item) => (
                    <UserChip
                      key={item.id}
                      user={item}
                      on={item.id === userId}
                      onSelect={() => {
                        setUserId(item.id);
                        setInvalid(null);
                      }}
                    />
                  ))}
                </div>
              ) : (
                <p className="px-1 py-2 text-12 text-fg-3">没有匹配的用户。</p>
              )}
            </>
          ) : (
            <p className="rounded-control bg-inset px-3 py-2.5 text-12 text-fg-3 shadow-[inset_0_0_0_1px_var(--line-subtle)]">
              所有用户都已分配套餐。
            </p>
          )}
        </ComposeSection>

        <ComposeSection label="套餐">
          {plans.length ? (
            <div
              role="radiogroup"
              aria-label="套餐"
              className="-m-1 grid max-h-[10rem] gap-1.5 overflow-y-auto p-1 sm:grid-cols-2"
            >
              {plans.map((plan) => {
                const on = plan.id === planId;
                return (
                  // biome-ignore lint/a11y/useSemanticElements: 卡片式单选按钮，沿用 button + role=radio 的 ARIA 模式
                  <button
                    key={plan.id}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    onClick={() => choosePlan(plan.id)}
                    className={cn(optionChip, 'h-12', on ? optionOn : optionIdle)}
                  >
                    <span
                      aria-hidden="true"
                      className={cn(
                        'flex size-7 shrink-0 items-center justify-center rounded-pill transition-colors',
                        on ? 'bg-accent text-on-accent' : 'bg-raised text-fg-2 shadow-[0_0_0_1px_var(--line)]',
                      )}
                    >
                      {on ? (
                        <HugeiconsIcon aria-hidden="true" icon={Check} className="size-3.5" strokeWidth={2} />
                      ) : (
                        <HugeiconsIcon aria-hidden="true" icon={Package} className="size-3.5" strokeWidth={1.75} />
                      )}
                    </span>
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate text-13 font-medium text-fg">{plan.name}</span>
                      <span className="truncate text-11 text-fg-3 tnum">
                        {plan.cycle_days} 天 · {plan.inbounds.length} 个入站 · {modeLabel(plan.traffic_mode)}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          ) : (
            <p className="rounded-control bg-inset px-3 py-2.5 text-12 text-fg-3 shadow-[inset_0_0_0_1px_var(--line-subtle)]">
              还没有套餐，请先新增套餐。
            </p>
          )}
        </ComposeSection>

        {selectedPlan && (
          <>
            <ComposeSection label="有效期" help="本地时间；切换套餐时按套餐的默认天数重新计算。">
              <FieldStrip className="grid-cols-1 sm:grid-cols-2">
                <FieldDateCell
                  label="开始时间"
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
                <span>从开始时间起</span>
                {[...new Set([selectedPlan.cycle_days, 30, 90, 365])].map((value) => (
                  <ChipToggle key={value} pressed={span === value} onPressedChange={() => extendFrom(value)}>
                    {value} 天
                  </ChipToggle>
                ))}
              </Sentence>
            </ComposeSection>

            <ComposeSection
              label="流量重置"
              aside={
                <StatusToggle
                  checked={isReset}
                  onCheckedChange={setIsReset}
                  label="按月重置流量"
                  on="按月重置"
                  off="不重置"
                />
              }
            >
              {isReset ? (
                <Sentence>
                  <span>每月</span>
                  <InlineInput
                    inputMode="numeric"
                    value={resetDay}
                    onChange={(e) => {
                      if (!digitsOnly(e.target.value)) return;
                      setResetDay(e.target.value);
                      setInvalid(null);
                    }}
                    aria-label="每月重置日"
                    aria-invalid={invalid?.field === 'reset' ? true : undefined}
                    className="w-12 text-center"
                  />
                  <span>日 00:00 UTC 重置已用流量，短月取月末。</span>
                </Sentence>
              ) : (
                <p className="text-13 text-fg-3">已用流量在有效期内累计，不自动清零。</p>
              )}
            </ComposeSection>

            <Disclosure
              title="用户限制"
              summary={
                selectedPlan.inbounds.length === 0
                  ? '套餐尚未关联入站'
                  : overridden
                    ? `${overridden} / ${selectedPlan.inbounds.length} 个入站有个人覆盖`
                    : `全部继承套餐 · ${selectedPlan.inbounds.length} 个入站`
              }
              open={limitsOpen}
              onOpenChange={setLimitsOpen}
            >
              {selectedPlan.inbounds.length === 0 ? (
                <p className="text-13 text-fg-3">此套餐尚未关联入站，可在「管理入站」中关联后再设置个人限制。</p>
              ) : (
                <>
                  <p className="text-12 text-fg-3">
                    只对此用户生效：留空继承套餐的入站设置，填 0 表示不限；每个入站独立计算。
                  </p>
                  {selectedPlan.inbounds.map((rule) => (
                    <OverrideCard
                      key={rule.key}
                      rule={rule}
                      option={options.find((item) => item.key === rule.key)}
                      draft={drafts[rule.key] ?? inheritDraft}
                      onChange={(patch) => updateDraft(rule.key, patch)}
                      onReset={() => resetDraft(rule.key)}
                    />
                  ))}
                </>
              )}
            </Disclosure>
          </>
        )}
      </FormDialogBody>
      <FormDialogFooter error={invalid?.message} message={footer}>
        <Button type="button" variant="ghost" size="sm" onClick={onClose}>
          取消
        </Button>
        <Button type="submit" size="sm" variant="primary" disabled={saving || !user || !plans.length}>
          {assignment ? '保存' : '分配套餐'}
          <SubmitKbd />
        </Button>
      </FormDialogFooter>
    </ComposeForm>
  );
}
