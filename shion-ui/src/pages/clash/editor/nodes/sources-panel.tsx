import {
  ArrowRight01Icon as ArrowRight,
  BracesIcon as Braces,
  CheckIcon as Check,
  ChevronDownIcon as ChevronDown,
  ChevronRightIcon as ChevronRight,
  ChevronUpIcon as ChevronUp,
  AlertCircleIcon as CircleAlert,
  HelpCircleIcon as CircleHelp,
  Clock01Icon as Clock,
  CopyIcon as Copy,
  FileCodeIcon as FileCode,
  GaugeIcon as Gauge,
  Link02Icon as Link2,
  Maximize02Icon as Maximize2,
  MenuIcon as Menu,
  PlusIcon as Plus,
  ServerIcon as Server,
  Tag01Icon as TagIcon,
  UserRoundIcon as UserRound,
  XIcon as X,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useState } from 'react';
import type { SavedSource, SourceType } from '@/apis/clash';
import { CodeEditor } from '@/components/code-editor';
import { Tag } from '@/components/display/cells';
import { HelpPopover } from '@/components/feedback/help-popover';
import { Spinner } from '@/components/feedback/loading';
import { addTileClass } from '@/components/feedback/notice';
import { ComposeHeader, ComposeSection, Disclosure, IconInput } from '@/components/form/compose';
import { FormDialogFooter } from '@/components/form/controls';
import { FormDialogBody, FormDialogContent } from '@/components/form/form-dialog';
import { ChoiceGroup } from '@/components/form/option-fields';
import { Button, IconButton } from '@/components/ui/button';
import { DialogRoot, DialogTrigger } from '@/components/ui/dialog';
import { MenuContent, MenuGroup, MenuItem, MenuRoot, MenuTrigger } from '@/components/ui/menu';
import { Popover } from '@/components/ui/popover';
import { Switch } from '@/components/ui/switch';
import { useRetained } from '@/hooks/use-dialog-content';
import { cn } from '@/lib/utils';
import { FetchMethodField } from '@/pages/clash/editor/nodes/fetch-method';
import { MyInboundPicker } from '@/pages/clash/editor/nodes/my-inbounds';
import {
  DEFAULT_NODE_NAME_TEMPLATE,
  formatNodeName,
  isSourceParsed,
  newProviderFileName,
} from '@/pages/clash/editor/state/sources';
import { type SourceStatus, useEditorStore } from '@/pages/clash/editor/state/store';
import { useNodeCounts, useSourceActions, useSourceImport } from '@/pages/clash/editor/state/use-editor-actions';
import { userInfoSummary } from '@/services/subscription';
import { useAuthStore } from '@/stores/auth';
import { copyText } from '@/utils/clipboard';

export const sourceTypeInfo: Record<
  SourceType,
  { label: string; icon: typeof Link2; placeholder: string; description: string }
> = {
  url: {
    label: '订阅链接',
    icon: Link2,
    placeholder: 'https://example.com/sub?token=xxx',
    description: '输入订阅链接，系统将自动获取节点',
  },
  yaml: {
    label: 'YAML 配置',
    icon: FileCode,
    placeholder: 'proxies:\n  - name: 节点名称\n    type: vmess\n    ...',
    description: '粘贴完整的 Clash YAML 配置文件',
  },
  nodes: {
    label: '节点链接',
    icon: Server,
    placeholder:
      'ss://...\nssr://...\nvmess://...\nvless://...\ntrojan://...\nanytls://...\nhysteria2://... / hy2://...\ntuic://...\n(socks5://... / socks4://...)',
    description: '每行一个节点链接，支持 ss/ssr/vmess/vless/trojan/anytls/hy2/tuic',
  },
};

const sourceTypes = Object.keys(sourceTypeInfo) as SourceType[];
const EMPTY_SOURCES: SavedSource[] = [];

export function sourceDisplayLabel(type: SourceType, tag: string | undefined, order: number, total: number) {
  const custom = tag?.trim();
  if (custom) return custom;
  const base = sourceTypeInfo[type].label;
  return total <= 1 ? base : `${base} #${order}`;
}

/** 最近一次成功导入的内容与当前一致时视为已导入 */

