import { Copy01Icon as Copy, Download01Icon as Download } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { QRCodeSVG } from 'qrcode.react';
import { useState } from 'react';
import { SelectMenu } from '@/components/form/controls';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { FieldLabel, Input } from '@/components/ui/input';
import { downloadExternalLink, fitsQrCode } from '@/features/subscription/links/link-utils';
import { useRetained } from '@/hooks/use-dialog-content';
import { cn } from '@/lib/utils';
import type { SubscriptionFormat } from '@/services/subscription';
import { copyText } from '@/utils/clipboard';

export function LinkQrCode({
  url,
  title = '外链二维码',
  hint,
  size = 240,
  marginSize = 4,
  className,
}: {
  url: string;
  title?: string;
  hint?: string;
  size?: number;
  marginSize?: number;
  className?: string;
}) {
  const fits = fitsQrCode(url);
  return (
    <div className={cn('flex flex-col items-center gap-3', className)}>
      {fits ? (
        <div className="rounded-card bg-white p-2 shadow-[inset_0_0_0_1px_var(--line-subtle)]">
          <QRCodeSVG
            value={url}
            size={size}
            level="M"
            marginSize={marginSize}
            bgColor="#ffffff"
            fgColor="#000000"
            title={title}
            className="h-auto max-w-full"
          />
        </div>
      ) : (
        <p className="rounded-control bg-inset px-3 py-2 text-12 text-fg-3">地址过长，无法生成二维码，请复制后导入。</p>
      )}
      {hint && <p className="text-center text-12 leading-5 text-fg-3">{hint}</p>}
    </div>
  );
}

/** 统一外链二维码 / 多客户端格式分享弹窗（支持单链接或多格式切换）。 */
export function LinkQrDialog({
  open,
  onClose,
  title,
  description,
  url,
  formats,
  qrTitle = '外链二维码',
  hint = '二维码含访问凭据，请勿公开分享。',
  allowDownload = false,
  retainContent = true,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  url?: string;
  formats?: SubscriptionFormat[];
  qrTitle?: string;
  hint?: string;
  allowDownload?: boolean;
  retainContent?: boolean;
}) {
  const [selectedTarget, setSelectedTarget] = useState<string>('');
  const list = formats ?? [];
  const activeFormat = list.find((item) => item.target === selectedTarget) ?? list[0];
  const currentUrl = activeFormat?.url ?? url ?? '';
  const retainedUrl = useRetained(open && currentUrl ? currentUrl : null);
  const shownUrl = retainContent ? (retainedUrl ?? '') : open ? currentUrl : '';

  return (
    <Dialog
      open={open}
      onClose={onClose}
      width={440}
      title={title}
      description={description ?? (activeFormat ? `扫码或复制 ${activeFormat.name} 订阅地址。` : '扫码导入当前链接。')}
      bodyClassName="flex flex-col gap-4 pb-4"
      footer={
        <Button className="ml-auto" onClick={onClose}>
          关闭
        </Button>
      }
    >
      {list.length > 1 && activeFormat && (
        <div>
          <FieldLabel htmlFor="external-link-qr-format">客户端格式</FieldLabel>
          <SelectMenu
            id="external-link-qr-format"
            value={activeFormat.target}
            className="h-8"
            options={list.map((item) => ({ value: item.target, label: item.name }))}
            onChange={setSelectedTarget}
          />
        </div>
      )}
      {shownUrl && <LinkQrCode url={shownUrl} title={qrTitle} hint={hint} size={240} />}
      {list.length > 0 && shownUrl && (
        <div className="flex flex-col gap-2">
          <Input
            aria-label="订阅地址"
            value={shownUrl}
            readOnly
            spellCheck={false}
            className="h-8 font-mono text-12"
            onFocus={(event) => event.currentTarget.select()}
          />
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="primary"
              className="gap-1.5"
              onClick={() => void copyText(shownUrl, activeFormat ? `${activeFormat.name} 订阅地址` : '链接')}
            >
              <HugeiconsIcon aria-hidden="true" icon={Copy} strokeWidth={1.75} />
              复制地址
            </Button>
            {allowDownload && (
              <Button size="sm" variant="outline" className="gap-1.5" onClick={() => downloadExternalLink(shownUrl)}>
                <HugeiconsIcon aria-hidden="true" icon={Download} strokeWidth={1.75} />
                下载文件
              </Button>
            )}
          </div>
        </div>
      )}
    </Dialog>
  );
}
