import {
  BracesIcon as Braces,
  CableIcon as Cable,
  DatabaseIcon as Database,
  FileTextIcon as FileText,
  GaugeIcon as Gauge,
  Settings02Icon as Settings2,
  SlidersHorizontalIcon as SlidersHorizontal,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon, type IconSvgElement } from '@hugeicons/react';
import type { KeyboardEvent } from 'react';
import { type ReactNode, useEffect, useState } from 'react';
import { SelectMenu } from '@/components/form/controls';
import { NumberInput, TextInput, TokenInput } from '@/components/form/fields';
import { IconWell, Row, SettingsCard, SwitchRow } from '@/components/panels/settings';
import { Button } from '@/components/ui/button';
import { Segmented } from '@/components/ui/segmented';
import { toast } from '@/components/ui/toast';
import { cn } from '@/lib/utils';
import { useSettingsDraft } from '@/pages/clients/detail/xray/shared';
import type { Client as Server } from '@/services/clients/model';
import { jsonError } from '@/services/xray/model';
import { useXrayConfig } from '@/services/xray/queries';
import { xrayActions } from '@/services/xray/store';
import type { XraySettings } from '@/services/xray/types';

type SectionKey = 'general' | 'connection' | 'logs' | 'dns' | 'observatory' | 'advanced';

const sections: {
  key: SectionKey;
  label: string;
  icon: IconSvgElement;
  description?: string;
  fields: (keyof XraySettings)[];
}[] = [
  {
    key: 'general',
    label: '通用',
    icon: Settings2,
    description: '影响全部入站与直连出站的默认行为。',
    fields: ['freedomStrategy', 'sniffingDefault'],
  },
  {
    key: 'connection',
    label: '连接策略',
    icon: Cable,
    description: '连接空闲回收与单连接缓冲区。',
    fields: ['connIdle', 'bufferSize'],
  },
  {
    key: 'logs',
    label: '日志',
    icon: FileText,
    description: 'Xray 错误日志与访问日志，可在「日志」中查看。',
    fields: ['logLevel', 'accessLog', 'maskAddress', 'dnsLog'],
  },
  {
    key: 'dns',
    label: 'DNS',
    icon: Database,
    description: 'Xray 内置 DNS，用于路由域名解析与 Freedom 出站。',
    fields: ['dnsStrategy', 'dnsServers', 'dnsHosts', 'dnsDisableCache', 'dnsDisableFallback'],
  },
  {
    key: 'observatory',
    label: '出站观测',
    icon: Gauge,
    description: '持续探测候选出站的可用性与延迟。',
    fields: ['observatory'],
  },
  {
    key: 'advanced',
    label: '高级 JSON',
    icon: Braces,
    description:
      '补充表单未覆盖的顶层字段（如 fakeDns、burstObservatory、version）。inbounds、outbounds、routing 由表单管理，写入后无法保存。',
    fields: ['advancedJson'],
  },
];

