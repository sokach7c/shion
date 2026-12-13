import {
  Building02Icon as Building2,
  GlobeIcon as Globe,
  InternetIcon as Internet,
  Route01Icon as Route,
  TagsIcon as Tags,
} from '@hugeicons/core-free-icons';
import { type FormEvent, useState } from 'react';
import { ColorPicker } from '@/components/form/color-picker';
import {
  ComposeCard,
  ComposeForm,
  ComposeHeader,
  ComposeNote,
  ComposeSection,
  ComposeTitle,
  FieldCell,
  FieldDateCell,
  FieldStrip,
  IconInput,
  InlineInput,
  Sentence,
  StatusToggle,
  SubmitKbd,
} from '@/components/form/compose';
import { ChipToggle, FormDialogFooter, SelectMenu, SuggestInput } from '@/components/form/controls';
import { FormDialogBody, FormDialogContent } from '@/components/form/form-dialog';
import { Button } from '@/components/ui/button';
import { DialogRoot } from '@/components/ui/dialog';
import { SegmentFilter } from '@/components/ui/segmented';
import { useOpenSession, useRetained } from '@/hooks/use-dialog-content';
import {
  type BillingCycle,
  type Client,
  type ClientConfig,
  type ConnectionMode,
  type Currency,
  configOf,
  connectionModeLabels,
  emptyConfig,
  needsAgentAddress,
  normalizeClientDomain,
} from '@/services/clients/model';
import { useLiveClients } from '@/services/clients/queries';
import { errorMessage } from '@/utils/errors';

type Draft = {
  tint: ClientConfig['tint'];
  name: string;
  domain: string;
  notes: string;
  group: string;
  tags: string;
  provider: string;
  routeInfo: string;
  bandwidth: string;
  amount: string;
  currency: Currency;
  cycle: BillingCycle;
  purchaseDate: string;
  expiresAt: string;
  autoRenew: boolean;
  connectionMode: ConnectionMode;
  agentAddress: string;
  showIpv6: boolean;
  enabled: boolean;
  trafficLimit: string;
  blockPercent: string;
  resetDay: string;
  countMode: ClientConfig['trafficCountMode'];
};

type Invalid = { field?: keyof Draft; message?: string };

const resetDayOptions = Array.from({ length: 31 }, (_, index) => ({
  value: String(index + 1),
  label: `${index + 1} 日`,
}));

const pad = (value: number) => String(value).padStart(2, '0');
const toKey = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const todayKey = () => toKey(new Date());

/** 日期加月份；月末日期在短月里取最后一天（1 月 31 日 + 1 月 = 2 月 28 / 29 日）。 */
function addMonths(key: string, months: number) {
  const [y, m, d] = key.split('-').map(Number);
  const last = new Date(y, m - 1 + months + 1, 0).getDate();
  return toKey(new Date(y, m - 1 + months, Math.min(d, last)));
}

const cycleMonths: Record<BillingCycle, number> = { month: 1, quarter: 3, year: 12 };
const cycleNames: Record<BillingCycle, string> = { month: '1 个月', quarter: '1 个季度', year: '1 年' };

/** 到期日快捷项：一个付款周期，以及常见的更长时长。 */
function expiryPresets(cycle: BillingCycle) {
  const base = cycleMonths[cycle];
  return [
    { label: cycleNames[cycle], months: base },
    ...[3, 6, 12, 24]
      .filter((months) => months > base)
      .map((months) => ({
        label: months % 12 === 0 ? `${months / 12} 年` : `${months} 个月`,
        months,
      })),
  ].slice(0, 4);
}
function bytesToGiB(bytes: string | null) {
  if (bytes === null) return '';
  const unit = 1073741824n;
  const hundredths = (BigInt(bytes) * 100n + unit / 2n) / unit;
  const fraction = (hundredths % 100n).toString().padStart(2, '0').replace(/0+$/, '');
  return `${hundredths / 100n}${fraction ? `.${fraction}` : ''}`;
}
function giBToBytes(text: string) {
  if (!text.trim()) return null;
  if (!/^\d+(?:\.\d{1,2})?$/.test(text.trim())) throw new Error('invalid');
  const [whole, fraction = ''] = text.trim().split('.');
  const value =
    ((BigInt(whole) * 10n ** BigInt(fraction.length) + BigInt(fraction || '0')) * 1073741824n) /
    10n ** BigInt(fraction.length);
  if (value > 9223372036854775807n) throw new Error('too large');
  return value === 0n ? null : value.toString();
}

