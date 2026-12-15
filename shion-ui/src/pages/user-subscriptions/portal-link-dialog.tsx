import { Copy01Icon as Copy, Door01Icon as Door, Refresh01Icon as Refresh } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { getUserPortalLinkApi } from '@/apis/users';
import { ConfirmPopover } from '@/components/feedback/confirm-popover';
import { LoadingBlock } from '@/components/feedback/loading';
import { Notice } from '@/components/feedback/notice';
import { IconWell } from '@/components/panels/settings';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { fitsQrCode, LinkQrCode } from '@/features/subscription/links';
import type { ProxyUser } from '@/services/plans/model';
import { queryKeys } from '@/services/query-keys';
import { copyText } from '@/utils/clipboard';
import { errorMessage } from '@/utils/errors';

/**
 * 免密门户链接：打开时读取该用户当前的链接（首次读取时才生成），可复制、扫码或轮转；
 * 轮转后旧链接与该用户已打开的门户会话立即失效，新链接显示在这里并复制到剪贴板。
 */
export function PortalLinkDialog({ user, onClose }: { user: ProxyUser; onClose: () => void }) {
  const cache = useQueryClient();
  const key = queryKeys.portalLink(user.id);
  const link = useQuery({
    queryKey: key,
    queryFn: () => getUserPortalLinkApi(user.id, false),
    enabled: user.enabled,
    // 链接只在弹窗打开期间保留，关闭后不缓存凭据。
    gcTime: 0,
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
    retry: false,
  });
  const rotate = useMutation({
    mutationFn: () => getUserPortalLinkApi(user.id, true),
    onSuccess: (result) => {
      cache.setQueryData(key, result);
      void copyText(result.url, '新的门户链接');
    },
    // 错误已由下方内联提示展示，避免全局 toast 重复弹出。
    onError: () => {},
  });
  const url = link.data?.url;
  const qrFits = Boolean(url && fitsQrCode(url));

  let body: ReactNode;
  if (!user.enabled)
    body = (
      <Notice tone="warn" title="账号已停用">
        停用后门户链接不可用，启用账号后再查看。
      </Notice>
    );
  else if (link.isPending) body = <LoadingBlock label="正在读取门户链接…" className="min-h-48" />;
  else if (link.isError)
    body = (
      <Notice
        tone="error"
        title="读取门户链接失败"
        action={
          <Button size="xs" variant="outline" onClick={() => void link.refetch()}>
            重试
          </Button>
        }
      >
        {link.error.message}
      </Notice>
    );
  else if (url)
    body = (
      <div className="grid items-start gap-5 sm:grid-cols-[minmax(0,1fr)_auto]">
        <div className="flex min-w-0 flex-col gap-3">
          <div className="rounded-control bg-inset px-3 py-2.5 shadow-[inset_0_0_0_1px_var(--line)]">
            <code className="block font-mono text-12 leading-5 break-all text-fg select-all">{url}</code>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="primary" size="sm" onClick={() => void copyText(url, '门户链接')}>
              <HugeiconsIcon aria-hidden="true" icon={Copy} strokeWidth={1.75} />
              复制链接
            </Button>
            <ConfirmPopover
              title="轮转门户链接？"
              description="旧链接及该用户已打开的门户会话立即失效，新链接会显示在这里并复制到剪贴板。"
              confirmText="轮转"
              variant="warning"
              onConfirm={async () => {
                await rotate.mutateAsync().catch(() => undefined);
              }}
              trigger={
                <Button variant="outline" size="sm" disabled={rotate.isPending}>
                  <HugeiconsIcon
                    aria-hidden="true"
                    icon={Refresh}
                    strokeWidth={1.75}
                    className={rotate.isPending ? 'animate-spin motion-reduce:animate-none' : undefined}
                  />
                  轮转链接
                </Button>
              }
            />
          </div>
          {rotate.isError && (
            <p role="alert" className="text-12 text-rose">
              轮转失败：{errorMessage(rotate.error, '请稍后重试')}
            </p>
          )}
          <p className="text-12 text-pretty text-fg-3">
            对方打开即可进入订阅门户查看套餐与订阅，无需密码。链接长期有效，账号停用后不可用。
          </p>
        </div>
        {qrFits && (
          <LinkQrCode
            url={url}
            size={152}
            marginSize={2}
            title={`${user.username} 的门户链接二维码`}
            className="justify-self-center"
          />
        )}
      </div>
    );

  return (
    <Dialog
      open
      onClose={onClose}
      width={640}
      icon={<IconWell icon={Door} />}
      title={`门户链接 · ${user.username}`}
      description="免密进入订阅门户的专属链接，包含访问凭据，请只发给该用户本人。"
      bodyClassName="flex flex-col gap-4 pb-5 [&>*]:shrink-0"
      footer={
        <>
          <span className="flex-1" />
          <Button variant="ghost" onClick={onClose}>
            关闭
          </Button>
        </>
      }
    >
      {body}
    </Dialog>
  );
}
