import {
  ArchiveIcon as Archive,
  ArrowRight01Icon as ArrowRight,
  Cancel01Icon as Cancel,
  CheckmarkCircle02Icon as CheckCircle,
  CloudUploadIcon as CloudUpload,
  LinkSquare02Icon as ExternalLink,
  GlobeIcon as Globe,
  Loading03Icon as Loader2,
  TriangleAlertIcon as TriangleAlert,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useMutation } from '@tanstack/react-query';
import type { DragEvent, FormEvent } from 'react';
import { useId, useRef, useState } from 'react';
import type { RestoreResult } from '@/apis/setup';
import { restoreBackupApi } from '@/apis/setup';
import { Notice } from '@/components/feedback/notice';
import { Button, buttonClass, IconButton } from '@/components/ui/button';
import { IconInput } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { useAuthStore } from '@/stores/auth';
import { consoleBase } from '@/utils/base-path';
import { errorMessage } from '@/utils/errors';
import { formatBytes, formatDateTime } from '@/utils/format';

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

function browserOrigin(): string {
  if (typeof window === 'undefined') return '';
  return /^https?:\/\//i.test(window.location.origin) ? window.location.origin : '';
}

function validateOptionalOrigin(raw: string): string | null {
  const value = raw.trim();
  if (!value) return null;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return '公共地址必须以 http:// 或 https:// 开头。';
    }
    if (parsed.username || parsed.password) return '公共地址不能包含认证信息。';
    if ((parsed.pathname && parsed.pathname !== '/') || parsed.search || parsed.hash || value.includes('\\')) {
      return '公共地址不能包含路径、查询参数或片段。';
    }
    return null;
  } catch {
    return '公共地址格式无效，留空可沿用备份中的设置。';
  }
}

function hostDiffersFromCurrent(targetOrigin: string): boolean {
  if (!targetOrigin || typeof window === 'undefined') return false;
  if (LOOPBACK_HOSTS.has(window.location.hostname.toLowerCase())) return false;
  try {
    return new URL(targetOrigin).host.toLowerCase() !== window.location.host.toLowerCase();
  } catch {
    return false;
  }
}

