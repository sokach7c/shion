import { AlertCircleIcon as AlertCircle } from '@hugeicons/core-free-icons';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { retryTaskApi } from '@/apis/infrastructure';
import { StatusDot } from '@/components/display/cells';
import { ConfirmPopover } from '@/components/feedback/confirm-popover';
import { IconWell } from '@/components/panels/settings';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { toast } from '@/components/ui/toast';
import { tintClasses } from '@/constants/tint';
import { DetailItem } from '@/layout/components/detail-dialogs';
import { cn } from '@/lib/utils';
import type { AlertDelivery, AlertEvent, MetricCatalog } from '@/services/alerts/model';
import { queryKeys } from '@/services/query-keys';
import { formatDuration } from '@/services/tasks/model';
import { formatDateTime } from '@/utils/format';
import { ValueText } from './meta';
import { eventStatusMeta, metricName, metricUnit } from './model';

const deliveryLabels: Record<AlertDelivery['status'], string> = {
  pending: '等待投递',
  running: '投递中',
  sent: 'Bark 已确认',
  failed: '投递失败',
  interrupted: '结果待确认',
  suppressed: '已跳过',
  unknown: '未记录投递确认',
  not_applicable: '尚无恢复事件',
};

function DeliveryDetail({
  label,
  delivery,
  allowRetry,
}: {
  label: string;
  delivery: AlertDelivery;
  allowRetry: boolean;
}) {
  const cache = useQueryClient();
  const retry = useMutation({
    mutationFn: (id: string) => retryTaskApi(id),
    onSuccess: () => {
      void cache.invalidateQueries({ queryKey: queryKeys.alerts.events });
      toast.success('通知重试已提交，等待 Bark 确认');
    },
  });
  return (
    <div className="space-y-1 rounded-control bg-inset/60 p-3 text-12">
      <div className="flex items-center gap-2">
        <span className="flex-1 font-medium text-fg">{label}</span>
        <span
          className={delivery.status === 'failed' || delivery.status === 'interrupted' ? 'text-amber' : 'text-fg-2'}
        >
          {deliveryLabels[delivery.status]}
        </span>
        {allowRetry && delivery.task_id && ['failed', 'interrupted'].includes(delivery.status) && (
          <ConfirmPopover
            title="重试这条通知？"
            description="结果未确认时，Bark 可能已收到消息。请先核对设备，重试可能产生重复消息。"
            confirmText="重试通知"
            trigger={
              <Button size="xs" variant="outline" disabled={retry.isPending}>
                重试
              </Button>
            }
            onConfirm={() => {
              if (delivery.task_id) retry.mutate(delivery.task_id);
            }}
          />
        )}
      </div>
      {delivery.reason && <p className="text-pretty text-fg-3">{delivery.reason}</p>}
      {delivery.sent_at && <p className="text-fg-3">确认时间：{formatDateTime(delivery.sent_at)}</p>}
      {delivery.task_id && <p className="break-all text-fg-3">投递任务：{delivery.task_id}</p>}
    </div>
  );
}

export function EventDialog({
  event,
  metrics,
  onClose,
  error,
  onRefresh,
}: {
  event: AlertEvent;
  metrics?: MetricCatalog;
  onClose: () => void;
  error?: string;
  onRefresh: () => void;
}) {
  const m = eventStatusMeta[event.status];
  const unit = metricUnit(metrics, event.metric);
  return (
    <Dialog
      open
      onClose={onClose}
      width={520}
      icon={<IconWell icon={AlertCircle} size="sm" />}
      title={event.rule_name}
      description={`${event.client_name} · ${metricName(metrics, event.metric)}`}
      footer={
        <>
          <span className="flex-1" />
          <Button variant="primary" onClick={onClose}>
            关闭
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 pb-5">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-control bg-inset/60 px-3.5 py-3 shadow-[inset_0_0_0_1px_var(--line-subtle)]">
          {m ? <StatusDot tint={m.tint} label={m.label} pulse={m.pulse} hollow={m.hollow} /> : event.status}
          <span className="text-12 text-fg-3 tnum">已持续 {formatDuration(event.created_at, event.closed_at)}</span>
          <ValueText
            value={event.value}
            unit={unit}
            className={cn('ml-auto text-20 font-medium', m?.tint ? tintClasses[m.tint].text : 'text-fg')}
          />
        </div>
        {error && (
          <div role="alert" className="flex items-center gap-2 text-12 text-rose">
            <span className="flex-1">最新状态加载失败：{error}</span>
            <Button size="xs" onClick={onRefresh}>
              重试
            </Button>
          </div>
        )}
        {event.status === 'firing' && ['unknown', 'paused', 'recovering'].includes(event.evaluation_status ?? '') && (
          <p className="text-12 text-amber">
            {event.evaluation_status === 'recovering'
              ? '指标已回到正常范围，正在等待满足持续恢复时长。'
              : event.evaluation_status === 'paused'
                ? '节点停用或维护中，暂停评估；尚不能确认恢复。'
                : '缺少有效指标或原维度已不可用，尚不能确认恢复。'}
          </p>
        )}
        {m?.hint && event.status === 'closed' && <p className="text-12 text-fg-3">{m.hint}。</p>}
        <dl className="grid grid-cols-2 gap-x-6 gap-y-3">
          <DetailItem label="节点">{event.client_name}</DetailItem>
          <DetailItem label="维度" mono>
            {event.dimension || '—'}
          </DetailItem>
          <DetailItem label="触发时间">{formatDateTime(event.created_at)}</DetailItem>
          <DetailItem label="结束时间">{event.closed_at ? formatDateTime(event.closed_at) : '尚未结束'}</DetailItem>
          <DetailItem label="触发条件" mono>
            {event.condition}
          </DetailItem>
          {event.status === 'recovered' && (
            <DetailItem label="恢复值">
              {event.recovery_value === null ? (
                '历史事件未记录'
              ) : (
                <ValueText value={event.recovery_value} unit={unit} />
              )}
            </DetailItem>
          )}
          <DetailItem label="事件编号" mono>
            {event.id}
          </DetailItem>
        </dl>
        <DeliveryDetail
          label="触发通知"
          delivery={event.trigger_delivery}
          allowRetry={!error && event.status === 'firing' && !event.recovery_delivery.task_id}
        />
        {event.status === 'recovered' && (
          <DeliveryDetail label="恢复通知" delivery={event.recovery_delivery} allowRetry={!error} />
        )}
        <p className="text-12 text-pretty text-fg-3">
          触发值与恢复值分别保存。Bark 确认表示服务端已接受消息，不代表设备已读；时间按本地时区显示。
        </p>
      </div>
    </Dialog>
  );
}
