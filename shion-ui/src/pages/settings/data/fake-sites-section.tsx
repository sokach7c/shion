import {
  BrowserIcon as Browser,
  GitBranchIcon as GitBranch,
  GlobeIcon as Globe,
  RefreshCwIcon as RefreshCw,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useId, useState } from 'react';
import { type FakeSiteRepoStatus, updateFakeSiteRepoApi } from '@/apis/fake-sites';
import { Notice } from '@/components/feedback/notice';
import { Disclosure } from '@/components/form/compose';
import { Button } from '@/components/ui/button';
import { IconInput } from '@/components/ui/input';
import { toast } from '@/components/ui/toast';
import { cn } from '@/lib/utils';
import {
  SettingsField,
  SettingsFooter,
  SettingsQueryState,
  SettingsSection,
  SettingsStatus,
} from '@/pages/settings/settings-section';
import { useFakeSiteRepo } from '@/services/fake-sites/queries';
import { queryKeys } from '@/services/query-keys';
import { errorMessage } from '@/utils/errors';
import { formatDateTime, relativeTime } from '@/utils/format';

const DEFAULT_FAKE_SITE_REPO_URL = 'https://github.com/sokach7c/shion-fake-sites';

const section = {
  id: 'fake-sites',
  icon: Browser,
  title: '伪装站点仓库',
  description: '从公开仓库手动同步静态站点，在客户端详情中选择部署。',
} as const;

const METADATA_EXAMPLE = `{
  "version": 1,
  "sites": [{
    "id": "blog",
    "name": "极简博客",
    "dir": "blog",
    "cover": "cover.webp",
    "category": "博客",
    "description": "个人技术博客静态站点"
  }]
}`;

function RepoStatus({ settings, syncing }: { settings: FakeSiteRepoStatus; syncing: boolean }) {
  if (syncing) return <SettingsStatus tone="busy">同步中…</SettingsStatus>;
  if (!settings.configured) return <SettingsStatus tone="idle">未配置</SettingsStatus>;
  if (settings.last_error) return <SettingsStatus tone="error">同步失败</SettingsStatus>;
  if (settings.synced_at) return <SettingsStatus tone="ok">{settings.site_count} 个站点</SettingsStatus>;
  return <SettingsStatus tone="idle">待同步</SettingsStatus>;
}

function RepoForm({
  settings,
  syncing,
  onSync,
  onReset,
}: {
  settings: FakeSiteRepoStatus;
  syncing: boolean;
  onSync: () => void;
  onReset: () => void;
}) {
  const id = useId();
  const cache = useQueryClient();
  const [url, setUrl] = useState(settings.repo_url);
  const [ref, setRef] = useState(settings.ref);
  const [touched, setTouched] = useState(false);

  const next = { repo_url: url.trim(), ref: ref.trim() };
  const dirty = next.repo_url !== settings.repo_url || next.ref !== settings.ref;
  const refMissing = !next.ref;

  const save = useMutation({
    meta: { inlineError: true },
    mutationFn: updateFakeSiteRepoApi,
    onSuccess: (saved) => {
      cache.setQueryData(queryKeys.fakeSiteRepo, saved);
      void cache.invalidateQueries({ queryKey: queryKeys.fakeSites });
      setTouched(false);
      toast.success('伪装站点仓库设置已保存');
    },
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    setTouched(true);
    if (refMissing || syncing || save.isPending || !dirty) return;
    save.mutate(next);
  }

  return (
    <SettingsSection
      {...section}
      status={<RepoStatus settings={settings} syncing={syncing} />}
      onSubmit={submit}
      footer={
        <SettingsFooter
          dirty={dirty && !syncing}
          pending={save.isPending}
          invalid={refMissing}
          error={
            (touched && refMissing ? '分支 / 标签不能为空。' : undefined) ??
            (save.error ? errorMessage(save.error, '保存失败') : undefined)
          }
          message={settings.configured ? '修改仓库地址后需先保存再同步。' : '留空仓库地址表示停用伪装站点同步。'}
          onReset={onReset}
        />
      }
    >
      <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_180px]">
        <SettingsField
          label="公开仓库地址"
          htmlFor={`${id}-url`}
          hint={
            next.repo_url === DEFAULT_FAKE_SITE_REPO_URL ? (
              'HTTPS Git 仓库或 .zip 归档直链；留空停用。'
            ) : (
              <span className="inline-flex flex-wrap items-center gap-x-2">
                <span>HTTPS Git 仓库或 .zip 归档直链；留空停用。</span>
                <button
                  type="button"
                  disabled={syncing}
                  onClick={() => {
                    setUrl(DEFAULT_FAKE_SITE_REPO_URL);
                    setRef('main');
                  }}
                  className="text-accent-text hover:underline disabled:opacity-50"
                >
                  恢复默认仓库
                </button>
              </span>
            )
          }
        >
          <IconInput
            id={`${id}-url`}
            icon={Globe}
            type="url"
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            placeholder={DEFAULT_FAKE_SITE_REPO_URL}
            spellCheck={false}
            disabled={syncing}
            className="font-mono text-12"
          />
        </SettingsField>

        <SettingsField label="分支 / 标签" htmlFor={`${id}-ref`} hint="默认 main，归档直链忽略。">
          <IconInput
            id={`${id}-ref`}
            icon={GitBranch}
            value={ref}
            onChange={(event) => setRef(event.target.value)}
            placeholder="main"
            maxLength={120}
            spellCheck={false}
            disabled={syncing}
            aria-invalid={(touched && refMissing) || undefined}
            className="font-mono text-12"
          />
        </SettingsField>
      </div>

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
          disabled={!settings.configured || dirty || syncing || save.isPending}
          aria-busy={syncing || undefined}
          onClick={onSync}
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

      <Disclosure title="仓库结构与 metadata.json 示例" summary="查看示例">
        <p className="text-12 leading-relaxed text-fg-3">
          仓库根目录放置 <code className="font-mono text-fg-2">metadata.json</code>，每个站点目录包含{' '}
          <code className="font-mono text-fg-2">index.html</code>；封面可选，路径相对于站点目录。
        </p>
        <pre className="overflow-x-auto rounded-control bg-inset p-3 font-mono text-12 text-fg-2 shadow-[inset_0_0_0_1px_var(--line-subtle)]">
          {METADATA_EXAMPLE}
        </pre>
      </Disclosure>
    </SettingsSection>
  );
}

export function FakeSitesSection() {
  const { repo, sync, syncing } = useFakeSiteRepo();
  const [seq, setSeq] = useState(0);
  if (!repo.data)
    return (
      <SettingsSection {...section}>
        <SettingsQueryState
          pending={repo.isPending}
          error={repo.error}
          retrying={repo.isFetching}
          onRetry={() => void repo.refetch()}
          rows={3}
        />
      </SettingsSection>
    );
  return (
    <RepoForm
      key={`${seq}:${repo.data.repo_url}:${repo.data.ref}`}
      settings={repo.data}
      syncing={syncing}
      onSync={() => sync.mutate()}
      onReset={() => setSeq((value) => value + 1)}
    />
  );
}