export function RestoreForm({
  databaseType,
  maxBackupBytes,
  onBusyChange,
}: {
  databaseType: 'sqlite' | 'postgresql';
  maxBackupBytes: number;
  onBusyChange: (busy: boolean) => void;
}) {
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const refreshSession = useAuthStore((state) => state.refreshSession);
  const currentOrigin = browserOrigin();

  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [publicUrl, setPublicUrl] = useState('');
  const [touched, setTouched] = useState(false);
  const [progress, setProgress] = useState(0);
  const [restored, setRestored] = useState<RestoreResult | null>(null);

  const mutation = useMutation({
    meta: { inlineError: true },
    mutationFn: (selected: File) =>
      restoreBackupApi(selected, {
        publicUrl: publicUrl.trim().replace(/\/+$/, '') || undefined,
        onProgress: setProgress,
      }),
    onMutate: () => {
      setProgress(0);
      onBusyChange(true);
    },
    onSuccess: (result) => {
      setRestored(result);
    },
    onError: () => onBusyChange(false),
  });

  function pickFile(candidate: File | null | undefined) {
    if (!candidate) return;
    if (!/\.tar\.gz$|\.tgz$/i.test(candidate.name)) {
      setFile(null);
      setFileError('请选择 .tar.gz 格式的 Shion 备份压缩包。');
      return;
    }
    if (candidate.size === 0) {
      setFile(null);
      setFileError('所选文件为空，请重新选择有效的备份包。');
      return;
    }
    if (candidate.size > maxBackupBytes) {
      setFile(null);
      setFileError(`备份文件超过上限（最大 ${formatBytes(maxBackupBytes)}）。`);
      return;
    }
    setFile(candidate);
    setFileError(null);
    mutation.reset();
  }

  function onDrop(event: DragEvent<HTMLButtonElement>) {
    event.preventDefault();
    setDragging(false);
    if (mutation.isPending) return;
    pickFile(event.dataTransfer.files?.[0]);
  }

  const urlError = validateOptionalOrigin(publicUrl);

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setTouched(true);
    if (!file) {
      setFileError('请先选择要恢复的 .tar.gz 备份文件。');
      return;
    }
    if (fileError || urlError || mutation.isPending) return;
    mutation.mutate(file);
  }

  if (restored) {
    const switchHost = hostDiffersFromCurrent(restored.public_url);
    return (
      <div className="flex flex-col gap-4 rounded-card bg-inset/70 p-4 shadow-[inset_0_0_0_1px_var(--line-subtle)]">
        <div className="flex items-start gap-2.5">
          <HugeiconsIcon
            icon={CheckCircle}
            className="mt-0.5 size-5 shrink-0 text-teal"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <div className="min-w-0">
            <h2 className="text-15 font-medium text-fg">备份恢复完成</h2>
            <p className="mt-1 text-12 leading-relaxed text-fg-3">
              数据库、认证密钥与运行数据已恢复，请使用原备份中的管理员账号登录。
            </p>
          </div>
        </div>

        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 rounded-control bg-surface px-3 py-2.5 text-12 shadow-[inset_0_0_0_1px_var(--line-subtle)]">
          <dt className="text-fg-3">数据库</dt>
          <dd className="font-mono text-fg">{restored.engine === 'postgresql' ? 'PostgreSQL' : 'SQLite'}</dd>
          {restored.backup_created_at && (
            <>
              <dt className="text-fg-3">备份时间</dt>
              <dd className="text-fg tnum">{formatDateTime(restored.backup_created_at)}</dd>
            </>
          )}
          <dt className="text-fg-3">公共地址</dt>
          <dd className="font-mono break-all text-fg">{restored.public_url || '未设置'}</dd>
        </dl>

        {restored.https_disabled && (
          <Notice tone="warn" title="内置 HTTPS 已暂时关闭">
            原备份启用了内置 HTTPS。为确保恢复后可立即访问，当前暂以 HTTP 模式运行；登录后请在「系统设置 → 公共地址与
            HTTPS」核对证书并重新开启。
          </Notice>
        )}

        <div className="flex flex-col gap-2">
          {switchHost ? (
            <>
              <a
                href={`${restored.public_url}${consoleBase}/login`}
                className={cn(buttonClass({ variant: 'primary', size: 'lg' }), 'w-full gap-1.5')}
              >
                前往公共地址登录
                <HugeiconsIcon icon={ExternalLink} strokeWidth={1.75} aria-hidden="true" />
              </a>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="w-full"
                onClick={() => void refreshSession(true)}
              >
                在当前地址前往登录
              </Button>
            </>
          ) : (
            <Button
              type="button"
              variant="primary"
              size="lg"
              className="w-full"
              onClick={() => void refreshSession(true)}
            >
              前往登录
              <HugeiconsIcon icon={ArrowRight} strokeWidth={1.75} aria-hidden="true" />
            </Button>
          )}
        </div>
      </div>
    );
  }

  const engineLabel = databaseType === 'postgresql' ? 'PostgreSQL' : 'SQLite';
  const disabled = mutation.isPending;
  const displayError =
    fileError ||
    (touched && urlError) ||
    (mutation.error ? errorMessage(mutation.error, '备份恢复失败，请确认备份包完整且与当前数据库类型一致。') : null);

  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-5">
      <Notice tone="info" title={`当前实例使用 ${engineLabel}`}>
        请上传由相同数据库引擎导出的 <code className="font-mono">.tar.gz</code> 备份包（上限{' '}
        {formatBytes(maxBackupBytes)}）。恢复后将自动保留原备份的认证密钥与全部数据。
      </Notice>

      <div className="space-y-2.5">
        <p className="flex items-center gap-2 text-13 font-medium text-fg">
          <span className="font-mono text-11 text-fg-3">01</span>
          备份压缩包
        </p>
        <input
          ref={inputRef}
          id={`${id}-file`}
          type="file"
          accept=".tar.gz,.tgz,application/gzip,application/x-gzip"
          className="sr-only"
          disabled={disabled}
          onChange={(e) => {
            pickFile(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
        {file ? (
          <div className="flex items-center gap-3 rounded-control bg-inset px-3.5 py-3 shadow-[inset_0_0_0_1px_var(--line)]">
            <HugeiconsIcon icon={Archive} className="size-5 shrink-0 text-accent-text" strokeWidth={1.75} aria-hidden />
            <div className="min-w-0 flex-1">
              <p className="truncate font-mono text-12 font-medium text-fg" title={file.name}>
                {file.name}
              </p>
              <p className="text-11 text-fg-3 tnum">{formatBytes(file.size)}</p>
            </div>
            <IconButton
              size="xs"
              label="移除所选备份"
              title="重新选择"
              disabled={disabled}
              onClick={() => {
                setFile(null);
                setFileError(null);
                mutation.reset();
              }}
            >
              <HugeiconsIcon icon={Cancel} strokeWidth={1.75} aria-hidden="true" />
            </IconButton>
          </div>
        ) : (
          <button
            type="button"
            disabled={disabled}
            onClick={() => inputRef.current?.click()}
            onDragOver={(e) => {
              e.preventDefault();
              if (!disabled) setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={onDrop}
            className={cn(
              'flex w-full cursor-pointer flex-col items-center justify-center gap-2 rounded-card border border-dashed px-4 py-7 text-center transition-colors outline-none',
              'focus-visible:ring-2 focus-visible:ring-[var(--focus)] disabled:cursor-not-allowed disabled:opacity-50',
              dragging
                ? 'border-[var(--accent)] bg-accent-soft/40 text-fg'
                : 'border-line bg-inset/50 text-fg-2 hover:border-fg-4 hover:bg-inset',
            )}
          >
            <HugeiconsIcon icon={CloudUpload} className="size-6 text-fg-3" strokeWidth={1.5} aria-hidden="true" />
            <div className="flex flex-col gap-0.5">
              <span className="text-13 font-medium text-fg">点击选择或拖拽 .tar.gz 备份文件</span>
              <span className="text-11 text-fg-3">支持直接上传在系统设置中下载的备份压缩包</span>
            </div>
          </button>
        )}
      </div>

      <div className="space-y-2.5 border-t border-line-subtle pt-5">
        <div className="flex items-center justify-between gap-2">
          <label htmlFor={`${id}-public-url`} className="flex items-center gap-2 text-13 font-medium text-fg">
            <span className="font-mono text-11 text-fg-3">02</span>
            恢复后公共地址（选填）
          </label>
          {currentOrigin && publicUrl.trim().replace(/\/+$/, '') !== currentOrigin && (
            <button
              type="button"
              disabled={disabled}
              onClick={() => setPublicUrl(currentOrigin)}
              className="text-12 font-medium text-accent-text hover:underline disabled:opacity-50"
            >
              填入当前地址
            </button>
          )}
        </div>
        <IconInput
          id={`${id}-public-url`}
          icon={Globe}
          fieldSize="lg"
          value={publicUrl}
          onChange={(e) => setPublicUrl(e.target.value)}
          placeholder={currentOrigin ? `留空沿用备份设置（当前：${currentOrigin}）` : '留空沿用备份中的公共地址'}
          autoCapitalize="none"
          spellCheck={false}
          maxLength={2048}
          disabled={disabled}
          aria-invalid={(touched && Boolean(urlError)) || undefined}
        />
        <p className="text-12 leading-relaxed text-fg-3">
          迁移到新服务器或新域名时可在此覆盖公共地址；留空则沿用原备份设置。
        </p>
      </div>

      {disabled && (
        <div className="flex flex-col gap-1.5 rounded-control bg-inset px-3.5 py-3 text-12 text-fg-2">
          <div className="flex items-center justify-between gap-2">
            <span>{progress < 100 ? '正在上传备份文件…' : '上传完成，正在校验并恢复数据库与运行状态…'}</span>
            <span className="font-mono text-11 text-fg-3 tnum">{progress}%</span>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface">
            <div
              className="h-full rounded-full bg-[var(--accent)] transition-[width] duration-150"
              style={{ width: `${Math.max(progress, 4)}%` }}
            />
          </div>
        </div>
      )}

      {displayError && (
        <p role="alert" className="flex items-start gap-2 rounded-control bg-rose-soft px-3.5 py-2.5 text-12 text-rose">
          <HugeiconsIcon
            icon={TriangleAlert}
            className="mt-px size-3.5 shrink-0"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          {displayError}
        </p>
      )}

      <div className="flex flex-col-reverse gap-3 border-t border-line-subtle pt-4 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-12 text-fg-3">恢复完成后请使用原备份中的管理员账号登录。</p>
        <Button
          type="submit"
          variant="primary"
          size="lg"
          className="w-full sm:w-auto sm:min-w-[168px]"
          disabled={disabled || !file}
          aria-busy={disabled}
        >
          {disabled ? (
            <>
              <HugeiconsIcon icon={Loader2} className="animate-spin" strokeWidth={2} aria-hidden="true" />
              正在恢复…
            </>
          ) : (
            <>
              上传并恢复备份
              <HugeiconsIcon icon={ArrowRight} strokeWidth={1.75} aria-hidden="true" />
            </>
          )}
        </Button>
      </div>
    </form>
  );
}
