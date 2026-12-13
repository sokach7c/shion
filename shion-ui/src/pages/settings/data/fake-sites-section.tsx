import { BrowserIcon as Browser, RefreshCwIcon as RefreshCw } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import type { FakeSiteRepoStatus } from '@/apis/fake-sites';
import { Notice } from '@/components/feedback/notice';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { SettingsQueryState, SettingsSection, SettingsStatus } from '@/pages/settings/settings-section';
import { useFakeSiteRepo } from '@/services/fake-sites/queries';
import { formatDateTime, relativeTime } from '@/utils/format';

const section = {
  id: 'fake-sites',
  icon: Browser,
  title: '伪装站点仓库',
  description:
    '从内置伪装站点仓库手动同步静态站点，在客户端详情中选择部署；网络受限时可在上方「CDN 加速」中开启代理获取。',
} as const;

function RepoStatus({ settings, syncing }: { settings: FakeSiteRepoStatus; syncing: boolean }) {
  if (syncing) return <SettingsStatus tone="busy">同步中…</SettingsStatus>;
  if (settings.last_error) return <SettingsStatus tone="error">同步失败</SettingsStatus>;
  if (settings.synced_at) return <SettingsStatus tone="ok">{settings.site_count} 个站点</SettingsStatus>;
  return <SettingsStatus tone="idle">待同步</SettingsStatus>;
}

export function FakeSitesSection() {
  const { repo, sync, syncing } = useFakeSiteRepo();
  if (!repo.data)
    return (
      <SettingsSection {...section}>
        <SettingsQueryState
          pending={repo.isPending}
          error={repo.error}
          retrying={repo.isFetching}
          onRetry={() => void repo.refetch()}
          rows={1}
        />
      </SettingsSection>
    );

  const settings = repo.data;

  return (
    <SettingsSection {...section} status={<RepoStatus settings={settings} syncing={syncing} />}>
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-control bg-inset/60 px-3.5 py-2.5 shadow-[inset_0_0_0_1px_var(--line-subtle)]">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-12 text-fg-3" aria-live="polite">
          <span className="font-medium text-fg tnum">{settings.site_count} 个站点</span>
          {settings.revision && (
            <>
              <span aria-hidden="true">·</span>
              <span className="font-mono text-11 text-fg-2">{settings.revision.slice(0, 12)}</span>
            </>
          )}
          <span aria-hidden="true">·</span>
          <span title={settings.synced_at ? formatDateTime(settings.synced_at) : undefined}>
            {settings.synced_at ? `上次同步 ${relativeTime(settings.synced_at)}` : '尚未同步'}
          </span>
        </div>
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={syncing}
          aria-busy={syncing || undefined}
          onClick={() => sync.mutate()}
        >
          <HugeiconsIcon
            icon={RefreshCw}
            className={cn(syncing && 'animate-spin')}
            strokeWidth={1.75}
            aria-hidden="true"
          />
          {syncing ? '同步中…' : '立即同步'}
        </Button>
      </div>

      {settings.last_error && (
        <Notice tone="error" title="最近一次同步失败">
          {settings.last_error}
        </Notice>
      )}
    </SettingsSection>
  );
}
