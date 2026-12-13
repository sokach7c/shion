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
import { type DragEvent, type FormEvent, useId, useRef, useState } from 'react';
import type { RestoreResult } from '@/apis/setup';
import { restoreBackupApi } from '@/apis/setup';
import { Notice } from '@/components/feedback/notice';
import { Button, buttonClass, IconButton } from '@/components/ui/button';
import { FieldLabel, IconInput, Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import {
  browserOrigin,
  hostDiffersFromCurrent,
  normalizeOrigin,
  validateBackupFile,
  validateOrigin,
} from '@/pages/setup/origin';
import { useAuthStore } from '@/stores/auth';
import { consoleBase } from '@/utils/base-path';
import { errorMessage } from '@/utils/errors';
import { formatBytes, formatDateTime } from '@/utils/format';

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

  const [passphrase, setPassphrase] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [setupToken, setSetupToken] = useState('');
  const [publicUrl, setPublicUrl] = useState('');
  const [touched, setTouched] = useState(false);
  const [progress, setProgress] = useState(0);
  const [restored, setRestored] = useState<RestoreResult | null>(null);

  const mutation = useMutation({
    meta: { inlineError: true },
    mutationFn: (selected: File) =>
      restoreBackupApi(selected, {
        setupToken: setupToken.trim(),
        passphrase,
        publicUrl: normalizeOrigin(publicUrl) || undefined,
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
    const error = validateBackupFile(candidate, maxBackupBytes, formatBytes);
    if (error) {
      setFile(null);
      setFileError(error);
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

  const urlError = validateOrigin(publicUrl, { required: false });

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setTouched(true);
    const currentFileError = validateBackupFile(file, maxBackupBytes, formatBytes);
    if (currentFileError) {
      setFileError(currentFileError);
      return;
    }
    if (!setupToken.trim() || !passphrase || urlError || mutation.isPending || !file) return;
    mutation.mutate(file);
  }

  if (restored) {
    const switchHost = hostDiffersFromCurrent(restored.public_url);
    return (
      <div className="flex flex-col gap-4 rounded-card bg-raised p-5 shadow-[var(--elev-panel)]">
        <div className="flex items-start gap-3">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-teal-soft text-teal">
            <HugeiconsIcon icon={CheckCircle} className="size-4.5" strokeWidth={1.75} aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h2 className="text-15 font-medium text-fg">备份恢复完成</h2>
            <p className="mt-1 text-12 leading-relaxed text-fg-3">
              数据库、加密密钥与运行状态已恢复，请使用原备份中的管理员账号登录。
            </p>
          </div>
        </div>

        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 rounded-control bg-inset px-3.5 py-2.5 text-12 shadow-[inset_0_0_0_1px_var(--line-subtle)]">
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
            为确保恢复后可立即访问，当前暂以 HTTP 运行；登录后请在「系统设置 → 公共地址与 HTTPS」核对证书并重新开启。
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

  if (databaseType === 'postgresql') {
    return (
      <Notice tone="warn" title="PostgreSQL 仅支持离线恢复">
        请停服后使用 <code>python -m app.services.system.backups</code> 解密到新目录，再将 postgresql.dump
        导入空库并配置数据库密码。
      </Notice>
    );
  }
  const disabled = mutation.isPending;
  const alreadyInitialized = (mutation.error as { code?: string } | null)?.code === 'already_initialized';
  const displayError =
    fileError ||
    (touched && urlError) ||
    (mutation.error ? errorMessage(mutation.error, '备份恢复失败，请确认备份包完整且与当前数据库类型一致。') : null);

  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
      <div>
        <FieldLabel htmlFor={`${id}-setup-token`}>部署引导 Token</FieldLabel>
        <Input
          id={`${id}-setup-token`}
          type="password"
          autoComplete="off"
          value={setupToken}
          maxLength={128}
          disabled={disabled}
          onChange={(event) => setSetupToken(event.target.value)}
          placeholder="查看服务器数据目录的 setup.token 或 logs/shion.log"
        />
      </div>
      <div>
        <FieldLabel htmlFor={`${id}-passphrase`}>备份口令</FieldLabel>
        <Input
          id={`${id}-passphrase`}
          type="password"
          autoComplete="off"
          value={passphrase}
          maxLength={256}
          disabled={disabled}
          onChange={(event) => setPassphrase(event.target.value)}
          placeholder="创建备份时使用的独立口令"
        />
      </div>
      <div>
        <div className="mb-1.5 flex items-center justify-between gap-2">
          <label htmlFor={`${id}-file`} className="text-12 font-medium text-fg-2">
            加密备份
          </label>
          <span className="font-mono text-11 text-fg-3">SQLite · ≤ {formatBytes(maxBackupBytes)}</span>
        </div>
        <input
          ref={inputRef}
          id={`${id}-file`}
          type="file"
          accept=".shionbak"
          className="sr-only"
          disabled={disabled}
          onChange={(e) => {
            pickFile(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
        {file ? (
          <div className="flex items-center gap-3 rounded-control bg-inset px-3.5 py-3 shadow-[inset_0_0_0_1px_var(--line)]">
            <span className="flex size-8 shrink-0 items-center justify-center rounded-control bg-accent-soft text-accent-text">
              <HugeiconsIcon icon={Archive} className="size-4" strokeWidth={1.75} aria-hidden="true" />
            </span>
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
              'flex w-full cursor-pointer flex-col items-center justify-center gap-2 rounded-card border border-dashed px-4 py-8 text-center transition-colors outline-none',
              'focus-visible:ring-2 focus-visible:ring-[var(--focus)] disabled:cursor-not-allowed disabled:opacity-50',
              dragging
                ? 'border-[var(--accent)] bg-accent-soft/40 text-fg'
                : 'border-line bg-inset/60 text-fg-2 hover:border-line-strong hover:bg-inset',
            )}
          >
            <span className="flex size-9 items-center justify-center rounded-full bg-raised text-fg-3 shadow-[inset_0_0_0_1px_var(--line-subtle)]">
              <HugeiconsIcon icon={CloudUpload} className="size-4.5" strokeWidth={1.75} aria-hidden="true" />
            </span>
            <div className="space-y-0.5">
              <p className="text-13 font-medium text-fg">点击选择或拖拽 .shionbak 备份包</p>
              <p className="text-11 text-fg-3">要求由相同数据库引擎（SQLite）导出，自动保留原密钥</p>
            </div>
          </button>
        )}
      </div>

      <div>
        <div className="mb-1.5 flex items-center justify-between gap-2">
          <label htmlFor={`${id}-public-url`} className="text-12 font-medium text-fg-2">
            恢复后公共地址（选填）
          </label>
          {currentOrigin && normalizeOrigin(publicUrl) !== currentOrigin && (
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
        <p className="mt-1.5 text-11 text-fg-3">迁移到新服务器或新域名时可在此覆盖，留空则沿用原备份配置。</p>
      </div>

      {disabled && (
        <div className="flex flex-col gap-2 rounded-control bg-inset px-3.5 py-3 text-12 text-fg-2 shadow-[inset_0_0_0_1px_var(--line-subtle)]">
          <div className="flex items-center justify-between gap-2">
            <span>{progress < 100 ? '正在上传备份文件…' : '上传完成，正在校验并恢复数据库与密钥…'}</span>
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
        <div role="alert" className="flex flex-col gap-2 rounded-control bg-rose-soft px-3 py-2.5 text-12 text-rose">
          <p className="flex items-start gap-2">
            <HugeiconsIcon
              icon={TriangleAlert}
              className="mt-px size-3.5 shrink-0"
              strokeWidth={1.75}
              aria-hidden="true"
            />
            {displayError}
          </p>
          {alreadyInitialized && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="self-start"
              onClick={() => void refreshSession(true)}
            >
              前往登录
            </Button>
          )}
        </div>
      )}

      <Button
        type="submit"
        variant="primary"
        size="lg"
        className="mt-1 w-full"
        disabled={disabled || !file || !setupToken.trim() || !passphrase}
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
    </form>
  );
}
