import {
  GlobeIcon as Globe,
  Layers01Icon as Layers,
  LinkIcon,
  ListIcon as List,
  ListOrderedIcon as ListOrdered,
  ServerIcon as Server,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon, type IconSvgElement } from '@hugeicons/react';
import { type KeyboardEvent, type ReactNode, useRef, useState } from 'react';
import { Tag } from '@/components/display/cells';
import { cn } from '@/lib/utils';
import { DialerSection } from '@/pages/clash/editor/advanced/dialer-section';
import { DnsSection } from '@/pages/clash/editor/advanced/dns-section';
import { SectionHeader, SectionPaneContext, sectionBody } from '@/pages/clash/editor/advanced/section-header';
import { ProxyGroupsSection } from '@/pages/clash/editor/groups/proxy-groups-section';
import { NodeManagementSection } from '@/pages/clash/editor/nodes/nodes-section';
import { SourcesList } from '@/pages/clash/editor/nodes/sources-panel';
import { RulesManagementSection } from '@/pages/clash/editor/rules/rules-management';
import { useEditorStore } from '@/pages/clash/editor/state/store';
import { usePreview } from '@/pages/clash/editor/state/use-editor-actions';

type SectionKey = 'input' | 'filter' | 'chain' | 'proxy' | 'rules' | 'dns';

const SECTIONS: {
  key: SectionKey;
  label: string;
  description: string;
  icon: IconSvgElement;
}[] = [
  { key: 'input', label: '节点导入', description: '导入订阅链接或节点文本，作为生成配置的节点来源。', icon: Server },
  { key: 'filter', label: '节点管理', description: '按名称过滤、删除或恢复节点，并配置端口监听。', icon: List },
  { key: 'chain', label: '中转', description: '为落地节点配置前置中转，组成链式代理。', icon: LinkIcon },
  { key: 'proxy', label: '分流组', description: '启用或重命名分流代理组，调整类型与策略。', icon: Layers },
  { key: 'rules', label: '规则', description: '查看已启用的规则，调整匹配优先级。', icon: ListOrdered },
  { key: 'dns', label: 'DNS', description: '直接编辑基础配置与 DNS 片段（YAML）。', icon: Globe },
];
const tabId = (key: SectionKey) => `advanced-tab-${key}`;
const panelId = 'advanced-panel';
const noop = () => {};

function InputSection({ isExpanded, onToggle }: { isExpanded: boolean; onToggle: () => void }) {
  const count = useEditorStore((s) => s.config.sources?.length ?? 0);
  return (
    <div>
      <SectionHeader
        icon={Server}
        title="节点导入"
        isExpanded={isExpanded}
        onToggle={onToggle}
        badge={count > 0 && <Tag tint="sky">{count} 个导入源</Tag>}
      />
      {isExpanded && (
        <div className={sectionBody('flex flex-col gap-2')}>
          <SourcesList compact />
        </div>
      )}
    </div>
  );
}

/** 高级模式：左侧分区菜单，点击后在右侧展示对应分区；↑↓ / Home / End 可在菜单内切换。 */
export function AdvancedMode() {
  const [active, setActive] = useState<SectionKey>('input');
  const scrollRef = useRef<HTMLDivElement>(null);
  const previewError = usePreview().data?.error ?? null;
  const counts: Partial<Record<SectionKey, number>> = {
    input: useEditorStore((s) => s.config.sources?.length ?? 0),
    filter: useEditorStore((s) => s.nodes.length),
    chain: useEditorStore((s) => s.config.dialerProxyGroups?.length ?? 0),
  };
  const select = (key: SectionKey, focus = false) => {
    setActive(key);
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
    if (focus) document.getElementById(tabId(key))?.focus();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = SECTIONS.findIndex((section) => section.key === active);
    const last = SECTIONS.length - 1;
    const next =
      event.key === 'ArrowDown' || event.key === 'ArrowRight'
        ? index === last
          ? 0
          : index + 1
        : event.key === 'ArrowUp' || event.key === 'ArrowLeft'
          ? index === 0
            ? last
            : index - 1
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? last
              : -1;
    if (next < 0) return;
    event.preventDefault();
    select(SECTIONS[next].key, true);
  };
  const current = SECTIONS.find((section) => section.key === active) ?? SECTIONS[0];
  const sections: Record<SectionKey, ReactNode> = {
    input: <InputSection isExpanded onToggle={noop} />,
    filter: <NodeManagementSection isExpanded onToggle={noop} />,
    chain: <DialerSection isExpanded onToggle={noop} />,
    proxy: <ProxyGroupsSection isExpanded onToggle={noop} />,
    rules: <RulesManagementSection isExpanded onToggle={noop} />,
    dns: <DnsSection isExpanded onToggle={noop} error={previewError} />,
  };

  return (
    <div className="flex min-h-0 flex-1 max-sm:flex-col">
      <div
        role="tablist"
        aria-label="高级模式分区"
        aria-orientation="vertical"
        onKeyDown={onKeyDown}
        className="no-scrollbar flex w-48 shrink-0 flex-col gap-0.5 overflow-y-auto border-r border-line-subtle bg-inset/30 p-2 max-sm:w-full max-sm:flex-row max-sm:overflow-x-auto max-sm:border-r-0 max-sm:border-b"
      >
        <p className="px-2 pt-1 pb-1.5 text-11 font-medium tracking-wide text-fg-4 uppercase max-sm:hidden">配置分区</p>
        {SECTIONS.map(({ key, label, icon: Icon }, index) => {
          const selected = key === active;
          const count = counts[key];
          return (
            <button
              key={key}
              id={tabId(key)}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-controls={panelId}
              tabIndex={selected ? 0 : -1}
              onClick={() => select(key)}
              style={{ animationDelay: `${index * 30}ms` }}
              className={cn(
                'group relative flex h-8 shrink-0 rise-in items-center gap-2 rounded-control px-2 text-left text-13 transition-colors duration-150 outline-none focus-visible:ring-2 focus-visible:ring-accent/50',
                selected
                  ? 'bg-raised text-fg shadow-xs ring-1 ring-line-subtle'
                  : 'text-fg-3 hover:bg-hover hover:text-fg',
              )}
            >
              <span
                aria-hidden
                className={cn(
                  'flex size-5 shrink-0 items-center justify-center rounded-pill transition-colors duration-150 [&_svg]:size-3.5',
                  selected ? 'bg-accent-soft text-accent-text' : 'text-fg-3 group-hover:text-fg',
                )}
              >
                <HugeiconsIcon aria-hidden="true" icon={Icon} />
              </span>
              <span className="min-w-0 flex-1 truncate">{label}</span>
              {key === 'dns' && previewError ? (
                <>
                  <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-rose" />
                  <span className="sr-only">（配置有错误）</span>
                </>
              ) : (
                count !== undefined &&
                count > 0 && <span className="text-12 text-fg-3 tabular-nums max-sm:hidden">{count}</span>
              )}
            </button>
          );
        })}
      </div>
      <div
        ref={scrollRef}
        id={panelId}
        role="tabpanel"
        aria-labelledby={tabId(active)}
        className="min-h-0 min-w-0 flex-1 overflow-y-auto p-4 pt-5 sm:p-5 sm:pt-6"
      >
        <SectionPaneContext.Provider value={{ description: current.description }}>
          <div
            key={active}
            className="rise-in pb-2 motion-reduce:animate-none [&_.section-body]:mt-4 [&_.section-body]:pl-0"
          >
            {sections[active]}
          </div>
        </SectionPaneContext.Provider>
      </div>
    </div>
  );
}
