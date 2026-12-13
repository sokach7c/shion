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
import type { RefObject } from 'react';
import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router';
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

/** Navigation groups, in the same order as the sections are rendered. */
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

/** Highlights the section nearest the top of the scroll port. */
function useActiveSection(scrollRef: RefObject<HTMLDivElement | null>) {
  const [active, setActive] = useState(sections[0].id);
  useEffect(() => {
    const root = scrollRef.current;
    if (!root) return;
    const update = () => {
      const top = root.getBoundingClientRect().top + 96;
      let current = sections[0].id;
      for (const el of root.querySelectorAll<HTMLElement>('[data-settings-section]')) {
        if (el.getBoundingClientRect().top <= top) current = el.id;
      }
      // At the very bottom the last section wins even if it is short.
      if (root.scrollTop + root.clientHeight >= root.scrollHeight - 2) current = sections.at(-1)?.id ?? current;
      setActive(current);
    };
    update();
    root.addEventListener('scroll', update, { passive: true });
    return () => root.removeEventListener('scroll', update);
  }, [scrollRef]);
  return [active, setActive] as const;
}

export default function SystemSettingsPage() {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [active, setActive] = useActiveSection(scrollRef);
  const { hash } = useLocation();

  // Deep links such as /system/settings#notifications jump to that section.
  useEffect(() => {
    const id = decodeURIComponent(hash.slice(1));
    if (!id || !sections.some((s) => s.id === id)) return;
    setActive(id);
    document.getElementById(id)?.scrollIntoView({ block: 'start' });
  }, [hash, setActive]);

  return (
    <PageContainer
      crumbs={[{ label: '系统管理' }, { label: '系统设置' }]}
      title="系统设置"
      description="公共访问、订阅、数据源、通知、监控、用户授权与运维等全局配置，各分区单独保存。"
      layout="contained"
      maxWidth={1120}
      scrollRef={scrollRef}
    >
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
                        onClick={() => {
                          setActive(id);
                          document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                        }}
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

        <div className="flex min-w-0 flex-col gap-4">
          <AccessSection />
          <SettingsSection
            id="sources"
            icon={ShieldCheck}
            title="订阅源安全"
            description="拉取订阅链接时默认拦截 localhost、内网与保留地址，并校验 DNS 解析结果，避免被用来探测内网服务。修改后立即生效。"
          >
            <SourceSecurityFields />
          </SettingsSection>
          <CdnSection />
          <GeodataSection />
          <FakeSitesSection />
          <StorageSection />
          <SecuritySection />
          <TurnstileSection />
          <NotificationSettings />
          <ProbeSettingsSection />
          <MetricStorageSection />
          <NetworkProbesSection />
          <AuthorizationSettings />
          <UserSubscriptionSettings />
          <AgentUpdatesSection />
          <HistorySection />
          <BackupsSection />
        </div>
      </div>
    </PageContainer>
  );
}