// ---- 导入 ----

/** 后端返回的导入源替换同 id 的本地源；仍为空白的本地源原位保留 */

// ---- 小组件 ----

export function SourceTypeChoices({
  value,
  onChange,
  compact = false,
}: {
  value: SourceType;
  onChange: (type: SourceType) => void;
  compact?: boolean;
}) {
  return (
    <ChoiceGroup label="导入源类型" className="flex-nowrap gap-0.5 rounded-pill bg-inset p-0.5">
      {sourceTypes.map((type) => {
        const info = sourceTypeInfo[type];
        const Icon = info.icon;
        return (
          <button
            key={type}
            type="button"
            aria-pressed={value === type}
            onClick={() => onChange(type)}
            title={info.label}
            className={cn(
              'inline-flex pressable items-center justify-center rounded-xs transition-colors outline-none',
              compact ? 'size-5.5' : 'size-6',
              value === type
                ? 'bg-raised text-fg shadow-[0_0_0_1px_var(--line),0_1px_2px_rgb(0_0_0/0.1)]'
                : 'text-fg-3 hover:text-fg',
            )}
          >
            <HugeiconsIcon icon={Icon} className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
            <span className="sr-only">{info.label}</span>
          </button>
        );
      })}
    </ChoiceGroup>
  );
}

export function SourceStatusPopover({ source, nodeCount }: { source: SavedSource; nodeCount: number }) {
  const [open, setOpen] = useState(false);
  if (!isSourceParsed(source) || source.useProxyProviders) return null;
  const info = userInfoSummary(source.subscriptionUserInfo);
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      side="bottom"
      align="start"
      ariaLabel="订阅信息"
      className="w-[260px] p-3"
      trigger={
        <button
          type="button"
          title="查看流量/到期"
          className="inline-flex h-6 popover-in pressable items-center gap-1 rounded-pill bg-teal/15 px-1.5 text-12 font-medium whitespace-nowrap text-teal outline-none hover:bg-teal/25"
        >
          <HugeiconsIcon icon={Check} className="size-3" strokeWidth={2} aria-hidden="true" />
          {nodeCount} 节点
          <HugeiconsIcon icon={Menu} className="size-3 text-teal/70" aria-hidden="true" />
        </button>
      }
    >
      <div className="flex flex-col gap-2 text-12">
        <div className="flex items-center gap-2">
          <HugeiconsIcon icon={CircleHelp} className="size-4 text-teal" strokeWidth={1.75} aria-hidden="true" />
          <p className="font-medium text-fg">订阅信息</p>
        </div>
        {info?.label || info?.expire ? (
          <div className="flex flex-col gap-1 text-fg-3">
            {info.label && <p>已用流量：{info.label}</p>}
            {info.expire && <p>到期时间：{info.expire}</p>}
          </div>
        ) : (
          <p className="leading-relaxed text-fg-3">暂无已用流量/到期时间信息</p>
        )}
      </div>
    </Popover>
  );
}

const categoryLabels: Record<string, string> = {
  network: '网络错误',
  parse: '解析失败',
  format: '格式错误',
  security: '安全拦截',
};

const suggestions: Record<string, string[]> = {
  network: [
    '确认订阅链接可以在浏览器中正常打开',
    '稍后重试，或检查机场是否限制了服务器 IP',
    '若订阅限制服务器拉取，可在高级编辑中开启 proxy-providers 模式',
  ],
  parse: [
    '确认内容是 Clash YAML、节点分享链接或 Base64 订阅',
    '若订阅需要特定客户端 UA，可尝试开启 proxy-providers 模式',
  ],
  format: ['检查 YAML 缩进与 proxies 字段', '节点链接需每行一个'],
  security: ['订阅地址指向本机、内网或保留地址，已被拦截', '确需使用时，请在订阅页的“订阅源安全”中允许内网订阅源'],
};

