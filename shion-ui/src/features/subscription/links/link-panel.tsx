import {
  CopyIcon as Copy,
  Download01Icon as Download,
  LinkSquare02Icon as ExternalLink,
  QrCodeIcon as QrCode,
  Refresh01Icon as Refresh,
  RotateCcwIcon as RotateCcw,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useEffect, useId, useRef, useState } from 'react';
import { ConfirmPopover } from '@/components/feedback/confirm-popover';
import { Notice } from '@/components/feedback/notice';
import { SelectMenu } from '@/components/form/controls';
import { Button, buttonClass } from '@/components/ui/button';
import { FieldLabel, Input } from '@/components/ui/input';
import { ManualCopyDialog } from '@/features/subscription/links/link-copy-dialog';
import { LinkQrDialog } from '@/features/subscription/links/link-qr';
import {
  clashImportUrl,
  fitsQrCode,
  singboxImportUrl,
  supportsClashImport,
  supportsSingboxImport,
  withAttachmentParam,
} from '@/features/subscription/links/link-utils';
import type { SubscriptionFormat } from '@/services/subscription';
import { copyRaw } from '@/utils/clipboard';
import { errorMessage } from '@/utils/errors';
import { formatDateTime } from '@/utils/format';

const icon = (glyph: typeof Copy) => <HugeiconsIcon icon={glyph} strokeWidth={1.75} aria-hidden="true" />;

/**
 * 统一订阅外链面板：支持多客户端格式切换、复制（含手动复制回退）、下载、二维码与一键导入 Clash。
 * - `expiresAt === undefined`：长期有效外链（如 Clash 订阅），不展示过期倒计时与续期遮罩；
 * - `expiresAt: string | null`：带有效期的外链（如个人订阅），到期后支持原地址重新启用。
 * 后台读取（轮询、手动刷新）不会锁定面板，只有刷新外链 / 重新启用进行中才禁用地址与按钮，避免周期性闪烁。
 */
