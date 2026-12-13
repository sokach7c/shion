import {
  ArchiveIcon as Archive,
  CopyIcon as Copy,
  Download01Icon as Download,
  EyeIcon as Eye,
  EyeOffIcon as EyeOff,
  LoaderCircleIcon as Loader,
  LockIcon as Lock,
  SparklesIcon as Sparkles,
  TrashIcon as Trash,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useId, useState } from 'react';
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
import { IconInput } from '@/components/ui/input';
import { toast } from '@/components/ui/toast';
import { cn } from '@/lib/utils';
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
import { GENERATED_PASSWORD_LENGTH, generateBackupPassphrase, validBackupPassphrase } from '@/utils/password';

const queryKey = queryKeys.settings.backups;
const restoreCommand =
  'uv run python -m app.services.system.backups /path/to/backup.shionbak /path/to/new-data --worker-id <新节点号>';

function BackupRow({ row }: { row: Backup }) {
  const cache = useQueryClient();
  const downloadMutation = useMutation({
    mutationFn: () => downloadBackupApi(row.id),
    onSuccess: (response) => {
      downloadBlob(response.data, `${row.id}.shionbak`);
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
          <span className="truncate font-mono text-11">{row.id}.shionbak</span>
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
        description="点击下方「创建备份」后，生成的 .shionbak 备份包会保存在主控数据目录，可直接下载。"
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
          全新 SQLite 部署首次启动时，打开控制台会自动进入初始化页面，切换到「从备份恢复」直接上传下载的{' '}
          <code className="font-mono text-fg-2">.shionbak</code> 加密归档，并输入引导 Token 和备份口令。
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
  const passwordId = useId();
  const [passphrase, setPassphrase] = useState('');
  const [reveal, setReveal] = useState(false);
  const [generated, setGenerated] = useState(false);
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => listBackupsApi(signal),
  });
  const create = useMutation({
    mutationFn: () => createBackupApi({ passphrase }),
    onSuccess: async () => {
      setPassphrase('');
      setReveal(false);
      setGenerated(false);
      toast.success('备份已创建', { description: '可直接点击右侧按钮下载 .shionbak 加密归档。' });
      await query.refetch();
    },
  });

  function fillGeneratedPassphrase() {
    setPassphrase(generateBackupPassphrase());
    setReveal(true);
    setGenerated(true);
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (create.isPending || !validBackupPassphrase(passphrase)) return;
    create.mutate();
  }

  const count = query.data?.length;

  return (
    <SettingsSection
      id="backups"
      icon={Archive}
      title="系统备份"
      description="将系统设置、业务数据（不含监控指标历史）、运行配置（含认证密钥）、伪装站点、ACME 账户与雪花 ID 状态打包为 .shionbak 加密归档，SQLite 可在线恢复，PostgreSQL 须离线恢复。"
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
              '正在导出并打包为 .shionbak，可能需要几分钟，请勿关闭页面。'
            ) : create.error ? (
              <span className="text-rose">{create.error.message}</span>
            ) : (
              '备份大小上限 512 MiB，保存在主控数据目录的 backups/ 文件夹中。'
            )}
          </p>
          <Button
            type="submit"
            variant="primary"
            disabled={create.isPending || !validBackupPassphrase(passphrase)}
            aria-busy={create.isPending}
          >
            {create.isPending && (
              <HugeiconsIcon icon={Loader} className="animate-spin" strokeWidth={1.75} aria-hidden="true" />
            )}
            {create.isPending ? '创建中…' : '创建备份'}
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label htmlFor={passwordId} className="text-12 font-medium text-fg-2">
            独立备份口令（12–256 个字符，至少 6 种不同字符）
          </label>
          <div className="flex items-center gap-2.5">
            {passphrase && !generated && (
              <button
                type="button"
                disabled={create.isPending}
                onClick={() => void copyText(passphrase, '备份口令')}
                className="inline-flex items-center gap-1 text-12 text-fg-3 transition-colors hover:text-fg disabled:opacity-50"
              >
                <HugeiconsIcon icon={Copy} className="size-3" strokeWidth={1.75} aria-hidden="true" />
                复制
              </button>
            )}
            <button
              type="button"
              disabled={create.isPending}
              onClick={fillGeneratedPassphrase}
              className="inline-flex items-center gap-1 text-12 font-medium text-accent-text hover:underline disabled:opacity-50"
            >
              <HugeiconsIcon icon={Sparkles} className="size-3" strokeWidth={1.75} aria-hidden="true" />
              {generated ? '重新生成' : '生成强口令'}
            </button>
          </div>
        </div>
        <IconInput
          id={passwordId}
          icon={Lock}
          type={reveal ? 'text' : 'password'}
          autoComplete="new-password"
          spellCheck={false}
          maxLength={256}
          value={passphrase}
          onChange={(event) => {
            setPassphrase(event.target.value);
            setGenerated(false);
          }}
          disabled={create.isPending}
          placeholder="请单独保存口令，遗失后无法恢复"
          className={cn(reveal && 'font-mono text-12')}
          trailing={
            <IconButton
              size="xs"
              label={reveal ? '隐藏口令' : '显示口令'}
              title={reveal ? '隐藏口令' : '显示口令'}
              aria-pressed={reveal}
              disabled={create.isPending}
              onClick={() => setReveal((value) => !value)}
            >
              <HugeiconsIcon aria-hidden="true" icon={reveal ? EyeOff : Eye} strokeWidth={1.5} />
            </IconButton>
          }
        />
        {generated && passphrase && (
          <div className="flex items-center gap-2 rounded-control bg-accent-soft py-1 pr-1 pl-2.5 text-12 text-accent-text">
            <span className="min-w-0 flex-1">
              已生成 {GENERATED_PASSWORD_LENGTH} 位随机强口令，创建备份前请复制并单独保存，遗失后无法恢复。
            </span>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={create.isPending}
              className="shrink-0 text-accent-text"
              onClick={() => void copyText(passphrase, '备份口令')}
            >
              <HugeiconsIcon aria-hidden="true" icon={Copy} strokeWidth={1.75} />
              复制口令
            </Button>
          </div>
        )}
      </div>
      <Notice tone="warn" title="请妥善保管备份文件">
        导出的 .shionbak
        加密归档包含数据库快照、认证密钥（auth.secret_key）与证书私钥等敏感数据，请存放在私密位置，勿公开分享。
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
