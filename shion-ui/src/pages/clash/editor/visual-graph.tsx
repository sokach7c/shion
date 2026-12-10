import {
  ArrowRight01Icon as ArrowRight,
  BoxIcon as Box,
  ChevronDownIcon as ChevronDown,
  ChevronRightIcon as ChevronRight,
  GlobeIcon as Globe,
  NetworkIcon as Network,
  RefreshCcwIcon as RefreshCcw,
  ServerIcon as Server,
  Shield01Icon as Shield,
  ZapIcon as Zap,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import type { PreviewResult } from '@/apis/clash';
import { ProtocolBadge } from '@/components/display/protocol-badge';
import { cn } from '@/lib/utils';
import { buildDisplayGroups, type DisplayGroup, stripEmoji } from '@/pages/clash/editor/state/groups';
import { targetLabel } from '@/pages/clash/editor/state/sources';
import { useEditorStore } from '@/pages/clash/editor/state/store';
import { useClashMeta } from '@/pages/clash/editor/state/use-editor-actions';
import { isInfoNode } from '@/services/subscription';

const legend = [
  { id: 'core', label: '核心', dot: 'bg-sky/50' },
  { id: 'dialer', label: '中转', dot: 'bg-amber/50' },
  { id: 'service', label: '常用', dot: 'bg-teal/50' },
  { id: 'social', label: '社交', dot: 'bg-violet/50' },
  { id: 'media', label: '媒体', dot: 'bg-rose/50' },
  { id: 'game', label: '游戏', dot: 'bg-accent/50' },
  { id: 'tech', label: '技术', dot: 'bg-sky/50' },
  { id: 'finance', label: '支付', dot: 'bg-amber/50' },
  { id: 'other', label: '其它', dot: 'bg-fg-3/50' },
  { id: 'custom', label: '自定义', dot: 'bg-accent/50' },
];

export const typeLabels: Record<string, string> = {
  select: '手动选择',
  'url-test': '自动测速',
  fallback: '故障切换',
  'load-balance': '负载均衡',
  'reject-first': '拦截',
  'direct-first': '直连',
};

const strategyLabels: Record<string, string> = {
  'round-robin': '轮询均摊',
  'sticky-sessions': '会话保持',
  'consistent-hashing': '稳定分配',
};

function GroupIcon({ type }: { type: string }) {
  const Icon =
    {
      select: Globe,
      'url-test': Zap,
      fallback: RefreshCcw,
      'load-balance': Network,
      'reject-first': Shield,
      'direct-first': Server,
    }[type] ?? Network;
  return <HugeiconsIcon aria-hidden="true" icon={Icon} className="h-3.5 w-3.5" />;
}

const nodeDot: Record<string, string> = {
  ss: 'bg-sky',
  vmess: 'bg-teal',
  vless: 'bg-violet',
  trojan: 'bg-rose',
  anytls: 'bg-teal',
  hysteria2: 'bg-accent',
};

function formatDefault(name: string) {
  if (name === 'DIRECT') return '直连';
  if (name === 'REJECT') return '拒绝';
  return stripEmoji(name);
}

function DialerStep({ vertical, children }: { vertical: boolean; children: ReactNode }) {
  return <div className={cn('flex items-center justify-center', !vertical && 'self-stretch')}>{children}</div>;
}

function DialerArrow({ vertical }: { vertical: boolean }) {
  return (
    <DialerStep vertical={vertical}>
      <HugeiconsIcon
        aria-hidden="true"
        icon={ArrowRight}
        className={cn('h-3 w-3 text-fg-3', vertical && 'rotate-90')}
      />
    </DialerStep>
  );
}

function DialerNodes({
  title,
  empty,
  nodes,
  color,
  vertical,
}: {
  title: string;
  empty: string;
  nodes: string[];
  color: 'blue' | 'green';
  vertical: boolean;
}) {
  return (
    <div
      className={cn(
        'rounded-pill p-2',
        color === 'blue'
          ? 'bg-sky/5 text-sky/90 shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--data-sky)_30%,transparent)]'
          : 'bg-teal/5 text-teal/90 shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--data-teal)_30%,transparent)]',
        vertical ? 'w-full' : 'min-w-0 flex-1',
      )}
    >
      <div className="mb-1 text-center text-12">{title}</div>
      {nodes.length === 0 ? (
        <div className="text-center text-12 text-fg-3">{empty}</div>
      ) : (
        <div className="flex max-h-36 flex-col gap-1 overflow-y-auto">
          {nodes.map((node) => (
            <div key={node} className="text-center text-12 break-all">
              {node}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function GroupsPreview({
  groups,
  defaults,
  vertical,
}: {
  groups: DisplayGroup[];
  defaults: Map<string, string>;
  vertical: boolean;
}) {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(['module:select', 'module:auto']));
  return (
    <div className="flex flex-col gap-1.5">
      {groups.map((group) => {
        const isExpanded = expanded.has(group.id);
        const hasRules = group.rules.length > 0;
        const def = defaults.get(group.name);
        return (
          <div
            key={group.id}
            className="group/card relative overflow-hidden rounded-control bg-raised shadow-[inset_0_0_0_1px_var(--line)] transition-colors"
          >
            {/* 左侧主题色强调条，同表格选中行 */}
            <span
              aria-hidden="true"
              className={cn(
                'pointer-events-none absolute inset-y-2 left-0 w-[3px] rounded-r-full bg-accent opacity-60 transition-opacity group-hover/card:opacity-100',
                isExpanded && 'opacity-100',
              )}
            />
            <div className="flex w-full items-center gap-2 p-2 pl-3 text-left">
              <button
                type="button"
                onClick={() =>
                  setExpanded((prev) => {
                    const next = new Set(prev);
                    if (next.has(group.id)) next.delete(group.id);
                    else next.add(group.id);
                    return next;
                  })
                }
                disabled={!hasRules}
                aria-expanded={hasRules ? isExpanded : undefined}
                className="flex min-w-0 flex-1 items-center gap-2 py-2 pr-2 text-left disabled:cursor-default"
              >
                {hasRules ? (
                  isExpanded ? (
                    <HugeiconsIcon aria-hidden="true" icon={ChevronDown} className="h-3.5 w-3.5 text-fg-3" />
                  ) : (
                    <HugeiconsIcon aria-hidden="true" icon={ChevronRight} className="h-3.5 w-3.5 text-fg-3" />
                  )
                ) : (
                  <HugeiconsIcon aria-hidden="true" icon={Box} className="h-3.5 w-3.5 text-fg-3" />
                )}
                <span className="text-13">{group.emoji}</span>
                <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 text-12 font-medium">
                  <span className="truncate">{stripEmoji(group.name)}</span>
                  {group.dialer && (
                    <span className="text-12 text-amber">
                      中转节点: {group.dialer.relayNodes.length} · 落地节点: {group.dialer.targetNodes.length}
                    </span>
                  )}
                </span>
                <span className="flex items-center gap-1.5">
                  <GroupIcon type={group.groupType} />
                  <span className="text-12 text-fg-3">{typeLabels[group.groupType] ?? group.groupType}</span>
                  {group.groupType === 'load-balance' && group.strategy && (
                    <span className="text-12 text-fg-3">策略：{strategyLabels[group.strategy] ?? group.strategy}</span>
                  )}
                  {def && <span className="text-12 text-fg-3">默认：{formatDefault(def)}</span>}
                </span>
              </button>
            </div>
            {group.dialer && (
              <div className="border-t p-2 shadow-[inset_0_0_0_1px_var(--line)]">
                <div className={cn('flex items-center gap-2', vertical ? 'flex-col' : 'flex-row')}>
                  <DialerStep vertical={vertical}>
                    <span className="rounded-xs bg-inset/40 px-2 py-1 text-12 whitespace-nowrap text-fg">我的流量</span>
                  </DialerStep>
                  <DialerArrow vertical={vertical} />
                  <DialerNodes
                    title="中转节点"
                    empty="未配置中转节点"
                    nodes={group.dialer.relayNodes}
                    color="blue"
                    vertical={vertical}
                  />
                  <DialerArrow vertical={vertical} />
                  <DialerNodes
                    title="落地节点"
                    empty="未选择落地节点"
                    nodes={group.dialer.targetNodes}
                    color="green"
                    vertical={vertical}
                  />
                  <DialerArrow vertical={vertical} />
                  <DialerStep vertical={vertical}>
                    <span className="rounded-xs bg-inset/40 px-2 py-1 text-12 whitespace-nowrap text-fg">谷歌服务</span>
                  </DialerStep>
                </div>
              </div>
            )}
            {isExpanded && hasRules && (
              <div className="flex flex-col gap-1 border-t p-2 shadow-[inset_0_0_0_1px_var(--line)]">
                {group.rules.map((rule) => (
                  <div key={rule.id} className="flex items-center gap-2 pl-5 text-12 text-fg-3">
                    <div
                      className={cn('h-1.5 w-1.5 rounded-full', rule.behavior === 'domain' ? 'bg-sky' : 'bg-accent')}
                    />
                    <span className="flex-1">{rule.name}</span>
                    <span className="rounded-xs bg-inset/40 px-1 py-0.5">{rule.behavior}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

function CustomRulesPreview() {
  const meta = useClashMeta();
  const config = useEditorStore((s) => s.config);
  const items = [
    ...(config.customRules ?? []).map((rule) => ({
      key: rule.id,
      type: rule.type,
      value: rule.value,
      target: targetLabel(rule.target, meta.data, config),
      noResolve: rule.noResolve === true,
    })),
    ...(config.customRuleSets ?? []).map((set) => ({
      key: set.id,
      type: 'RULE-SET',
      value: set.name,
      target: targetLabel(set.target, meta.data, config),
      noResolve: set.noResolve === true,
    })),
  ];
  if (items.length === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2 text-12 font-medium text-fg-3">
        <HugeiconsIcon aria-hidden="true" icon={Shield} className="h-3.5 w-3.5" />
        <span>自定义规则</span>
        <span className="text-12 text-fg-3">({items.length})</span>
      </div>
      <div className="flex flex-col gap-1 rounded-control bg-raised p-2 ring-1 ring-inset ring-line-subtle">
        {items.slice(0, 10).map((rule, index) => (
          <div
            key={rule.key}
            className="flex min-w-0 flex-wrap items-center gap-1 rounded-pill bg-inset/40 px-2 py-1 text-12"
          >
            <span className="w-5 shrink-0 text-fg-3 tabular-nums">{index + 1}.</span>
            <span className="rounded-xs bg-accent/10 px-1.5 py-0.5 font-medium text-accent-text shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--accent)_20%,transparent)]">
              {rule.type}
            </span>
            <span className="max-w-[14rem] min-w-0 truncate text-fg" title={rule.value}>
              {rule.value}
            </span>
            {rule.noResolve && (
              <span className="rounded-pill bg-inset/50 px-1.5 py-0.5 text-fg-3 ring-1 ring-inset ring-line-subtle">
                no-resolve
              </span>
            )}
            <HugeiconsIcon aria-hidden="true" icon={ArrowRight} className="h-3 w-3 shrink-0 text-fg-3" />
            <span
              className="max-w-[11rem] truncate rounded-pill bg-inset/50 px-1.5 py-0.5 text-accent-text ring-1 ring-inset ring-line-subtle"
              title={rule.target}
            >
              {rule.target}
            </span>
          </div>
        ))}
        {items.length > 10 && (
          <div className="py-1 text-center text-12 text-fg-3">... 还有 {items.length - 10} 条规则</div>
        )}
      </div>
    </div>
  );
}

export function VisualGraph({ preview }: { preview: PreviewResult | undefined }) {
  const meta = useClashMeta();
  const config = useEditorStore((s) => s.config);
  const nodes = useEditorStore((s) => s.nodes);
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const excluded = new Set(preview?.excludedNodes ?? []);
  const effective = nodes.filter((n) => !isInfoNode(n.name) && !excluded.has(n.name));
  const empty = effective.length === 0 && (preview?.stats.providerCount ?? 0) === 0;

  useEffect(() => {
    // The measured container only renders once there is something to draw.
    const el = ref.current;
    if (empty || !el) return;
    const measure = () => {
      const style = getComputedStyle(el);
      setWidth(el.clientWidth - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [empty]);

  const visibleGroups = (preview?.groups ?? []).filter((g) => !g.hidden);
  const groups = buildDisplayGroups(
    visibleGroups.map((g) => g.name),
    config,
    meta.data,
  );
  const defaults = new Map(
    visibleGroups.filter((g) => g.type === 'select' && g.proxies[0]).map((g) => [g.name, g.proxies[0]]),
  );
  const inUse = new Set(groups.map((g) => g.category));

  if (empty) {
    return (
      <div className="flex h-full flex-col items-center justify-center py-16 text-fg-3">
        <HugeiconsIcon aria-hidden="true" icon={Network} className="mb-3 h-12 w-12 opacity-50" />
        <p className="text-13">添加节点后显示可视化关系图</p>
      </div>
    );
  }

  return (
    <div ref={ref} className="flex h-full flex-col gap-3 overflow-auto p-4">
      <div className="flex flex-wrap gap-2 border-b pb-3 shadow-[inset_0_0_0_1px_var(--line)]">
        {legend
          .filter((item) => inUse.has(item.id))
          .map((item) => (
            <div key={item.id} className="flex items-center gap-1.5 text-12 text-fg-3">
              <div className={cn('h-2.5 w-2.5 rounded-xs', item.dot)} />
              <span>{item.label}</span>
            </div>
          ))}
      </div>
      <div className="grid grid-cols-3 gap-2 text-center">
        <div className="rounded-control bg-inset/40 p-2">
          <div className="text-16 font-medium text-fg">{effective.length}</div>
          <div className="text-12 text-fg-3">节点</div>
        </div>
        <div className="rounded-control bg-inset/40 p-2">
          <div className="text-16 font-medium text-fg">{groups.length}</div>
          <div className="text-12 text-fg-3">代理组</div>
        </div>
        <div className="rounded-control bg-inset/40 p-2">
          <div className="text-16 font-medium text-violet">{groups.reduce((sum, g) => sum + g.rules.length, 0)}</div>
          <div className="text-12 text-fg-3">规则集</div>
        </div>
      </div>
      <GroupsPreview groups={groups} defaults={defaults} vertical={width > 0 && width < 420} />
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between text-12 font-medium text-fg-3">
          <span className="flex items-center gap-2">
            <HugeiconsIcon aria-hidden="true" icon={Server} className="h-3.5 w-3.5" />
            节点列表
          </span>
          <span className="text-12 text-fg-3">共 {effective.length} 个</span>
        </div>
        <div className="flex max-h-48 flex-col gap-1 overflow-y-auto rounded-control bg-inset/40 p-2">
          {effective.slice(0, 50).map((node) => (
            <div key={node.name} className="flex items-center gap-2 rounded-pill px-2 py-1 text-12 hover:bg-hover">
              <div className={cn('h-2 w-2 flex-shrink-0 rounded-full', nodeDot[node.type] ?? 'bg-fg-3')} />
              <span className="min-w-0 flex-1 truncate font-medium text-fg" title={node.name}>
                {node.name}
              </span>
              <ProtocolBadge type={node.type} className="flex-shrink-0" />
            </div>
          ))}
          {effective.length > 50 && (
            <div className="py-1 text-center text-12 text-fg-3">... 还有 {effective.length - 50} 个节点</div>
          )}
        </div>
      </div>
      <CustomRulesPreview />
    </div>
  );
}