export function ImportErrorBadge({ status }: { status: SourceStatus }) {
  if (!status.error) return null;
  const category = status.errorCategory ?? 'network';
  const label = (categoryLabels[category] ?? '导入失败').slice(0, 6);
  const time = status.failedAt
    ? new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(
        status.failedAt,
      )
    : '未知时间';
  const actions = suggestions[category] ?? [];
  const copy = (text: string) => copyText(text, '错误详情');
  return (
    <DialogRoot>
      <DialogTriggerButton label={label} />
      <FormDialogContent className="sm:max-w-120">
        <FormDialogBody className="gap-4">
          <ComposeHeader title="导入错误" description="根据错误类型调整订阅源后重新导入。" />
          <div className="flex flex-wrap items-center gap-1.5 text-12 text-fg-3">
            <Tag tint="rose" icon={CircleAlert}>
              {categoryLabels[category] ?? '导入失败'}
              {status.httpStatus ? ` · HTTP ${status.httpStatus}` : ''}
            </Tag>
            <Tag icon={Clock}>{time}</Tag>
          </div>
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <span className="text-12 text-fg-3">错误信息</span>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => void copy(status.error ?? '')}
                className="p-0 text-fg-3 hover:bg-transparent hover:text-fg"
              >
                <HugeiconsIcon aria-hidden="true" icon={Copy} className="h-3 w-3" />
                复制
              </Button>
            </div>
            <div className="rounded-control bg-inset/50 p-3 font-mono text-12 break-all whitespace-pre-wrap text-fg ring-1 ring-inset ring-line-subtle">
              {status.error}
            </div>
          </div>
          {actions.length > 0 && (
            <div className="flex flex-col gap-2">
              <span className="text-12 text-fg-3">建议操作</span>
              <div className="flex flex-col gap-1.5">
                {actions.map((action, index) => (
                  <div
                    key={action}
                    className="flex rise-in items-start gap-2 rounded-control px-1 py-1"
                    style={{ animationDelay: `${index * 40}ms` }}
                  >
                    <HugeiconsIcon icon={ChevronRight} className="mt-0.5 size-3.5 shrink-0 text-fg-3" aria-hidden />
                    <span className="text-12 text-pretty text-fg">{action}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </FormDialogBody>
      </FormDialogContent>
    </DialogRoot>
  );
}

function DialogTriggerButton({ label }: { label: string }) {
  return (
    <DialogTrigger
      render={
        <Button
          variant="ghost"
          size="sm"
          aria-label="查看错误详情"
          className="popover-in rounded-xs bg-rose/12 text-rose hover:bg-rose/20 hover:text-rose"
        />
      }
    >
      <HugeiconsIcon icon={CircleAlert} className="size-3" aria-hidden />
      <span>{label}</span>
    </DialogTrigger>
  );
}

export function AddSourceMenu({ onAdd, compact = false }: { onAdd: (type: SourceType) => void; compact?: boolean }) {
  return (
    <MenuRoot>
      <MenuTrigger
        render={
          <Button
            variant="outline"
            size="sm"
            className={cn(addTileClass, 'group/add w-full text-12 font-normal', compact ? 'h-7' : 'h-8')}
          />
        }
      >
        <HugeiconsIcon
          icon={Plus}
          className="size-3.5 transition-transform duration-200 group-hover/add:rotate-90 motion-reduce:transition-none"
          aria-hidden
        />
        添加订阅/节点源
      </MenuTrigger>
      <MenuContent align="start" className="w-(--anchor-width)">
        <MenuGroup>
          {sourceTypes.map((type) => {
            const info = sourceTypeInfo[type];
            const Icon = info.icon;
            return (
              <MenuItem key={type} onClick={() => onAdd(type)} className="h-auto min-h-13 gap-3 py-2">
                <span className="flex size-7 shrink-0 items-center justify-center rounded-pill bg-accent-soft text-accent-text">
                  <HugeiconsIcon icon={Icon} className="size-3.5" aria-hidden />
                </span>
                <span>
                  <span className="block text-12 font-medium text-fg">{info.label}</span>
                  <span className="block text-12 text-fg-3">{info.description}</span>
                </span>
              </MenuItem>
            );
          })}
        </MenuGroup>
      </MenuContent>
    </MenuRoot>
  );
}

// ---- 高级编辑 ----

export function SourceEditorDialog({ sourceId, onClose }: { sourceId: string | null; onClose: () => void }) {
  const current = useEditorStore((s) => s.config.sources?.find((item) => item.id === sourceId) ?? null);
  // 关闭退场时保留最后一次的导入源，避免弹窗内容清空后闪成空框
  const source = useRetained(current);
  const { patchSource } = useSourceActions();
  const preview = source ? formatNodeName('香港 01', source.tag || 'A', source.nameTemplate) : '';
  const providers = source?.useProxyProviders === true;
  return (
    <DialogRoot open={current !== null} onOpenChange={(open) => !open && onClose()}>
      <FormDialogContent className="sm:max-w-4xl">
        <FormDialogBody>
          <ComposeHeader
            title={source ? `高级编辑 · ${sourceTypeInfo[source.type].label}` : '高级编辑'}
            description="修改即时生效，可随时撤销。"
          />
          {source && (
            <>
              <ComposeSection
                label="节点命名"
                aside={providers ? <span className="text-12 text-amber">proxy-providers 模式下不生效</span> : undefined}
                help={
                  <>
                    可用占位符 <code className="font-mono text-fg">{'{tag}'}</code>、
                    <code className="font-mono text-fg">{'{name}'}</code>；留空则使用默认模板{' '}
                    <code className="font-mono text-fg">{DEFAULT_NODE_NAME_TEMPLATE}</code>。
                  </>
                }
              >
                <div className="grid gap-2 sm:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)]">
                  <IconInput
                    icon={TagIcon}
                    value={source.tag ?? ''}
                    onChange={(e) => patchSource(source.id, { tag: e.target.value })}
                    placeholder="标签，例如 A / 订阅1 / 自建1"
                    aria-label="标签（tag）"
                  />
                  <IconInput
                    icon={Braces}
                    value={source.nameTemplate ?? DEFAULT_NODE_NAME_TEMPLATE}
                    onChange={(e) => patchSource(source.id, { nameTemplate: e.target.value })}
                    aria-label="节点命名模板"
                    spellCheck={false}
                    inputClassName="font-mono text-12"
                  />
                </div>
                <p className="flex min-w-0 items-center gap-2 text-12 text-fg-3">
                  预览
                  <HugeiconsIcon icon={ArrowRight} className="size-3 shrink-0" aria-hidden />
                  <Tag mono>{preview || '—'}</Tag>
                </p>
              </ComposeSection>

              <ComposeSection label={sourceTypeInfo[source.type].label}>
                {source.type === 'url' ? (
                  <div className="flex flex-col gap-3">
                    <IconInput
                      icon={Link2}
                      value={source.content}
                      onChange={(e) => patchSource(source.id, { content: e.target.value })}
                      placeholder={sourceTypeInfo.url.placeholder}
                      aria-label="订阅链接"
                      spellCheck={false}
                      inputClassName="font-mono text-12"
                    />
                    <FetchMethodField source={source} onChange={(patch) => patchSource(source.id, patch)} />
                    {/* 通过节点拉取时由主控取得节点，不再需要交给客户端的 proxy-providers 模式 */}
                    {source.fetchClientId === undefined && (
                      <div
                        className={cn(
                          'flex min-w-0 flex-col overflow-hidden rounded-control ring-1 ring-inset transition-colors duration-200',
                          providers ? 'bg-amber/6 ring-amber/30' : 'bg-inset/40 ring-line-subtle',
                        )}
                      >
                        <div className="flex items-center justify-between gap-4 px-3.5 py-3">
                          <div className="flex min-w-0 flex-col gap-0.5">
                            <span
                              id={`${source.id}-providers`}
                              className="flex items-center gap-1.5 text-13 font-medium"
                            >
                              proxy-providers 模式
                              {providers && <Tag tint="amber">客户端拉取</Tag>}
                              <HelpPopover
                                label="proxy-providers 模式说明"
                                side="bottom"
                                align="start"
                                contentClassName="w-[360px] p-3"
                              >
                                <div className="flex flex-col gap-2 text-12">
                                  <p className="leading-relaxed text-fg-3">
                                    部分订阅限制服务器 IP 拉取，url 无法在主控内解析。开启后不再拉取/解析该
                                    url，而是在最终配置中写入
                                    <span className="font-mono"> proxy-providers</span>，交由客户端自行拉取节点。
                                  </p>
                                  <div className="flex flex-col gap-1 border-t border-line-subtle pt-2 text-fg-3">
                                    <p className="font-medium text-fg">开启后：</p>
                                    <ul className="ml-4 flex list-disc flex-col gap-1">
                                      <li>无法在预览中查看/管理该 url 的节点</li>
                                      <li>无法将这些节点用于中转代理组、分流组高级模式等高级功能</li>
                                      <li>节点命名模板与 tag 在该模式下不生效</li>
                                    </ul>
                                  </div>
                                </div>
                              </HelpPopover>
                            </span>
                            <span className="text-12 text-pretty text-fg-3">
                              {providers
                                ? '主控不再拉取该订阅，最终配置写入 proxy-providers 由客户端获取节点。'
                                : '导入报“未解析到有效节点 / 获取失败”时，优先改为通过节点拉取；仍不行再开启此模式。'}
                            </span>
                          </div>
                          <Switch
                            checked={providers}
                            onChange={(checked) =>
                              patchSource(source.id, {
                                useProxyProviders: checked || undefined,
                                providerFileName: source.providerFileName || newProviderFileName(),
                                // 客户端自行拉取时不再经节点代拉
                                ...(checked ? { fetchClientId: undefined } : {}),
                              })
                            }
                            aria-labelledby={`${source.id}-providers`}
                          />
                        </div>
                        {providers && (
                          <div className="flex flex-col gap-3 border-t border-amber/20 px-3.5 py-3">
                            <div className="flex min-w-0 flex-col gap-1.5">
                              <label htmlFor={`${source.id}-provider-file`} className="text-12 font-medium text-fg-2">
                                Provider 名称
                              </label>
                              <div className="flex min-w-0 items-center gap-1.5">
                                <IconInput
                                  id={`${source.id}-provider-file`}
                                  icon={FileCode}
                                  className="flex-1"
                                  value={source.providerFileName ?? ''}
                                  onChange={(event) => {
                                    const value = event.target.value;
                                    if (/^[A-Za-z0-9_-]{0,64}$/.test(value))
                                      patchSource(source.id, { providerFileName: value });
                                  }}
                                  placeholder="字母、数字、下划线或连字符"
                                  spellCheck={false}
                                  inputClassName="font-mono text-12"
                                />
                                <span className="shrink-0 font-mono text-12 text-fg-3">.yaml</span>
                              </div>
                              <p className="text-12 text-pretty text-fg-3">
                                同时作为 proxy-providers 的名称和客户端缓存文件名（./proxy_providers/
                                {source.providerFileName || '名称'}.yaml），最多 64 个字符，不能与其他订阅重复。
                              </p>
                            </div>
                            <div className="flex min-w-0 items-start justify-between gap-3">
                              <div className="flex min-w-0 flex-col gap-0.5">
                                <span id={`${source.id}-provider-proxy`} className="text-12 font-medium text-fg-2">
                                  通过代理获取订阅
                                </span>
                                <p className="text-12 text-pretty text-fg-3">
                                  默认直连（DIRECT）；开启后不指定出口，由客户端决定获取方式。
                                </p>
                              </div>
                              <Switch
                                checked={source.providerUseProxy === true}
                                onChange={(checked) => patchSource(source.id, { providerUseProxy: checked })}
                                aria-labelledby={`${source.id}-provider-proxy`}
                              />
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                    <Disclosure
                      title="流量与到期信息"
                      summary={source.userinfoUrl || source.userinfoUserAgent ? '已自定义' : '使用订阅源 URL'}
                      defaultOpen={Boolean(source.userinfoUrl || source.userinfoUserAgent)}
                    >
                      <div className="grid gap-2 sm:grid-cols-2">
                        <IconInput
                          icon={Gauge}
                          value={source.userinfoUrl ?? ''}
                          onChange={(e) => patchSource(source.id, { userinfoUrl: e.target.value })}
                          placeholder="流量信息 URL，留空使用订阅源 URL"
                          aria-label="流量/到期信息 URL（可选）"
                          spellCheck={false}
                          inputClassName="text-12"
                        />
                        <IconInput
                          icon={UserRound}
                          value={source.userinfoUserAgent ?? ''}
                          onChange={(e) => patchSource(source.id, { userinfoUserAgent: e.target.value })}
                          placeholder="User-Agent，例如 clash.meta/v1.19.16"
                          aria-label="流量信息 User-Agent（可选）"
                          spellCheck={false}
                          inputClassName="text-12"
                        />
                      </div>
                      <p className="text-12 text-pretty text-fg-3">
                        有些订阅源不直接返回 <span className="font-mono">subscription-userinfo</span>
                        ，但提供独立的流量接口。设置后，导入/刷新时会额外抓取该接口，更新这个源的流量与到期快照。
                      </p>
                    </Disclosure>
                  </div>
                ) : (
                  <CodeEditor
                    language={source.type === 'yaml' ? 'yaml' : 'plaintext'}
                    value={source.content}
                    onChange={(value) => patchSource(source.id, { content: value })}
                    placeholder={sourceTypeInfo[source.type].placeholder}
                    height="min(56vh, 520px)"
                    ariaLabel="订阅源配置内容"
                    allowFullscreen
                    fullscreenTitle={sourceTypeInfo[source.type].label}
                  />
                )}
              </ComposeSection>
            </>
          )}
        </FormDialogBody>
        <FormDialogFooter message="修改已自动应用到草稿。">
          <Button variant="primary" size="sm" onClick={onClose}>
            完成
          </Button>
        </FormDialogFooter>
      </FormDialogContent>
    </DialogRoot>
  );
}

// ---- 源列表 ----

/** 导入源列表：快捷模式与高级模式“节点导入”共用 */
export function SourcesList({ compact = false }: { compact?: boolean }) {
  const sources = useEditorStore((s) => s.config.sources) ?? EMPTY_SOURCES;
  const status = useEditorStore((s) => s.sourceStatus);
  const nodeTotal = useEditorStore((s) => s.nodes.length);
  const actions = useSourceActions();
  const importer = useSourceImport();
  const counts = useNodeCounts();
  const [expanded, setExpanded] = useState<string | null>(null);
  const pending = importer.isPending;
  const session = useEditorStore((s) => s.session);
  const epoch = useAuthStore((s) => s.sessionEpoch);
  const lastError = sources.map((s) => status[s.id]?.error).find(Boolean);

  return (
    <>
      <div className="flex flex-col gap-2">
        {sources.map((source, index) => {
          const info = sourceTypeInfo[source.type];
          const state = status[source.id] ?? {};
          const parsed = isSourceParsed(source);
          const importing = state.importing === true;
          const hasContent = source.content.trim() !== '';
          return (
            <div
              key={source.id}
              className={cn(
                'group/source relative flex flex-shrink-0 rise-in flex-col gap-2 overflow-hidden rounded-control bg-raised p-2.5 ring-1 ring-inset ring-line-subtle transition-shadow duration-200 focus-within:ring-line hover:ring-line',
                importing && 'ring-accent/40',
                !importing && state.error && 'ring-rose/30',
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <SourceTypeChoices
                    value={source.type}
                    onChange={(type) => actions.setType(source.id, type)}
                    compact={compact}
                  />
                  <span className="truncate text-12 font-medium text-fg-2">
                    {sourceDisplayLabel(source.type, source.tag, index + 1, sources.length)}
                  </span>
                  {source.useProxyProviders && <Tag tint="amber">providers</Tag>}
                  {source.fetchClientId && <Tag tint="sky">节点拉取</Tag>}
                  <SourceStatusPopover source={source} nodeCount={counts.get(source.id) ?? 0} />
                  {!importing && <ImportErrorBadge status={state} />}
                </div>
                <div className="flex shrink-0 items-center gap-0.5">
                  <div className="flex flex-col opacity-60 transition-opacity group-focus-within/source:opacity-100 group-hover/source:opacity-100">
                    <IconButton
                      size="bare"
                      label="上移"
                      onClick={() => actions.move(source.id, -1)}
                      disabled={index <= 0}
                      className="flex h-3.5 w-4 items-center justify-center rounded-xs text-fg-3 transition-colors hover:bg-transparent hover:text-accent-text disabled:cursor-not-allowed disabled:opacity-30 [&_svg]:size-2.5"
                    >
                      <HugeiconsIcon icon={ChevronUp} aria-hidden />
                    </IconButton>
                    <IconButton
                      size="bare"
                      label="下移"
                      onClick={() => actions.move(source.id, 1)}
                      disabled={index >= sources.length - 1}
                      className="flex h-3.5 w-4 items-center justify-center rounded-xs text-fg-3 transition-colors hover:bg-transparent hover:text-accent-text disabled:cursor-not-allowed disabled:opacity-30 [&_svg]:size-2.5"
                    >
                      <HugeiconsIcon icon={ChevronDown} aria-hidden />
                    </IconButton>
                  </div>
                  <IconButton
                    size="bare"
                    label="高级编辑"
                    onClick={() => setExpanded(source.id)}
                    className="size-6 rounded-pill p-1 text-fg-3 hover:bg-hover hover:text-fg [&_svg]:size-3.5"
                  >
                    <HugeiconsIcon icon={Maximize2} aria-hidden />
                  </IconButton>
                  <IconButton
                    size="bare"
                    label={importing ? '导入中' : parsed ? '重新导入' : '导入此源'}
                    onClick={() => importer.mutate([source.id])}
                    disabled={!hasContent || pending || source.useProxyProviders === true}
                    aria-busy={importing || undefined}
                    className={cn(
                      'size-6 rounded-pill p-1 transition-colors disabled:opacity-100 [&_svg]:size-3.5',
                      importing
                        ? 'text-accent-text'
                        : parsed
                          ? 'text-teal hover:text-teal'
                          : hasContent
                            ? 'text-fg-3 hover:bg-accent/10 hover:text-accent-text'
                            : 'cursor-not-allowed text-fg-3',
                    )}
                  >
                    {importing ? <Spinner size={14} /> : <HugeiconsIcon icon={Check} aria-hidden />}
                  </IconButton>
                  {sources.length > 1 && (
                    <IconButton
                      size="bare"
                      label="删除导入源"
                      onClick={() => actions.remove(source.id)}
                      className="size-6 rounded-pill p-1 text-fg-3 transition-colors hover:bg-rose/10 hover:text-rose [&_svg]:size-3.5"
                    >
                      <HugeiconsIcon icon={X} aria-hidden />
                    </IconButton>
                  )}
                </div>
              </div>
              {source.type === 'url' ? (
                <IconInput
                  icon={Link2}
                  value={source.content}
                  onChange={(e) => actions.patchSource(source.id, { content: e.target.value })}
                  placeholder={info.placeholder}
                  aria-label={`${info.label} ${index + 1}`}
                  spellCheck={false}
                  inputClassName="font-mono text-12"
                />
              ) : (
                <CodeEditor
                  language={source.type === 'yaml' ? 'yaml' : 'plaintext'}
                  value={source.content}
                  onChange={(value) => actions.patchSource(source.id, { content: value })}
                  placeholder={info.placeholder}
                  ariaLabel={`${info.label} ${index + 1}`}
                  height={180}
                  className="rounded-control shadow-[inset_0_0_0_1px_var(--line-subtle)]"
                  allowFullscreen
                  fullscreenTitle={sourceDisplayLabel(source.type, source.tag, index + 1, sources.length)}
                />
              )}
            </div>
          );
        })}
        <div className="grid shrink-0 gap-2 sm:grid-cols-[1fr_auto]">
          <AddSourceMenu onAdd={actions.add} compact={compact} />
          <MyInboundPicker key={`${session}:${epoch}`} compact={compact} onImport={(ids) => importer.mutate(ids)} />
        </div>
        {lastError && !pending && (
          <div role="alert" className="flex flex-shrink-0 rise-in items-start gap-2 text-12 text-rose">
            <HugeiconsIcon icon={CircleAlert} className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            <span className="min-w-0 break-words">{lastError}</span>
          </div>
        )}
        {nodeTotal > 0 && (
          <div className="flex flex-shrink-0 items-center gap-2">
            <Tag tint="teal" icon={Check}>
              {nodeTotal} 个节点已解析
            </Tag>
          </div>
        )}
      </div>
      <SourceEditorDialog sourceId={expanded} onClose={() => setExpanded(null)} />
    </>
  );
}