export function SubscriptionLinkPanel({
  formats,
  expiresAt,
  publicUrlConfigured = true,
  hasPlan = true,
  readVersion = 0,
  onRotate,
  onRenew,
  refreshLabel = '刷新用量',
}: {
  formats: SubscriptionFormat[];
  expiresAt?: string | null;
  publicUrlConfigured?: boolean;
  hasPlan?: boolean;
  readVersion?: number;
  onRotate?: () => Promise<void>;
  onRenew?: () => Promise<void>;
  refreshLabel?: string;
}) {
  const id = useId();
  const [target, setTarget] = useState<string>('');
  const [manualCopy, setManualCopy] = useState('');
  const [message, setMessage] = useState('');
  const [actionError, setActionError] = useState('');
  const [qrUrl, setQrUrl] = useState('');
  const [pendingAction, setPendingAction] = useState<'renew' | 'rotate' | null>(null);
  const changing = pendingAction !== null;
  const [unconfirmedAt, setUnconfirmedAt] = useState<number | null>(null);
  // 显式重新读取成功的新快照，可解除上次操作结果不明时的保护。
  const blocked = unconfirmedAt !== null && readVersion <= unconfirmedAt;
  const actionLock = useRef(false);
  const selected = formats.find((format) => format.target === target) ?? formats[0];
  const expiring = expiresAt !== undefined;
  const [clock, setClock] = useState(Date.now);

  // 本地到期时更新按钮和二维码，不请求接口，也不自动延长外链有效期。
  useEffect(() => {
    if (!expiring) return;
    let timer: number | undefined;
    const update = () => {
      window.clearTimeout(timer);
      const now = Date.now();
      setClock(now);
      const remaining = expiresAt === null ? 0 : Date.parse(expiresAt) - now;
      if (Number.isFinite(remaining) && remaining > 0)
        timer = window.setTimeout(update, Math.min(remaining, 2_147_483_647));
    };
    update();
    window.addEventListener('focus', update);
    document.addEventListener('visibilitychange', update);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('focus', update);
      document.removeEventListener('visibilitychange', update);
    };
  }, [expiring, expiresAt]);
  const expired = expiring && expiresAt !== null && Date.parse(expiresAt) <= clock;
  const available = Boolean(selected && hasPlan && !changing && !blocked && !expired);
  function expiredNow() {
    if (!expiring) return false;
    const now = Date.now();
    if (expiresAt === null || Date.parse(expiresAt) > now) return false;
    setClock(now);
    return true;
  }
  async function copyUrl() {
    if (!available || !selected || expiredNow()) return;
    if (await copyRaw(selected.url)) {
      setMessage(
        expiring && expiresAt !== null ? '地址已复制，请在有效期内导入客户端。' : '地址已复制，可在客户端中粘贴导入。',
      );
    } else {
      setManualCopy(selected.url);
    }
  }
  function importToClash() {
    if (!available || !selected || !supportsClashImport(selected.target) || expiredNow()) return;
    window.location.assign(clashImportUrl(selected.url));
    setMessage('正在打开 Clash。没有弹出时，请复制地址手动添加。');
  }
  function importToSingbox() {
    if (!available || !selected || !supportsSingboxImport(selected.target) || expiredNow()) return;
    window.location.assign(singboxImportUrl(selected.url));
    setMessage('正在打开 sing-box。没有弹出时，请在客户端中新建远程配置并粘贴地址。');
  }
  async function rotate() {
    if (!onRotate || actionLock.current || !hasPlan || blocked || expiredNow()) return;
    actionLock.current = true;
    setPendingAction('rotate');
    setUnconfirmedAt(Date.now());
    setQrUrl('');
    setManualCopy('');
    setMessage('');
    setActionError('');
    try {
      await onRotate();
      setUnconfirmedAt(null);
      setMessage('外链已刷新，旧地址已失效，请在客户端中更新地址。');
    } catch (error) {
      setUnconfirmedAt(Date.now());
      setActionError(`${errorMessage(error, '刷新结果未确认')}。请点击“${refreshLabel}”确认最新地址。`);
    } finally {
      setPendingAction(null);
      actionLock.current = false;
    }
  }
  async function renew() {
    if (!onRenew || actionLock.current || !hasPlan || !expired) return;
    actionLock.current = true;
    setPendingAction('renew');
    setUnconfirmedAt(Date.now());
    setQrUrl('');
    setManualCopy('');
    setMessage('');
    setActionError('');
    try {
      await onRenew();
      setUnconfirmedAt(null);
      setMessage('订阅已重新启用，地址不变，无需重新导入。');
    } catch (error) {
      setUnconfirmedAt(Date.now());
      setActionError(`${errorMessage(error, '重新启用结果未确认')}。请点击“${refreshLabel}”确认有效期后再操作。`);
    } finally {
      setPendingAction(null);
      actionLock.current = false;
    }
  }
  const showQr = Boolean(qrUrl && qrUrl === selected?.url && hasPlan && !expired && !blocked);
  const manualOpen = Boolean(manualCopy && manualCopy === selected?.url && hasPlan && !expired && !blocked);
  const qrFits = Boolean(selected && fitsQrCode(selected.url));
  const canClashImport = Boolean(selected && supportsClashImport(selected.target));
  const canSingboxImport = Boolean(selected && supportsSingboxImport(selected.target));
  const masked = expired || pendingAction === 'renew';
  const currentError = blocked ? actionError : '';
  const expiryDate = expiring && expiresAt ? formatDateTime(expiresAt) : '';
  const expiryText = !expiring
    ? ''
    : expiresAt === null
      ? selected
        ? '长期有效，不限制访问时间。'
        : '暂无可用地址，请点击“刷新外链”生成。'
      : expired
        ? `已于 ${expiryDate} 过期，重新启用后地址不变。`
        : `有效期至 ${expiryDate}，过期后可重新启用，地址不变。`;
  return (
    <section className="relative isolate min-h-60 min-w-0 overflow-hidden rounded-card bg-surface p-5 shadow-[inset_0_0_0_1px_var(--line)] sm:p-6">
      <div inert={masked} className="flex flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-16 font-medium text-fg">订阅地址</h2>
            {onRotate && (
              <div className="flex flex-wrap gap-1">
                <ConfirmPopover
                  title="刷新订阅外链？"
                  description="所有客户端中的旧地址会立即失效，需要重新导入。节点凭据和授权不变，新地址使用系统默认有效期。"
                  confirmText="确认刷新"
                  variant="destructive"
                  onConfirm={rotate}
                  trigger={
                    <Button size="sm" variant="ghost" className="gap-1.5" disabled={changing || !hasPlan || blocked}>
                      {icon(RotateCcw)}刷新外链
                    </Button>
                  }
                />
              </div>
            )}
          </div>
          <p className="text-12 leading-5 text-pretty text-fg-3">
            选择客户端格式后，可复制地址、扫码导入或下载订阅文件。地址含访问凭据，请勿公开分享。
          </p>
        </div>

        {!hasPlan ? (
          <p className="text-12 text-fg-3">分配套餐或绑定入站后可获取订阅地址。</p>
        ) : (
          expiryText && <p className={expired ? 'text-12 text-rose' : 'text-12 text-fg-3'}>{expiryText}</p>
        )}

        {hasPlan && selected && (
          <>
            <div className="grid gap-4 sm:grid-cols-3">
              <div className="min-w-0">
                <FieldLabel htmlFor={`${id}-format`}>客户端格式</FieldLabel>
                <SelectMenu
                  id={`${id}-format`}
                  value={selected.target}
                  disabled={changing}
                  className="h-8"
                  options={formats.map((format) => ({
                    value: format.target,
                    label: format.name,
                  }))}
                  onChange={(next) => {
                    setTarget(next);
                    setQrUrl('');
                    setManualCopy('');
                    setMessage('');
                  }}
                />
              </div>
              <div className="min-w-0 sm:col-span-2">
                <FieldLabel htmlFor={`${id}-url`}>订阅地址</FieldLabel>
                <Input
                  id={`${id}-url`}
                  value={blocked || expired || !hasPlan ? '' : selected.url}
                  readOnly
                  autoComplete="off"
                  spellCheck={false}
                  disabled={!available}
                  className="h-8 font-mono text-12"
                  onFocus={(event) => event.currentTarget.select()}
                />
                <p className="mt-1.5 text-12 text-fg-3">{selected.description}</p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="primary"
                size="md"
                className="gap-1.5"
                disabled={!available}
                onClick={() => void copyUrl()}
              >
                {icon(Copy)}复制地址
              </Button>
              <a
                className={buttonClass({
                  size: 'md',
                })}
                href={available ? withAttachmentParam(selected.url) : undefined}
                aria-disabled={!available}
                referrerPolicy="no-referrer"
                download
                onClick={(event) => {
                  if (!available || expiredNow()) event.preventDefault();
                }}
              >
                {icon(Download)}下载订阅文件
              </a>
              <Button
                size="md"
                className="gap-1.5"
                disabled={!available || !qrFits}
                title={!qrFits ? '地址过长，请复制后导入' : undefined}
                onClick={() => {
                  if (!expiredNow()) setQrUrl(selected.url);
                }}
              >
                {icon(QrCode)}扫码导入
              </Button>
              {canClashImport && (
                <Button size="md" className="gap-1.5" disabled={!available} onClick={importToClash}>
                  {icon(ExternalLink)}导入到 Clash
                </Button>
              )}
              {canSingboxImport && (
                <Button size="md" className="gap-1.5" disabled={!available} onClick={importToSingbox}>
                  {icon(ExternalLink)}导入到 sing-box
                </Button>
              )}
            </div>
            <p className="text-12 leading-5 text-pretty text-fg-3">
              客户端更新时获取最新节点。节点离线、授权到期或额度用尽时仍可更新，但连接会受限。
              {canClashImport
                ? ' 导入到 Clash 需要已安装支持 clash:// 链接的客户端。'
                : canSingboxImport
                  ? ' 导入到 sing-box 需要已安装 1.14 及以上版本的官方客户端（SFA / SFI / SFM）。'
                  : ' 请在对应客户端的远程订阅中粘贴此地址。'}
            </p>
            {!publicUrlConfigured && (
              <Notice tone="warn" title="未配置公共地址">
                请管理员在系统设置中填写主控公共地址。
              </Notice>
            )}
          </>
        )}

        {message && (
          <p role="status" className="text-12 text-teal">
            {message}
          </p>
        )}
        {currentError && !masked && (
          <Notice tone="error" title="操作结果未确认">
            {currentError}
          </Notice>
        )}
      </div>

      {masked && onRenew && (
        <section
          aria-labelledby={`${id}-expired-title`}
          className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-4 overflow-y-auto rounded-[inherit] bg-surface/90 p-5 text-center backdrop-blur-sm sm:p-6"
        >
          <div className="flex flex-col gap-2">
            <h2 id={`${id}-expired-title`} className="text-16 font-medium text-fg">
              订阅地址已过期
            </h2>
            <p className="text-13 text-pretty text-fg-3">重新启用后即可继续使用，地址不变。</p>
          </div>
          <Button
            variant="primary"
            size="lg"
            className="min-h-11 min-w-28"
            disabled={changing || !hasPlan}
            aria-busy={pendingAction === 'renew'}
            onClick={() => void renew()}
          >
            {icon(Refresh)}
            {pendingAction === 'renew' ? '正在启用…' : '重新启用'}
          </Button>
          {currentError && (
            <p role="alert" className="max-w-md text-12 text-pretty text-rose">
              {currentError}
            </p>
          )}
        </section>
      )}

      <LinkQrDialog
        open={showQr}
        onClose={() => setQrUrl('')}
        title="扫码导入订阅"
        description={`用客户端扫描二维码，添加 ${selected?.name ?? ''} 订阅。`}
        url={qrUrl}
        qrTitle="订阅地址二维码"
        hint="二维码含个人访问凭据，请勿公开分享。刷新外链后需重新扫码。"
        retainContent={hasPlan && !expired && !blocked}
      />

      <ManualCopyDialog
        open={manualOpen}
        onClose={() => setManualCopy('')}
        value={manualCopy}
        title="手动复制订阅地址"
        description="浏览器未允许自动复制，请手动复制下方地址。地址含个人访问凭据。"
        ariaLabel="个人订阅地址"
        retainContent={hasPlan && !expired && !blocked}
      />
    </section>
  );
}
