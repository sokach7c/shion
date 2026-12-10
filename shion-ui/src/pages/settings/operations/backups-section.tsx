import {
  ArchiveIcon as Archive,
  CopyIcon as Copy,
  Download01Icon as Download,
  LoaderCircleIcon as Loader,
  TrashIcon as Trash,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { FormEvent } from 'react';
import {
  type Backup,
  createBackupApi,
  deleteBackupApi,
  downloadBackupApi,
  listBackupsApi,
} from '@/apis/system-settings';
import { EmptyState, Notice } from '@/components/feedback/notice';
import { Disclosure } from '@/components/form/compose';
import { Button, IconButton } from '@/components/ui/button';
import { toast } from '@/components/ui/toast';
import {
  SettingsGroup,
  SettingsQueryState,
  SettingsRow,
  SettingsSection,
  SettingsStatus,
} from '@/pages/settings/settings-section';
import { queryKeys } from '@/services/query-keys';
import { confirmDialog } from '@/stores/confirmation';
import { copyText } from '@/utils/clipboard';
import { downloadBlob } from '@/utils/download';
import { formatBytes, formatDateTime, relativeTime } from '@/utils/format';

const queryKey = queryKeys.settings.backups;
const restoreCommand =
  'uv run python -m app.services.system.backups /path/to/backup.tar.gz /path/to/new-data --worker-id <新节点号>';

function BackupRow({ row }: { row: Backup }) {
  const cache = useQueryClient();
  const downloadMutation = useMutation({
    mutationFn: () => downloadBackupApi(row.id),
    onSuccess: (response) => {
      downloadBlob(response.data, `${row.id}.tar.gz`);
    },
  });
  const deleteMutation = useMutation({
    mutationFn: () => deleteBackupApi(row.id),
    onSuccess: async () => {
      toast.success('备份已删除');
      await cache.invalidateQueries({ queryKey });
    },
  });
  const busy = downloadMutation.isPending ? 'download' : deleteMutation.isPending ? 'delete' : null;

  const download = () => downloadMutation.mutate();

  async function remove() {
    const ok = await confirmDialog({
      title: '删除这份备份？',
      description: `将删除服务器上 ${formatDateTime(row.created_at)} 创建的备份文件，无法撤销。请确认已有其他有效副本。`,
      confirmText: '删除',
      variant: 'destructive',
    });
    if (ok) deleteMutation.mutate();
  }

  return (
    <SettingsRow
      icon={Archive}
      title={<span className="tnum">{formatDateTime(row.created_at)}</span>}
      description={
        <span className="flex min-w-0 flex-wrap items-center gap-x-1.5">
          <span>{relativeTime(row.created_at)}</span>
          <span aria-hidden="true">·</span>
          <span className="tnum">{formatBytes(row.size)}</span>
          <span aria-hidden="true">·</span>
          <span className="truncate font-mono text-11">{row.id}.tar.gz</span>
        </span>
      }
      trailing={
        <>
          <IconButton label="下载备份" title="下载" disabled={busy !== null} onClick={download}>
            <HugeiconsIcon
              icon={busy === 'download' ? Loader : Download}
              className={busy === 'download' ? 'animate-spin' : undefined}
              strokeWidth={1.75}
              aria-hidden="true"
            />
          </IconButton>
          <IconButton
            label="删除备份"
            title="删除"
            disabled={busy !== null}
            onClick={() => void remove()}
            className="hover:text-rose"
          >
            <HugeiconsIcon
              icon={busy === 'delete' ? Loader : Trash}
              className={busy === 'delete' ? 'animate-spin' : undefined}
              strokeWidth={1.75}
              aria-hidden="true"
            />
          </IconButton>
        </>
      }
    />
  );
}

function BackupList({ rows }: { rows: Backup[] }) {
  if (!rows.length)
    return (
      <EmptyState
        size="sm"
        icon={Archive}
        title="尚无备份"
        description="点击下方「创建备份」后，生成的 .tar.gz 备份包会保存在主控数据目录，可直接下载。"
      />
    );
  return (
    <SettingsGroup>
      {rows.map((row) => (
        <BackupRow key={row.id} row={row} />
      ))}
    </SettingsGroup>
  );
}

function RestoreGuide() {
  return (
    <Disclosure title="如何恢复备份" summary="初始化页上传或离线解压">
      <ol className="flex list-decimal flex-col gap-2 pl-5 text-12 text-pretty text-fg-3 marker:text-fg-4">
        <li>
          全新部署首次启动时，打开控制台会自动进入初始化页面，切换到「从备份恢复」直接上传下载的{' '}
          <code className="font-mono text-fg-2">.tar.gz</code> 压缩包即可恢复（要求数据库类型一致）。
        </li>
        <li>
          如需离线解压到新目录迁移，可在停止主控服务后于 <code className="font-mono text-fg-2">shion-api</code>{' '}
          目录运行：
          <div className="mt-1.5 flex min-w-0 items-start gap-1 rounded-control bg-inset py-1.5 pr-1 pl-3 shadow-[inset_0_0_0_1px_var(--line-subtle)]">
            <code className="min-w-0 flex-1 py-0.5 font-mono text-12 break-all text-fg">{restoreCommand}</code>
            <IconButton
              size="xs"
              label="复制恢复命令"
              title="复制"
              onClick={() => void copyText(restoreCommand, '恢复命令')}
            >
              <HugeiconsIcon icon={Copy} strokeWidth={1.75} aria-hidden="true" />
            </IconButton>
          </div>
        </li>
        <li>
          离线恢复 PostgreSQL 时，需另行使用 <code className="font-mono text-fg-2">pg_restore</code> 将{' '}
          <code className="font-mono text-fg-2">postgresql.dump</code> 导入空库并核对{' '}
          <code className="font-mono text-fg-2">config.yml</code> 后再启动。
        </li>
      </ol>
    </Disclosure>
  );
}

export function BackupsSection() {
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => listBackupsApi(signal),
  });
  const create = useMutation({
    mutationFn: () => createBackupApi(),
    onSuccess: async () => {
      toast.success('备份已创建', { description: '可直接点击右侧按钮下载 .tar.gz 压缩包。' });
      await query.refetch();
    },
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    if (create.isPending) return;
    create.mutate();
  }

  const count = query.data?.length;

  return (
    <SettingsSection
      id="backups"
      icon={Archive}
      title="本地备份"
      description="将业务数据（不含监控指标历史）、运行配置（含认证密钥）、伪装站点、ACME 账户与雪花 ID 状态打包为 .tar.gz 压缩包，可直接下载并在初始化页面上传恢复。"
      status={
        count === undefined ? undefined : (
          <SettingsStatus tone={count ? 'ok' : 'idle'}>{count ? `${count} 份备份` : '暂无备份'}</SettingsStatus>
        )
      }
      onSubmit={submit}
      footer={
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 bg-inset/60 px-5 py-3 shadow-[inset_0_1px_0_var(--line-subtle)]">
          <p className="min-w-0 flex-1 text-12 break-words text-fg-3" aria-live="polite">
            {create.isPending ? (
              '正在导出并打包为 .tar.gz，可能需要几分钟，请勿关闭页面。'
            ) : create.error ? (
              <span className="text-rose">{create.error.message}</span>
            ) : (
              '备份大小上限 512 MiB，保存在主控数据目录的 backups/ 文件夹中。'
            )}
          </p>
          <Button type="submit" variant="primary" disabled={create.isPending} aria-busy={create.isPending}>
            {create.isPending && (
              <HugeiconsIcon icon={Loader} className="animate-spin" strokeWidth={1.75} aria-hidden="true" />
            )}
            {create.isPending ? '创建中…' : '创建备份'}
          </Button>
        </div>
      }
    >
      <Notice tone="warn" title="请妥善保管备份文件">
        导出的 .tar.gz
        压缩包包含数据库快照、认证密钥（auth.secret_key）与证书私钥等敏感数据，请存放在私密位置，勿公开分享。
      </Notice>

      <div className="flex flex-col gap-2">
        <h3 className="text-12 font-medium text-fg-2">已有备份</h3>
        {query.data ? (
          <BackupList rows={query.data} />
        ) : (
          <SettingsQueryState
            pending={query.isPending}
            error={query.error}
            retrying={query.isFetching}
            onRetry={() => void query.refetch()}
            rows={2}
          />
        )}
      </div>

      <div className="border-t border-line-subtle pt-3">
        <RestoreGuide />
      </div>
    </SettingsSection>
  );
}