function validate(settings: XraySettings): { section: SectionKey; message: string } | null {
  if (settings.connIdle === null || !Number.isInteger(settings.connIdle) || settings.connIdle < 0)
    return { section: 'connection', message: '空闲时限必须是非负整数。' };
  if (settings.bufferSize === null || !Number.isInteger(settings.bufferSize) || settings.bufferSize < 0)
    return { section: 'connection', message: '缓冲区必须是非负整数。' };
  const servers = jsonError(settings.dnsServers, 'array');
  if (servers) return { section: 'dns', message: `DNS 服务器：${servers}` };
  const hosts = jsonError(settings.dnsHosts, 'object');
  if (hosts) return { section: 'dns', message: `Hosts：${hosts}` };
  if (settings.observatory.enabled) {
    if (!/^\d+(?:\.\d+)?(?:ms|s|m|h)$/.test(settings.observatory.probeInterval.trim()))
      return { section: 'observatory', message: '探测间隔格式如 30s、1m。' };
    if (!/^https?:\/\//.test(settings.observatory.probeUrl))
      return { section: 'observatory', message: '探测 URL 必须是 HTTP(S) 地址。' };
  }
  const advanced = jsonError(settings.advancedJson, 'object');
  if (advanced) return { section: 'advanced', message: `高级 JSON：${advanced}` };
  return null;
}

/** 字段标签：已修改的字段带强调色圆点。 */
function FieldLabel({ changed, children }: { changed: boolean; children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      {children}
      {changed && (
        <>
          <span aria-hidden className="size-1.5 rounded-full bg-accent" />
          <span className="sr-only">（已修改）</span>
        </>
      )}
    </span>
  );
}

/** 带单位后缀的数字输入。 */
function UnitNumber({
  value,
  unit,
  label,
  onChange,
}: {
  value: number | null;
  unit: string;
  label: string;
  onChange: (value: number | null) => void;
}) {
  return (
    <div className="relative">
      <NumberInput value={value} onChange={onChange} aria-label={label} className="pr-12 tnum" />
      <span aria-hidden className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-12 text-fg-3">
        {unit}
      </span>
    </div>
  );
}

/** JSON 编辑框：上方显示校验结果与格式化按钮。 */
function JsonField({
  value,
  type,
  rows,
  label,
  onChange,
}: {
  value: string;
  type: 'array' | 'object';
  rows: number;
  label: string;
  onChange: (value: string) => void;
}) {
  const problem = jsonError(value, type);
  const format = () => {
    if (problem) return;
    onChange(JSON.stringify(JSON.parse(value || (type === 'array' ? '[]' : '{}')), null, 2));
  };
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2 text-11">
        <span className={cn('flex items-center gap-1.5', problem ? 'text-rose' : 'text-fg-3')}>
          <span aria-hidden className={cn('size-1.5 rounded-full', problem ? 'bg-rose' : 'bg-teal')} />
          {problem ?? `有效的 JSON ${type === 'array' ? '数组' : '对象'}`}
        </span>
        <Button variant="ghost" size="xs" disabled={Boolean(problem)} onClick={format}>
          格式化
        </Button>
      </div>
      <CodeField
        language="json"
        rows={rows}
        value={value}
        onChange={onChange}
        invalid={Boolean(problem)}
        ariaLabel={label}
      />
    </div>
  );
}

function SettingsSection({
  id,
  error,
  dirty,
  children,
}: {
  id: SectionKey;
  error: { section: SectionKey } | null;
  dirty?: boolean;
  children: ReactNode;
}) {
  const meta = sections.find((item) => item.key === id) as (typeof sections)[number];
  return (
    <div id={`xray-settings-${id}`} data-xray-settings={id} className="min-w-0 scroll-mt-32">
      <SettingsCard
        title={meta.label}
        description={meta.description}
        icon={meta.icon}
        aside={
          error?.section === id ? (
            <span className="inline-flex h-5 shrink-0 items-center rounded-xs bg-rose/15 px-1.5 text-11 text-rose">
              有错误
            </span>
          ) : dirty ? (
            <span className="inline-flex h-5 shrink-0 items-center rounded-xs bg-accent-soft px-1.5 text-11 text-accent-text">
              未保存
            </span>
          ) : undefined
        }
      >
        {children}
      </SettingsCard>
    </div>
  );
}

