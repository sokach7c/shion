import { Link02Icon as Link2 } from '@hugeicons/core-free-icons';
import { useQuery } from '@tanstack/react-query';
import { getUserSubscriptionLinksApi, renewUserSubscriptionLinkApi, resetUserSubscriptionLinkApi } from '@/apis/plans';
import { StatusDot } from '@/components/display/cells';
import { Monogram } from '@/components/display/monogram';
import { LoadingBlock } from '@/components/feedback/loading';
import { Notice } from '@/components/feedback/notice';
import { IconWell } from '@/components/panels/settings';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { SubscriptionLinkPanel } from '@/features/subscription/links';
import { type SubscriberRow, subscriberStatusMeta } from '@/pages/user-subscriptions/model';
import { usePlans } from '@/services/plans/queries';
import { queryKeys } from '@/services/query-keys';
import { hueOf, initialsOf } from '@/utils/avatar';

/** 订阅外链：与该用户「我的订阅」共用地址和有效期，按需读取，不自动续期。 */
function UserLinks({ uid, available }: { uid: string; available: boolean }) {
  const q = useQuery({
    queryKey: queryKeys.userSubscriptions.links(uid),
    queryFn: ({ signal }) => getUserSubscriptionLinksApi(uid, signal),
    enabled: available,
    gcTime: 0,
  });
  if (!available)
    return (
      <Notice tone="warn" title="订阅不可用">
        账号未启用或尚无入站授权。
      </Notice>
    );
  if (q.isPending) return <LoadingBlock label="正在读取订阅…" className="min-h-40" />;
  return (
    <>
      {q.error && (
        <Notice
          tone="error"
          title="读取订阅失败"
          action={
            <Button size="xs" variant="outline" onClick={() => void q.refetch()}>
              重试
            </Button>
          }
        >
          {q.error.message}
        </Notice>
      )}
      {q.data && (
        <SubscriptionLinkPanel
          formats={q.data.formats}
          expiresAt={q.data.links_expires_at}
          publicUrlConfigured={q.data.public_url_configured}
          hasPlan={available}
          readVersion={q.dataUpdatedAt}
          onRotate={async () => {
            await resetUserSubscriptionLinkApi(uid);
            await q.refetch({ throwOnError: true });
          }}
          onRenew={async () => {
            await renewUserSubscriptionLinkApi(uid);
            await q.refetch({ throwOnError: true });
          }}
        />
      )}
    </>
  );
}

/**
 * 用户订阅弹窗：用户概况 → 订阅外链（格式、二维码、启用 / 刷新外链）。
 * 账号停用、授权撤销时外链立即不可读，不保留旧地址。
 */
export function SubscriptionDialog({
  row,
  available,
  onClose,
}: {
  row: SubscriberRow;
  available: boolean;
  onClose: () => void;
}) {
  const { query } = usePlans();
  const { user } = row;
  const status = subscriberStatusMeta[row.status];
  const planned = row.assignment ? (row.plan?.inbounds.length ?? 0) : 0;
  return (
    <Dialog
      open
      onClose={onClose}
      width={820}
      icon={<IconWell icon={Link2} />}
      title={`订阅 · ${user.username}`}
      description="外链包含用户凭据，请勿公开；读取与刷新用量不会续期。"
      bodyClassName="flex flex-col gap-4 pb-5 [&>*]:shrink-0"
      footer={
        <>
          <p className="min-w-0 flex-1 truncate text-12 text-fg-3">刷新外链会使旧地址立即失效。</p>
          <Button variant="ghost" onClick={onClose}>
            关闭
          </Button>
        </>
      }
    >
      <div className="flex items-center gap-3 rounded-card bg-inset/60 px-3.5 py-3 shadow-[inset_0_0_0_1px_var(--line-subtle)]">
        <Monogram
          label={user.username}
          initials={initialsOf(user.username)}
          hue={hueOf(user.username)}
          size={36}
          shape="circle"
        />
        <div className="min-w-0 flex-1">
          <p className="truncate text-14 font-medium text-fg">{user.username}</p>
          <p className="flex min-w-0 items-center gap-2 text-12 text-fg-3">
            <span className="truncate">{row.plan?.name ?? (row.assignment ? '套餐已删除' : '未分配套餐')}</span>
            <StatusDot tint={status.tint} label={status.label} hollow={status.hollow} />
          </p>
        </div>
        <div className="shrink-0 text-right">
          <p className="text-20 leading-7 font-semibold tnum">{planned}</p>
          <p className="text-11 text-fg-3">个授权入站</p>
        </div>
      </div>
      {query.error && (
        <Notice
          tone="error"
          action={
            <Button size="xs" variant="outline" onClick={() => void query.refetch()}>
              重试
            </Button>
          }
        >
          套餐刷新失败，正在展示上次读取的订阅信息。
        </Notice>
      )}
      {(available || !query.error) && <UserLinks key={user.id} uid={user.id} available={available} />}
    </Dialog>
  );
}
