import {
  Activity01Icon as Activity,
  ArchiveIcon as Archive,
  BellIcon as Bell,
  DatabaseIcon as Database,
  GlobeIcon as Globe,
  Radar01Icon as Radar,
  RefreshCwIcon as RefreshCw,
  RssIcon as Rss,
  Shield01Icon as Shield,
  ShieldCheckIcon as ShieldCheck,
  ZapIcon as Zap,
} from '@hugeicons/core-free-icons';
import type { IconSvgElement } from '@hugeicons/react';
import { HugeiconsIcon } from '@hugeicons/react';
import type { ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { SourceSecurityFields } from '@/features/subscription/subscription-dialogs';
import { PageContainer } from '@/layout/components/page-container';
import { cn } from '@/lib/utils';
import { AccessSection } from '@/pages/settings/access-section';
import { AuthorizationSettings } from '@/pages/settings/authorization-settings';
import { CdnSection } from '@/pages/settings/data/cdn-section';
import { FakeSitesSection } from '@/pages/settings/data/fake-sites-section';
import { GeodataSection } from '@/pages/settings/data/geodata-section';
import { StorageSection } from '@/pages/settings/data/storage-section';
import { MetricStorageSection } from '@/pages/settings/monitoring/metric-storage-section';
import { NetworkProbesSection } from '@/pages/settings/monitoring/network-probes-section';
import { ProbeSettingsSection } from '@/pages/settings/monitoring/probe-settings-section';
import { NotificationSettings } from '@/pages/settings/notification-settings';
import { AgentUpdatesSection } from '@/pages/settings/operations/agent-updates-section';
import { BackupsSection } from '@/pages/settings/operations/backups-section';
import { HistorySection } from '@/pages/settings/operations/history-section';
import { SecuritySection } from '@/pages/settings/security-section';
import { SettingsSection } from '@/pages/settings/settings-section';
import { TurnstileSection } from '@/pages/settings/turnstile-section';
import { UserSubscriptionSettings } from '@/pages/settings/user-subscription-section';

type NavItem = { id: string; label: string; icon: IconSvgElement };

/** Navigation groups; only the active section is mounted so opening settings avoids 20+ concurrent requests. */
const groups: { label: string; items: NavItem[] }[] = [
  { label: '访问', items: [{ id: 'access', label: '公共地址与 HTTPS', icon: Globe }] },
  {
    label: '订阅与数据',
    items: [
      { id: 'sources', label: '订阅源安全', icon: ShieldCheck },
      { id: 'cdn', label: 'CDN 加速', icon: Zap },
      { id: 'geodata', label: 'GEO 数据库', icon: Database },
      { id: 'fake-sites', label: '伪装站点仓库', icon: Globe },
      { id: 'storage', label: '对象存储', icon: Archive },
    ],
  },
  {
    label: '安全',
    items: [
      { id: 'security', label: '登录与外链', icon: ShieldCheck },
      { id: 'turnstile', label: 'Turnstile 人机验证', icon: ShieldCheck },
    ],
  },
  { label: '通知', items: [{ id: 'notifications', label: '通知渠道', icon: Bell }] },
  {
    label: '监控',
    items: [
      { id: 'probe', label: '监控采集', icon: Activity },
      { id: 'metric-storage', label: '监控历史存储', icon: Database },
      { id: 'network-probes', label: '三网目标', icon: Radar },
    ],
  },
  {
    label: '用户',
    items: [
      { id: 'authorization', label: '用户授权', icon: Shield },
      { id: 'user-subscription', label: '用户订阅', icon: Rss },
    ],
  },
  {
    label: '运维',
    items: [
      { id: 'agent-updates', label: 'Agent 版本检查', icon: RefreshCw },
      { id: 'history', label: '历史清理', icon: Database },
      { id: 'backups', label: '系统备份', icon: Archive },
    ],
  },
];
const sections = groups.flatMap((g) => g.items);

function renderSection(id: string): ReactNode {
  switch (id) {
    case 'access':
      return <AccessSection />;
    case 'sources':
      return (
        <SettingsSection
          id="sources"
          icon={ShieldCheck}
          title="订阅源安全"
          description="拉取订阅链接时默认拦截 localhost、内网与保留地址，并校验 DNS 解析结果，避免被用来探测内网服务。修改后立即生效。"
        >
          <SourceSecurityFields />
        </SettingsSection>
      );
    case 'cdn':
      return <CdnSection />;
    case 'geodata':
      return <GeodataSection />;
    case 'fake-sites':
      return <FakeSitesSection />;
    case 'storage':
      return <StorageSection />;
    case 'security':
      return <SecuritySection />;
    case 'turnstile':
      return <TurnstileSection />;
    case 'notifications':
      return <NotificationSettings />;
    case 'probe':
      return <ProbeSettingsSection />;
    case 'metric-storage':
      return <MetricStorageSection />;
    case 'network-probes':
      return <NetworkProbesSection />;
    case 'authorization':
      return <AuthorizationSettings />;
    case 'user-subscription':
      return <UserSubscriptionSettings />;
    case 'agent-updates':
      return <AgentUpdatesSection />;
    case 'history':
      return <HistorySection />;
    case 'backups':
      return <BackupsSection />;
    default:
      return <AccessSection />;
  }
}

export default function SystemSettingsPage() {
  const { hash } = useLocation();
  const navigate = useNavigate();
  const requested = decodeURIComponent(hash.slice(1));
  const active = sections.some((s) => s.id === requested) ? requested : sections[0].id;
  const select = (id: string) =>
    navigate(id === sections[0].id ? '/system/settings' : `/system/settings#${id}`, { replace: true });

  return (
    <PageContainer
      crumbs={[{ label: '系统管理' }, { label: '系统设置' }]}
      title="系统设置"
      description="公共访问、订阅、数据源、通知、监控、用户授权与运维等全局配置，按分区按需加载并单独保存。"
      layout="contained"
      maxWidth={1120}
    >
      <div className="mb-4 flex [scrollbar-width:none] items-center gap-1.5 overflow-x-auto pb-1 lg:hidden">
        {sections.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            aria-current={active === id ? 'true' : undefined}
            onClick={() => select(id)}
            className={cn(
              'inline-flex h-8 shrink-0 pressable items-center gap-1.5 rounded-control px-2.5 text-12 whitespace-nowrap transition-colors outline-none',
              active === id
                ? 'bg-selected font-medium text-fg shadow-[inset_0_0_0_1px_var(--line)]'
                : 'bg-inset/60 text-fg-3 hover:bg-hover hover:text-fg',
            )}
          >
            <HugeiconsIcon icon={Icon} className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
            {label}
          </button>
        ))}
      </div>

      <div className="grid items-start gap-8 lg:grid-cols-[180px_minmax(0,1fr)]">
        <nav aria-label="设置分区" className="sticky top-4 hidden lg:block">
          <div className="flex flex-col gap-4">
            {groups.map((group) => (
              <div key={group.label} className="flex flex-col gap-0.5">
                <p className="px-2.5 pb-1 text-11 font-medium text-fg-4">{group.label}</p>
                <ul className="flex flex-col gap-0.5">
                  {group.items.map(({ id, label, icon: Icon }) => (
                    <li key={id}>
                      <button
                        type="button"
                        aria-current={active === id ? 'true' : undefined}
                        onClick={() => select(id)}
                        className={cn(
                          'flex h-8 w-full pressable items-center gap-2 rounded-control px-2.5 text-left text-13 transition-colors outline-none',
                          active === id ? 'bg-selected font-medium text-fg' : 'text-fg-3 hover:bg-hover hover:text-fg',
                        )}
                      >
                        <HugeiconsIcon
                          icon={Icon}
                          className="size-3.5 shrink-0"
                          strokeWidth={1.75}
                          aria-hidden="true"
                        />
                        <span className="truncate">{label}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </nav>

        <div className="flex min-w-0 flex-col gap-4">{renderSection(active)}</div>
      </div>
    </PageContainer>
  );
}
