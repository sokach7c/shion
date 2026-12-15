import { Tabs } from '@base-ui/react/tabs';
import { ChevronDownIcon as ChevronDown, ChevronUpIcon as ChevronUp } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { type CSSProperties, lazy, type ReactNode, Suspense, useEffect } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { ButtonLink, IconButton } from '@/components/ui/button';
import { presetColorVar } from '@/constants/tint';
import { PageContainer } from '@/layout/components/page-container';
import { cn } from '@/lib/utils';
import { ClientHeader } from '@/pages/clients/detail/client-header';
import { ProfileCard } from '@/pages/clients/detail/client-panels';
import { ClientNotices, ClientVitals } from '@/pages/clients/detail/client-summary';
import { PublishButton, XrayDataBoundary } from '@/pages/clients/detail/xray/shared';
import { overviewSection, type SectionMeta, serverSections, xraySections } from '@/pages/clients/sections';
import { useClientActions } from '@/pages/clients/use-client-actions';
import type { Client, clientNeighbors } from '@/services/clients/model';
import { useXrayQuery } from '@/services/xray/queries';
import { isEditableTarget } from '@/utils/dom';

const ConfigView = lazy(() =>
  import('@/pages/clients/detail/xray/config/config-view').then((module) => ({ default: module.ConfigView })),
);
const InboundsView = lazy(() =>
  import('@/pages/clients/detail/xray/inbounds/inbounds-view').then((module) => ({ default: module.InboundsView })),
);
const OutboundsView = lazy(() =>
  import('@/pages/clients/detail/xray/outbounds/outbounds-view').then((module) => ({ default: module.OutboundsView })),
);
const ForwardsView = lazy(() =>
  import('@/pages/clients/detail/xray/forwards-view').then((module) => ({ default: module.ForwardsView })),
);
const RoutingView = lazy(() =>
  import('@/pages/clients/detail/xray/routing-view').then((module) => ({ default: module.RoutingView })),
);
const SettingsView = lazy(() =>
  import('@/pages/clients/detail/xray/settings-view').then((module) => ({ default: module.SettingsView })),
);
const ClientMonitor = lazy(() =>
  import('@/pages/clients/detail/client-monitor').then((module) => ({ default: module.ClientMonitor })),
);
const ClientTimeline = lazy(() =>
  import('@/pages/clients/detail/client-timeline').then((module) => ({ default: module.ClientTimeline })),
);

const sectionFallback = (
  <div role="status" className="py-6 text-13 text-fg-3">
    正在加载分区…
  </div>
);

type Nav = ReturnType<typeof clientNeighbors>;
type Neighbor = Nav['prev'];

const xrayViews = {
  inbounds: InboundsView,
  outbounds: OutboundsView,
  forwards: ForwardsView,
  routing: RoutingView,
  settings: SettingsView,
  config: ConfigView,
} as const;

function NavButton({ to, label, children }: { to: Neighbor; label: string; children: ReactNode }) {
  const [params] = useSearchParams();
  const tab = params.get('tab');
  if (!to)
    return (
      <IconButton label={label} disabled>
        {children}
      </IconButton>
    );
  return (
    <ButtonLink
      variant="ghost"
      size="icon-sm"
      to={`/clients/${to.id}${tab ? `?tab=${encodeURIComponent(tab)}` : ''}`}
      aria-label={`${label}：${to.name}`}
      title={to.name}
    >
      {children}
    </ButtonLink>
  );
}

/** 分区标签：图标 + 名称，选中时为浮起的胶囊；悬停提示该分区包含的内容。 */
function SectionTab({ section, active }: { section: SectionMeta; active: boolean }) {
  return (
    <Tabs.Tab
      value={section.value}
      title={section.hint}
      className={cn(
        'group inline-flex h-8 shrink-0 pressable items-center gap-1.5 rounded-control px-2.5 text-13 font-medium whitespace-nowrap outline-none focus-visible:shadow-[0_0_0_2px_var(--focus)]',
        active
          ? 'bg-raised text-fg shadow-[inset_0_0_0_1px_var(--line),0_1px_2px_rgb(0_0_0/0.06)]'
          : 'text-fg-3 hover:bg-hover hover:text-fg-2',
      )}
    >
      <HugeiconsIcon
        icon={section.icon}
        aria-hidden="true"
        strokeWidth={1.75}
        className={cn('size-3.5 transition-colors', active ? 'text-accent-text' : 'text-fg-4 group-hover:text-fg-3')}
      />
      {section.label}
    </Tabs.Tab>
  );
}

/**
 * 客户端详情：头部卡片（标识、状态、运行组件与操作），概览指标卡与提醒，
 * 下方为吸顶分区栏（概览 | Xray 入站 / 出站 / 路由 / 高级设置 / 配置预览，右侧发布）。
 * 概览为「监控 · 事件」主栏 + 右侧档案卡；Xray 分区沿用原有编辑视图。
 */
