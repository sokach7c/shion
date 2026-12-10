import { CheckIcon as Check, CopyIcon as Copy, Download01Icon as Download } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useEffect, useId, useState } from 'react';
import { FormField, SelectMenu } from '@/components/form/controls';
import { IconButton } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { downloadExternalLink, LinkQrCode, ManualCopyDialog, resolveLinkFormats } from '@/features/subscription/links';
import type { SubscriptionFormat } from '@/services/subscription';
import { copyRaw } from '@/utils/clipboard';

export function SavedSubscriptionLinkPanel({
  name,
  url,
  formats,
}: {
  name: string;
  url: string;
  formats: SubscriptionFormat[];
}) {
  const formatId = useId();
  const [selectedTarget, setSelectedTarget] = useState('');
  const [copied, setCopied] = useState(false);
  const [manualCopy, setManualCopy] = useState('');
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const savedFormats = resolveLinkFormats(formats, url);
  const activeFormat = savedFormats.find((item) => item.target === selectedTarget) ?? savedFormats[0];
  const activeUrl = activeFormat?.url ?? url;
  return (
    <>
      <div className="flex flex-col gap-4">
        <LinkQrCode url={activeUrl} title={`${name} 订阅链接二维码`} hint="使用其他设备的代理客户端扫码导入。" />
        {savedFormats.length > 1 && activeFormat && (
          <FormField label="客户端格式" htmlFor={formatId}>
            <SelectMenu
              id={formatId}
              value={activeFormat.target}
              onChange={(next) => {
                setSelectedTarget(next);
                setCopied(false);
              }}
              options={savedFormats.map((item) => ({ value: item.target, label: item.name }))}
            />
          </FormField>
        )}
        <div className="flex flex-col gap-2">
          <p className="text-13 font-medium">订阅链接</p>
          <div className="flex gap-2">
            <Input
              value={activeUrl}
              readOnly
              className="font-mono text-12"
              aria-label="订阅链接"
              onFocus={(e) => e.currentTarget.select()}
            />
            <IconButton
              label={copied ? '已复制订阅链接' : '复制订阅链接'}
              title="复制"
              className="shrink-0"
              onClick={async () => {
                const success = await copyRaw(activeUrl);
                if (success) {
                  setCopied(true);
                } else {
                  setManualCopy(activeUrl);
                }
              }}
            >
              {copied ? (
                <HugeiconsIcon aria-hidden="true" icon={Check} className="h-4 w-4 text-teal" />
              ) : (
                <HugeiconsIcon aria-hidden="true" icon={Copy} className="h-4 w-4" />
              )}
            </IconButton>
            <IconButton
              label="下载配置文件"
              title="下载配置"
              className="shrink-0"
              onClick={() => downloadExternalLink(activeUrl)}
            >
              <HugeiconsIcon aria-hidden="true" icon={Download} className="h-4 w-4" />
            </IconButton>
          </div>
        </div>
      </div>
      <ManualCopyDialog
        open={Boolean(manualCopy)}
        onClose={() => setManualCopy('')}
        value={manualCopy}
        title="手动复制订阅地址"
      />
    </>
  );
}