function scrollToSection(key: SectionKey) {
  document.getElementById(`xray-settings-${key}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

/** 菜单高亮：取顶部已越过分区标签栏的最后一个分区；滚动到底时取最后一个。 */
function useActiveSection() {
  const [active, setActive] = useState<SectionKey>(sections[0].key);
  useEffect(() => {
    const update = (event?: Event) => {
      let current = sections[0].key;
      for (const el of document.querySelectorAll<HTMLElement>('[data-xray-settings]')) {
        if (el.getBoundingClientRect().top <= 136) current = el.dataset.xraySettings as SectionKey;
      }
      const root = event?.target;
      if (root instanceof HTMLElement && root.scrollTop + root.clientHeight >= root.scrollHeight - 2)
        current = sections[sections.length - 1].key;
      setActive(current);
    };
    update();
    // 页面滚动容器由外层布局提供，捕获阶段监听任意祖先的滚动。
    window.addEventListener('scroll', update, { capture: true, passive: true });
    return () => window.removeEventListener('scroll', update, { capture: true });
  }, []);
  return [active, setActive] as const;
}

function SectionMark({ state }: { state: 'error' | 'dirty' | null }) {
  if (!state) return null;
  return (
    <>
      <span aria-hidden className={cn('size-1.5 shrink-0 rounded-full', state === 'error' ? 'bg-rose' : 'bg-accent')} />
      <span className="sr-only">{state === 'error' ? '有错误' : '有未保存修改'}</span>
    </>
  );
}

function SettingsForm({ server, settings }: { server: Server; settings: XraySettings }) {
  const { draft, base, update: setDraft, clear } = useSettingsDraft(server.id, settings);
  const [error, setError] = useState<{ section: SectionKey; message: string } | null>(null);
  const set = (patch: Partial<XraySettings>) => {
    setDraft((current) => ({ ...current, ...patch }));
    setError(null);
  };
  const changed = (key: keyof XraySettings) => JSON.stringify(draft[key]) !== JSON.stringify(settings[key]);
  const label = (key: keyof XraySettings, text: string) => <FieldLabel changed={changed(key)}>{text}</FieldLabel>;
  const observatoryChanged = (key: keyof XraySettings['observatory']) =>
    JSON.stringify(draft.observatory[key]) !== JSON.stringify(settings.observatory[key]);
  const dirtySections = sections.filter((item) => item.fields.some(changed)).map((item) => item.key);
  const dirty = dirtySections.length > 0;
  const { observatory } = draft;
  async function save() {
    const invalid = validate(draft);
    if (invalid) {
      scrollToSection(invalid.section);
      return setError(invalid);
    }
    if (!(await xrayActions(server.id, base).saveSettings(draft))) return;
    clear();
    toast.success('高级设置已保存', { description: '仅暂存于当前浏览器，发布后生效。' });
  }

  const undo = () => {
    clear();
    setError(null);
  };
  const [active, setActive] = useActiveSection();
  const jump = (key: SectionKey) => {
    setActive(key);
    scrollToSection(key);
  };
  const markOf = (key: SectionKey) => (error?.section === key ? 'error' : dirtySections.includes(key) ? 'dirty' : null);
  const status = error ? (
    <span className="text-rose">{error.message}</span>
  ) : dirty ? (
    <span className="text-accent-text">{dirtySections.length} 个分区有未保存的修改</span>
  ) : (
    <span className="text-fg-3">保存到浏览器草稿，发布后生效</span>
  );

  return (
    <section aria-label="高级设置" className="grid items-stretch lg:grid-cols-[188px_minmax(0,1fr)]">
      {/* 左侧：分区菜单，点击滚动到对应分区；与表单之间以竖线分隔。 */}
      <aside className="hidden lg:block lg:pr-6">
        <nav aria-label="设置分区" className="sticky top-[68px]">
          <p className="px-2.5 pb-1.5 text-11 font-medium text-fg-4">Xray 内核设置</p>
          <ul className="flex flex-col gap-0.5">
            {sections.map(({ key, label, icon: Icon }) => (
              <li key={key}>
                <button
                  type="button"
                  aria-current={active === key ? 'true' : undefined}
                  onClick={() => jump(key)}
                  className={cn(
                    'flex h-8 w-full pressable items-center gap-2 rounded-control px-2.5 text-left text-13 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]',
                    active === key ? 'bg-selected font-medium text-fg' : 'text-fg-3 hover:bg-hover hover:text-fg',
                  )}
                >
                  <HugeiconsIcon icon={Icon} className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />
                  <span className="min-w-0 flex-1 truncate">{label}</span>
                  <SectionMark state={markOf(key)} />
                </button>
              </li>
            ))}
          </ul>
        </nav>
      </aside>

      <div className="min-w-0 lg:border-l lg:border-line-subtle lg:pl-8">
        <div className="mx-auto flex w-full max-w-[720px] min-w-0 flex-col gap-4">
          {/* 吸顶状态栏：编辑后在这里撤销或保存。 */}
          <div
            className={cn(
              'sticky top-[52px] z-10 flex min-h-12 items-center gap-3 rounded-card px-4 py-2 transition-[background-color,box-shadow] duration-200',
              dirty || error
                ? 'bg-raised/95 shadow-[inset_0_0_0_1px_var(--line),0_10px_28px_-18px_rgb(0_0_0/0.35)] backdrop-blur'
                : 'bg-raised shadow-[inset_0_0_0_1px_var(--line-subtle)]',
            )}
          >
            <IconWell icon={SlidersHorizontal} size="sm" />
            <div className="min-w-0 flex-1">
              <p className="text-13 font-medium text-fg">Xray 内核设置</p>
              <p className="truncate text-12" aria-live="polite">
                {status}
              </p>
            </div>
            {dirty && (
              <div className="flex shrink-0 items-center gap-1.5">
                <Button variant="ghost" size="sm" onClick={undo}>
                  撤销
                </Button>
                <Button size="sm" variant="primary" onClick={save}>
                  保存设置
                </Button>
              </div>
            )}
          </div>
          <SettingsSection id="general" error={error} dirty={dirtySections.includes('general')}>
            <Row label={label('freedomStrategy', '直连解析策略')} hint="留空时使用各 Freedom 出站自己的设置。">
              <SelectMenu
                value={draft.freedomStrategy || 'inherit'}
                onChange={(value) =>
                  set({ freedomStrategy: value === 'inherit' ? '' : (value as XraySettings['freedomStrategy']) })
                }
                options={[
                  { value: 'inherit', label: '继承各出站' },
                  ...(['AsIs', 'UseIP', 'UseIPv4', 'UseIPv6', 'ForceIP', 'ForceIPv4', 'ForceIPv6'] as const).map(
                    (value) => ({ value, label: value }),
                  ),
                ]}
                ariaLabel="直连解析策略"
                className="h-8 w-full"
              />
            </Row>
            <SwitchRow
              label={label('sniffingDefault', '新建入站默认启用嗅探')}
              hint="仅影响之后新建的入站，已有入站保持各自设置。"
              checked={draft.sniffingDefault}
              onCheckedChange={(value) => set({ sniffingDefault: value })}
            />
          </SettingsSection>
          <SettingsSection id="connection" error={error} dirty={dirtySections.includes('connection')}>
            <Row
              label={label('connIdle', '空闲时限')}
              hint="连接无数据传输后保留的时长，默认 300 秒。"
              error={error?.section === 'connection' && error.message.startsWith('空闲') ? error.message : null}
            >
              <UnitNumber
                value={draft.connIdle}
                unit="秒"
                label="空闲时限（秒）"
                onChange={(value) => set({ connIdle: value })}
              />
            </Row>
            <Row
              label={label('bufferSize', '缓冲区')}
              hint="每个连接的缓冲区大小；0 为自动。"
              error={error?.section === 'connection' && error.message.startsWith('缓冲') ? error.message : null}
            >
              <UnitNumber
                value={draft.bufferSize}
                unit="KiB"
                label="缓冲区（KiB）"
                onChange={(value) => set({ bufferSize: value })}
              />
            </Row>
          </SettingsSection>
          <SettingsSection id="logs" error={error} dirty={dirtySections.includes('logs')}>
            <Row label={label('logLevel', '日志级别')} hint="none 同时关闭错误日志与访问日志。">
              <Segmented
                label="日志级别"
                options={['debug', 'info', 'warning', 'error', 'none'] as XraySettings['logLevel'][]}
                value={draft.logLevel}
                onChange={(logLevel) => set({ logLevel })}
              />
            </Row>
            <SwitchRow
              label={label('accessLog', '访问日志')}
              hint={
                draft.logLevel === 'none'
                  ? '日志级别为 none 时不可用。'
                  : '记录连接来源与目标，写入探针日志目录的 xray-access.log。'
              }
              checked={draft.accessLog}
              disabled={draft.logLevel === 'none'}
              onCheckedChange={(value) => set({ accessLog: value })}
            />
            <Row label={label('maskAddress', '地址脱敏')} hint="日志中隐藏部分客户端 IP。">
              <Segmented
                label="地址脱敏"
                options={['off', 'quarter', 'half', 'full'] as const}
                value={draft.maskAddress || 'off'}
                onChange={(value) => set({ maskAddress: value === 'off' ? '' : value })}
                renderOption={(value) => ({ off: '不脱敏', quarter: '1/4', half: '1/2', full: '全部' })[value]}
              />
            </Row>
            <SwitchRow
              label={label('dnsLog', 'DNS 日志')}
              hint="记录内置 DNS 的查询过程。"
              checked={draft.dnsLog}
              onCheckedChange={(value) => set({ dnsLog: value })}
            />
          </SettingsSection>
          <SettingsSection id="dns" error={error} dirty={dirtySections.includes('dns')}>
            <Row label={label('dnsStrategy', '查询策略')} hint="内置 DNS 查询的地址族。">
              <Segmented
                label="查询策略"
                options={['UseIP', 'UseIPv4', 'UseIPv6', 'UseSystem'] as XraySettings['dnsStrategy'][]}
                value={draft.dnsStrategy}
                onChange={(dnsStrategy) => set({ dnsStrategy })}
                renderOption={(value) => value.replace('Use', '')}
              />
            </Row>
            <Row
              label={label('dnsServers', 'DNS 服务器')}
              hint="JSON 数组，每项为地址字符串或 DNS Server 对象。"
              stacked
              error={error?.section === 'dns' && error.message.startsWith('DNS') ? error.message : null}
            >
              <JsonField
                type="array"
                rows={6}
                value={draft.dnsServers}
                onChange={(value) => set({ dnsServers: value })}
                label="DNS 服务器 JSON"
              />
            </Row>
            <Row
              label={label('dnsHosts', 'Hosts')}
              hint="JSON 对象，值可为地址或地址数组。"
              stacked
              error={error?.section === 'dns' && error.message.startsWith('Hosts') ? error.message : null}
            >
              <JsonField
                type="object"
                rows={4}
                value={draft.dnsHosts}
                onChange={(value) => set({ dnsHosts: value })}
                label="DNS Hosts JSON"
              />
            </Row>
            <SwitchRow
              label={label('dnsDisableCache', '禁用缓存')}
              hint="每次都重新查询，不复用缓存结果。"
              checked={draft.dnsDisableCache}
              onCheckedChange={(value) => set({ dnsDisableCache: value })}
            />
            <SwitchRow
              label={label('dnsDisableFallback', '禁用回退')}
              hint="主服务器无结果时不再查询后备服务器。"
              checked={draft.dnsDisableFallback}
              onCheckedChange={(value) => set({ dnsDisableFallback: value })}
            />
          </SettingsSection>
          <SettingsSection id="observatory" error={error} dirty={dirtySections.includes('observatory')}>
            <SwitchRow
              label={<FieldLabel changed={observatoryChanged('enabled')}>启用 Observatory</FieldLabel>}
              hint={observatory.enabled ? '按间隔探测下列候选出站。' : '关闭时不探测出站，下方参数保留但不生效。'}
              checked={observatory.enabled}
              onCheckedChange={(value) => set({ observatory: { ...observatory, enabled: value } })}
            />
            {observatory.enabled && (
              <>
                <Row
                  label={<FieldLabel changed={observatoryChanged('selector')}>出站选择器</FieldLabel>}
                  hint="按标签前缀匹配候选出站。"
                  stacked
                >
                  <TokenInput
                    label="出站选择器"
                    value={observatory.selector}
                    onChange={(value) => set({ observatory: { ...observatory, selector: value } })}
                    placeholder="proxy-"
                  />
                </Row>
                <Row
                  label={<FieldLabel changed={observatoryChanged('probeUrl')}>探测 URL</FieldLabel>}
                  hint="用于测量延迟的 HTTP(S) 地址。"
                  error={error?.section === 'observatory' && error.message.includes('URL') ? error.message : null}
                >
                  <TextInput
                    mono
                    value={observatory.probeUrl}
                    onChange={(event) => set({ observatory: { ...observatory, probeUrl: event.target.value } })}
                    aria-label="探测 URL"
                  />
                </Row>
                <Row
                  label={<FieldLabel changed={observatoryChanged('probeInterval')}>探测间隔</FieldLabel>}
                  hint="支持 ms、s、m、h。"
                  error={error?.section === 'observatory' && error.message.includes('间隔') ? error.message : null}
                >
                  <TextInput
                    mono
                    value={observatory.probeInterval}
                    onChange={(event) => set({ observatory: { ...observatory, probeInterval: event.target.value } })}
                    aria-label="探测间隔"
                  />
                </Row>
                <SwitchRow
                  label={<FieldLabel changed={observatoryChanged('concurrency')}>并发探测</FieldLabel>}
                  hint="同时探测全部候选出站，而不是逐个轮询。"
                  checked={observatory.concurrency}
                  onCheckedChange={(value) => set({ observatory: { ...observatory, concurrency: value } })}
                />
              </>
            )}
          </SettingsSection>
          <SettingsSection id="advanced" error={error} dirty={dirtySections.includes('advanced')}>
            <Row
              label={label('advancedJson', '配置片段')}
              stacked
              error={error?.section === 'advanced' ? error.message : null}
            >
              <JsonField
                type="object"
                rows={14}
                value={draft.advancedJson}
                onChange={(value) => set({ advancedJson: value })}
                label="Xray 高级 JSON"
              />
            </Row>
          </SettingsSection>
        </div>
      </div>
    </section>
  );
}

/** 高级设置：左侧分区菜单，右侧居中定宽的单列表单；编辑后在表单上方的吸顶栏保存。 */
export function SettingsView({ server }: { server: Server }) {
  const config = useXrayConfig(server.id);
  return <SettingsForm key={server.id} server={server} settings={config.settings} />;
}

/** Lightweight code box: monospace, Tab indents, spellcheck off, language and line count in the corner. */
function CodeField({
  id,
  value,
  onChange,
  language,
  rows = 14,
  invalid,
  className,
  ariaLabel,
  ariaDescribedBy,
}: {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  language: 'json' | 'yaml' | 'text';
  rows?: number;
  invalid?: boolean;
  className?: string;
  ariaLabel?: string;
  ariaDescribedBy?: string;
}) {
  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== 'Tab' || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    const target = event.currentTarget;
    const { selectionStart: start, selectionEnd: end } = target;
    const indent = '  ';
    onChange(`${value.slice(0, start)}${indent}${value.slice(end)}`);
    requestAnimationFrame(() => target.setSelectionRange(start + indent.length, start + indent.length));
  }

  const lines = value ? value.split('\n').length : 0;
  return (
    <div className="relative">
      <textarea
        id={id}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={onKeyDown}
        rows={rows}
        spellCheck={false}
        autoCapitalize="off"
        autoComplete="off"
        autoCorrect="off"
        aria-label={ariaLabel}
        aria-describedby={ariaDescribedBy}
        aria-invalid={invalid || undefined}
        className={cn(
          'block w-full resize-y rounded-control bg-inset px-3 pt-2 pb-6 font-mono text-12 leading-5 [tab-size:4] text-fg shadow-[inset_0_0_0_1px_var(--line)] outline-none placeholder:text-fg-4 hover:shadow-[inset_0_0_0_1px_var(--line-strong)] focus-visible:shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--accent)_70%,transparent),0_0_0_3px_var(--accent-soft)] aria-invalid:shadow-[inset_0_0_0_1px_var(--data-rose)]',
          className,
        )}
      />
      <span className="pointer-events-none absolute right-2.5 bottom-1.5 font-mono text-10 text-fg-4 uppercase">
        {language} · {lines} 行
      </span>
    </div>
  );
}