export function ClientDetail({ server, nav }: { server: Client; nav: Nav }) {
  useXrayQuery(server.id, true);
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const requested = params.get('tab');
  const tab = serverSections.some((s) => s.value === requested) ? (requested as string) : 'overview';
  const setTab = (value: string) => setParams(value === 'overview' ? {} : { tab: value });
  const actions = useClientActions({ onRemoved: () => navigate('/clients', { replace: true }) });
  const edit = () => actions.edit(server);
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (
        event.key !== 'e' ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        isEditableTarget(event.target) ||
        document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]')
      )
        return;
      event.preventDefault();
      actions.edit(server);
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [actions, server]);

  return (
    <PageContainer
      crumbs={[{ label: '代理管理' }, { label: '客户端管理', href: '/clients' }, { label: server.name }]}
      actions={() => (
        <div className="flex items-center gap-0.5 text-12 text-fg-3">
          <span className="mr-1 tnum max-sm:hidden">
            {nav.index} / {nav.total}
          </span>
          <NavButton to={nav.prev} label="上一台">
            <HugeiconsIcon aria-hidden="true" icon={ChevronUp} strokeWidth={1.5} />
          </NavButton>
          <NavButton to={nav.next} label="下一台">
            <HugeiconsIcon aria-hidden="true" icon={ChevronDown} strokeWidth={1.5} />
          </NavButton>
        </div>
      )}
      bodyClassName="px-6 pb-10 max-md:px-4"
      header={
        <div className="flex flex-col gap-3 px-6 pt-4 pb-5 max-md:px-4">
          <ClientHeader server={server} actions={actions} />
          <ClientNotices server={server} actions={actions} />
        </div>
      }
    >
      <Tabs.Root
        style={
          {
            '--client-chart-primary': presetColorVar(server.tint),
            '--client-chart-secondary': `color-mix(in oklab, ${presetColorVar(server.tint)} 60%, var(--fg))`,
          } as CSSProperties
        }
        value={tab}
        onValueChange={setTab}
        className="flex flex-col gap-5"
      >
        <div className="sticky top-0 z-20 -mx-6 flex items-center gap-3 bg-surface/90 px-6 py-2 shadow-[inset_0_-1px_0_var(--line-subtle)] backdrop-blur-md max-md:-mx-4 max-md:px-4">
          <Tabs.List
            aria-label="客户端详情菜单"
            className="flex min-w-0 [scrollbar-width:none] items-center gap-1 overflow-x-auto rounded-[10px] bg-inset/70 p-1 shadow-[inset_0_0_0_1px_var(--line-subtle)]"
          >
            <SectionTab section={overviewSection} active={tab === 'overview'} />
            <span aria-hidden="true" className="mx-1.5 flex shrink-0 items-center gap-1.5">
              <span className="h-4 w-px bg-line" />
              <span className="mono-label text-fg-4">Xray</span>
            </span>
            {xraySections.map((section) => (
              <SectionTab key={section.value} section={section} active={tab === section.value} />
            ))}
          </Tabs.List>
          {/* 快速发布：有未发布的配置变更时可点。 */}
          <div className="ml-auto flex shrink-0 items-center pl-2">
            <PublishButton server={server} />
          </div>
        </div>

        <Tabs.Panel value="overview" className="flex flex-col gap-6 outline-none">
          <Suspense fallback={sectionFallback}>
            <ClientVitals server={server} />
            <div className="grid grid-cols-1 items-start gap-6 @min-[1024px]:grid-cols-[minmax(0,1fr)_minmax(0,22rem)] @min-[1600px]:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]">
              <div className="flex min-w-0 flex-col gap-6">
                <ClientMonitor
                  server={server}
                  onEdit={() => navigate('/system/settings#probe')}
                  onInstall={() => void actions.install(server)}
                />
                <ClientTimeline id={server.id} />
              </div>
              <aside aria-label="客户端信息" className="min-w-0">
                <ProfileCard server={server} onEdit={edit} />
              </aside>
            </div>
          </Suspense>
        </Tabs.Panel>

        {xraySections.map((section) => {
          const View = xrayViews[section.value as keyof typeof xrayViews];
          return (
            <Tabs.Panel key={section.value} value={section.value} className="outline-none">
              <Suspense fallback={sectionFallback}>
                <XrayDataBoundary serverId={server.id} preview={section.value === 'config'}>
                  <View server={server} />
                </XrayDataBoundary>
              </Suspense>
            </Tabs.Panel>
          );
        })}
      </Tabs.Root>
      {actions.dialog}
    </PageContainer>
  );
}