function toDraft(config: ClientConfig): Draft {
  return {
    tint: config.tint,
    name: config.name,
    domain: config.domain,
    notes: config.notes,
    group: config.group,
    tags: config.tags.join('，'),
    provider: config.provider,
    routeInfo: config.routeInfo,
    bandwidth: config.bandwidthMbps == null ? '' : String(config.bandwidthMbps),
    amount: config.price.amount ? String(config.price.amount) : '',
    currency: config.price.currency,
    cycle: config.price.cycle,
    purchaseDate: config.purchaseDate ?? '',
    expiresAt: config.expiresAt.slice(0, 10),
    autoRenew: config.autoRenew,
    connectionMode: config.connectionMode,
    agentAddress: config.agentAddress,
    showIpv6: config.showIpv6,
    enabled: config.enabled,
    trafficLimit: config.trafficLimitBytes == null ? '0' : bytesToGiB(config.trafficLimitBytes),
    blockPercent: String(config.trafficBlockPercent),
    resetDay: String(config.trafficResetDay),
    countMode: config.trafficCountMode,
  };
}

function validHttpUrl(text: string) {
  try {
    const url = new URL(text);
    return (url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password;
  } catch {
    return false;
  }
}

const datePattern = /^\d{4}-\d{2}-\d{2}$/;

function parse(draft: Draft, initial: ClientConfig): { value?: ClientConfig } & Invalid {
  const name = draft.name.trim();
  if (!name) return { field: 'name', message: '请输入客户端名称。' };
  let domain: string;
  try {
    domain = normalizeClientDomain(draft.domain);
  } catch (error) {
    return { field: 'domain', message: errorMessage(error, '域名无效') };
  }
  const address = draft.agentAddress.trim();
  if (needsAgentAddress(draft.connectionMode) && !address) {
    return { field: 'agentAddress', message: 'HTTP 或 Pull 模式必须填写探针管理地址。' };
  }
  if (address && !validHttpUrl(address)) {
    return { field: 'agentAddress', message: '管理地址必须是不含凭据的 HTTP(S) 地址。' };
  }
  const bandwidth = draft.bandwidth.trim() || null;
  if (
    bandwidth !== null &&
    (!/^\d+$/.test(bandwidth) || BigInt(bandwidth) <= 0n || BigInt(bandwidth) > 9223372036854775807n)
  )
    return { field: 'bandwidth', message: '带宽必须为正整数 Mbps，且不能超过 9223372036854775807。' };
  const amount = draft.amount.trim() || '0';
  if (!/^\d+(?:\.\d{1,2})?$/.test(amount) || Number(amount) > 1e12)
    return { field: 'amount', message: '价格为非负数，最多两位小数。' };
  if (draft.purchaseDate && !datePattern.test(draft.purchaseDate)) {
    return { field: 'purchaseDate', message: '购买日期格式无效。' };
  }
  if (draft.expiresAt && (!datePattern.test(draft.expiresAt) || Number.isNaN(Date.parse(draft.expiresAt)))) {
    return { field: 'expiresAt', message: '请填写有效的到期日。' };
  }
  let trafficLimitBytes: string | null = null;
  try {
    trafficLimitBytes =
      draft.trafficLimit === bytesToGiB(initial.trafficLimitBytes)
        ? initial.trafficLimitBytes
        : giBToBytes(draft.trafficLimit);
  } catch {
    return { field: 'trafficLimit', message: '流量限额最多两位小数，且不能超出 BIGINT 字节范围。' };
  }
  const blockText = draft.blockPercent.trim() || '0';
  if (!/^\d+$/.test(blockText) || Number(blockText) > 2147483647) {
    return { field: 'blockPercent', message: '阻断阈值必须是 0–2147483647 的整数百分比。' };
  }
  const trafficBlockPercent = Number(blockText);
  if (trafficBlockPercent > 0 && trafficLimitBytes === null) {
    return { field: 'blockPercent', message: '启用入站阻断需要先设置流量限额。' };
  }
  const resetDay = Number(draft.resetDay);
  if (!Number.isInteger(resetDay) || resetDay < 1 || resetDay > 31) {
    return { field: 'resetDay', message: '重置日必须是 1–31 之间的整数。' };
  }
  const tags = [
    ...new Set(
      draft.tags
        .split(/[,，、]/)
        .map((tag) => tag.trim())
        .filter(Boolean),
    ),
  ];
  // 到期日未修改时保留原始时间戳，避免误记为配置变更
  const expiresAt =
    draft.expiresAt === initial.expiresAt.slice(0, 10)
      ? initial.expiresAt
      : draft.expiresAt
        ? new Date(`${draft.expiresAt}T00:00:00`).toISOString()
        : '';
  return {
    value: {
      name,
      domain,
      tint: draft.tint,
      group: draft.group.trim(),
      notes: draft.notes.trim(),
      tags,
      provider: draft.provider.trim(),
      routeInfo: draft.routeInfo.trim(),
      bandwidthMbps: bandwidth,
      price: { amount, currency: draft.currency, cycle: draft.cycle },
      purchaseDate: draft.purchaseDate || null,
      expiresAt,
      autoRenew: draft.autoRenew,
      connectionMode: draft.connectionMode,
      agentAddress: address,
      showIpv6: draft.showIpv6,
      enabled: draft.enabled,
      trafficLimitBytes,
      trafficBlockPercent,
      trafficResetDay: resetDay,
      trafficCountMode: draft.countMode,
      maintenance: initial.maintenance,
      sortOrder: initial.sortOrder,
    },
  };
}

/** 名称按不区分大小写唯一：取第一个未被占用的序号。 */
function defaultClientName(names: string[]) {
  const used = new Set(names.map((name) => name.trim().toLowerCase()));
  for (let index = 1; ; index += 1) {
    const name = `客户端 ${pad(index)}`;
    if (!used.has(name)) return name;
  }
}

function ServerConfigForm({
  server,
  groups,
  onSubmit,
  onCancel,
}: {
  server?: Client;
  groups: string[];
  onSubmit: (value: ClientConfig) => void | Promise<void>;
  onCancel: () => void;
}) {
  const [initial] = useState(() => (server ? configOf(server) : emptyConfig()));
  const [draft, setDraft] = useState(() => toDraft(initial));
  const [invalid, setInvalid] = useState<Invalid>({});
  const [nameEdited, setNameEdited] = useState(false);
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    setDraft((current) => ({ ...current, [key]: value }));
    if (invalid.field === key) setInvalid({});
  };
  const bad = (field: keyof Draft) => (invalid.field === field ? true : undefined);
  const servers = useLiveClients(false);
  const providers = [...new Set(servers.map((item) => item.provider.trim()).filter(Boolean))].sort((a, b) =>
    a.localeCompare(b),
  );
  const creating = !server;
  // 未手动改名时跟随列表，避免客户端列表晚于表单加载导致默认名称重复。
  const shownName = creating && !nameEdited ? defaultClientName(servers.map((item) => item.name)) : draft.name;
  const [saving, setSaving] = useState(false);
  async function submit(event: FormEvent) {
    event.preventDefault();
    const result = parse({ ...draft, name: shownName }, initial);
    if (!result.value) return setInvalid(result);
    if (saving) return;
    // 提交后固定名称：列表刷新出新客户端时，退场中的表单不能跳到下一个默认序号。
    if (creating && !nameEdited) {
      setNameEdited(true);
      setDraft((current) => ({ ...current, name: shownName }));
    }
    setSaving(true);
    try {
      await onSubmit(result.value);
    } finally {
      setSaving(false);
    }
  }

  const addressRequired = needsAgentAddress(draft.connectionMode);
  const footer = !draft.enabled
    ? '已停用：探针将被拒绝接入，远端服务不受影响。'
    : `${server ? '保存客户端资产与接入配置' : '保存后生成探针安装命令'}`;

  return (
    <ComposeForm onSubmit={submit}>
      <FormDialogBody>
        <ComposeHeader
          title={server ? `编辑 ${server.name}` : '接入新客户端'}
          description={
            server
              ? '配置客户端记录、接入方式、流量周期。系统信息由探针上报，无需手动填写。'
              : '确认名称即可接入，其他配置已填好默认值，需要时展开调整；系统与硬件信息由探针首次上报。'
          }
        />

        <div className="flex flex-col gap-2">
          <Sentence>
            <span>分组</span>
            <SuggestInput
              value={draft.group}
              onChange={(value) => set('group', value)}
              suggestions={groups}
              createHint={(text) => `新建分组「${text}」`}
              emptyHint="还没有分组，输入名称即可新建"
              maxLength={60}
              placeholder="未分组"
              aria-label="分组"
              className="w-36"
            />
            <StatusToggle
              checked={draft.enabled}
              onCheckedChange={(value) => set('enabled', value)}
              label="启用接入"
              on="接入中"
              off="已停用"
              className="ml-auto"
            />
          </Sentence>
          <ComposeCard>
            <ComposeTitle
              value={shownName}
              onChange={(e) => {
                setNameEdited(true);
                set('name', e.target.value);
              }}
              onFocus={(e) => {
                if (creating && !nameEdited) e.target.select();
              }}
              maxLength={120}
              placeholder="客户端名称，例如 Tokyo Edge 01"
              aria-label="客户端名称"
              autoFocus
              aria-invalid={bad('name')}
            />
            <ComposeNote
              value={draft.notes}
              onChange={(e) => set('notes', e.target.value)}
              maxLength={2000}
              placeholder="备注：用途、位置或维护信息（可选）"
              aria-label="备注"
            />
            {/* 颜色属于客户端标识：与名称同卡，用于卡片标记与详情图表 */}
            <div className="flex items-center gap-3 border-t border-line-subtle px-3 py-2">
              <span className="text-12 text-fg-3">标识颜色</span>
              <ColorPicker
                size="sm"
                value={draft.tint}
                onChange={(value) => {
                  if (value) set('tint', value);
                }}
                ariaLabel="客户端标识颜色"
              />
              <span className="ml-auto text-11 text-fg-4">用于卡片标记与图表</span>
            </div>
          </ComposeCard>
          <IconInput
            icon={Tags}
            value={draft.tags}
            onChange={(e) => set('tags', e.target.value)}
            placeholder="标签，用逗号分隔，如 CN2 GIA，主力"
            aria-label="标签"
          />
        </div>

        <div className="flex flex-col gap-5">
          <ComposeSection
            label="托管与计费"
            help="记录服务商、费用及线路规格，不影响探针运行。"
            aside={
              <StatusToggle
                checked={draft.autoRenew}
                onCheckedChange={(value) => set('autoRenew', value)}
                label="自动续费"
                on="自动续费"
                off="手动续费"
              />
            }
          >
            <div className="grid gap-2 sm:grid-cols-2">
              <SuggestInput
                icon={Building2}
                value={draft.provider}
                onChange={(value) => set('provider', value)}
                suggestions={providers}
                createHint={(text) => `使用新服务商「${text}」`}
                emptyHint="输入服务商名称"
                maxLength={120}
                placeholder="服务商，如 DMIT"
                aria-label="服务商"
              />
              <IconInput
                icon={Route}
                value={draft.routeInfo}
                onChange={(e) => set('routeInfo', e.target.value)}
                maxLength={200}
                placeholder="线路，如 CN2 GIA 三网回程"
                aria-label="线路信息"
              />
            </div>
            <Sentence>
              <SegmentFilter
                value={draft.cycle}
                onChange={(value) => set('cycle', value)}
                label="付款周期"
                options={[
                  { value: 'month', label: '月付' },
                  { value: 'quarter', label: '季付' },
                  { value: 'year', label: '年付' },
                ]}
              />
              <span>每期</span>
              <InlineInput
                inputMode="decimal"
                value={draft.amount}
                onChange={(e) => set('amount', e.target.value)}
                placeholder="0"
                aria-label="价格"
                aria-invalid={bad('amount')}
                className="w-20"
              />
              <SelectMenu
                value={draft.currency}
                onChange={(value) => set('currency', value)}
                options={[
                  { value: 'USD', label: 'USD' },
                  { value: 'CNY', label: 'CNY' },
                  { value: 'EUR', label: 'EUR' },
                ]}
                ariaLabel="币种"
                className="h-7 w-auto px-2"
              />
              <span className="text-12 text-fg-3">留空或 0 表示免费</span>
            </Sentence>
            <FieldStrip className="grid-cols-1 sm:grid-cols-3">
              <FieldCell
                label="带宽"
                unit="Mbps"
                inputMode="numeric"
                value={draft.bandwidth}
                onChange={(e) => set('bandwidth', e.target.value)}
                placeholder="未知"
                aria-invalid={bad('bandwidth')}
              />
              <FieldDateCell
                label="购买日期"
                clearable
                placeholder="未记录"
                value={draft.purchaseDate}
                onChange={(value) => set('purchaseDate', value)}
                invalid={bad('purchaseDate')}
              />
              <FieldDateCell
                label="到期日"
                clearable
                placeholder="未设置"
                value={draft.expiresAt}
                onChange={(value) => set('expiresAt', value)}
                invalid={bad('expiresAt')}
                align="end"
              />
            </FieldStrip>
            <Sentence>
              <span className="text-12 text-fg-3">{draft.purchaseDate ? '从购买日期起' : '从今天起'}推算到期日</span>
              {expiryPresets(draft.cycle).map((preset) => {
                const next = addMonths(draft.purchaseDate || todayKey(), preset.months);
                return (
                  <ChipToggle
                    key={preset.label}
                    pressed={draft.expiresAt === next}
                    onPressedChange={() => set('expiresAt', next)}
                  >
                    {preset.label}
                  </ChipToggle>
                );
              })}
            </Sentence>
          </ComposeSection>

          <ComposeSection
            label="连接与接入"
            help="连接域名用于分享链接与订阅；探针优先使用主动建立的加密 WebSocket 通道，HTTP / Pull 模式需要填写管理地址，生产环境应使用 HTTPS 或可信专网。"
            aside={
              <StatusToggle
                checked={draft.showIpv6}
                onCheckedChange={(value) => set('showIpv6', value)}
                label="显示 IPv6（仅控制展示，不修改远端网卡）"
                on="显示 IPv6"
                off="隐藏 IPv6"
              />
            }
          >
            <div className="flex flex-col gap-1.5">
              <IconInput
                icon={Internet}
                value={draft.domain}
                onChange={(e) => set('domain', e.target.value)}
                maxLength={253}
                placeholder="连接域名（可选），如 node.example.com"
                aria-label="客户端连接域名"
                spellCheck={false}
                inputClassName="font-mono text-12"
                aria-invalid={bad('domain')}
              />
              <p className="text-12 text-fg-3">分享链接和订阅优先使用此域名，留空使用 IP；只填域名，不含协议或端口。</p>
            </div>
            <Sentence>
              <span>连接模式</span>
              <SelectMenu
                value={draft.connectionMode}
                onChange={(value) => set('connectionMode', value)}
                options={(Object.keys(connectionModeLabels) as ConnectionMode[]).map((mode) => ({
                  value: mode,
                  label: connectionModeLabels[mode],
                }))}
                ariaLabel="连接模式"
                className="h-7 w-auto px-2"
              />
            </Sentence>
            <IconInput
              icon={Globe}
              type="url"
              value={draft.agentAddress}
              onChange={(e) => set('agentAddress', e.target.value)}
              maxLength={2048}
              placeholder={
                addressRequired
                  ? '探针管理地址（必填），如 https://192.0.2.1:23889'
                  : '探针管理地址（可选），如 https://192.0.2.1:23889'
              }
              aria-label="探针管理地址"
              aria-required={addressRequired}
              spellCheck={false}
              inputClassName="font-mono text-12"
              aria-invalid={bad('agentAddress')}
            />
          </ComposeSection>

          <ComposeSection
            label="流量周期"
            help="按网卡流量统计（不含回环与虚拟网卡）。阈值为 0 时限额只用于展示和提醒；设置后，统计流量超过「限额 × 阈值%」将拒绝该客户端所有入站的新请求，已有连接不受影响。"
          >
            <Sentence>
              <span>每月</span>
              <SelectMenu
                value={draft.resetDay}
                onChange={(value) => set('resetDay', value)}
                options={resetDayOptions}
                ariaLabel="每月重置日（UTC）"
                className="h-7 w-auto px-2 tnum"
                contentClassName="max-h-[min(260px,var(--available-height))]"
              />
              <span>（UTC）重置，限额</span>
              <InlineInput
                inputMode="decimal"
                value={draft.trafficLimit}
                onChange={(e) => set('trafficLimit', e.target.value)}
                placeholder="0"
                aria-label="流量限额（GiB，0 为不限）"
                aria-invalid={bad('trafficLimit')}
                className="w-20"
              />
              <span>GiB，按</span>
              <SegmentFilter
                value={draft.countMode}
                onChange={(value) => set('countMode', value)}
                label="流量统计方式"
                options={[
                  { value: 'one_way', label: '单向' },
                  { value: 'two_way', label: '双向' },
                ]}
              />
              <span>统计</span>
            </Sentence>
            <Sentence>
              <span>用量达到限额的</span>
              <InlineInput
                inputMode="numeric"
                value={draft.blockPercent}
                onChange={(e) => set('blockPercent', e.target.value)}
                placeholder="0"
                aria-label="入站阻断阈值（限额百分比，0 为不阻断）"
                aria-invalid={bad('blockPercent')}
                className="w-20"
              />
              <span>% 后拒绝新请求</span>
            </Sentence>
            <p className="text-12 text-pretty text-fg-3">
              限额填 0 表示不限量，阈值填 0 表示不阻断，阈值可超过 100（如 110 表示超出限额 10%
              后阻断）。单向取上行、下行中较大的一方，双向为两者相加（约为单向的两倍）。当月不存在重置日时使用最后一天。
            </p>
          </ComposeSection>
        </div>
      </FormDialogBody>
      <FormDialogFooter error={invalid.message} message={footer}>
        <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
          取消
        </Button>
        <Button type="submit" size="sm" variant="primary" disabled={saving}>
          {server ? '保存配置' : '登记客户端'}
          <SubmitKbd />
        </Button>
      </FormDialogFooter>
    </ComposeForm>
  );
}

/** 新建模式在保留值里的占位：区分「新建」与「已关闭」。 */
const creating = { mode: 'create' } as const;

/** 客户端配置弹窗：server 为空时登记新客户端。 */
export function ClientConfigDialog({
  open,
  onOpenChange,
  server,
  groups,
  onSubmit,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  server?: Client;
  groups: string[];
  onSubmit: (value: ClientConfig) => void | Promise<void>;
}) {
  // 关闭退场时表单与所编辑的客户端留在原处：父级会在关闭时清空 server，否则标题会跳成「接入新客户端」
  // 并闪成空框。每次打开换新 key，表单重新开始。
  const session = useOpenSession(open);
  const kept = useRetained(open ? (server ?? creating) : null);
  const shownServer = kept === null || kept === creating ? undefined : (kept as Client);
  return (
    <DialogRoot open={open} onOpenChange={onOpenChange}>
      <FormDialogContent>
        {session > 0 && (
          <ServerConfigForm
            key={`${session}:${shownServer?.id ?? 'new'}`}
            server={shownServer}
            groups={groups}
            onSubmit={onSubmit}
            onCancel={() => onOpenChange(false)}
          />
        )}
      </FormDialogContent>
    </DialogRoot>
  );
}
