import { HugeiconsIcon } from '@hugeicons/react';
import { tintClasses } from '@/constants/tint';
import { cn } from '@/lib/utils';
import type { AlertEvent, MetricCatalog } from '@/services/alerts/model';
import { formatDuration } from '@/services/tasks/model';
import { clock, metricIcon, ValueText } from './meta';
import { dimensionText, eventCondition, metricName, metricUnit } from './model';

/**
 * 进行中的告警行：指标图标、规则名与节点，第二行为指标、阈值、持续时间、维度与开始时间，
 * 右侧为触发值与已持续时间。整行点击打开告警详情。版式与规则列表的规则行一致。
 */
export function FiringRow({
  event,
  metrics,
  onOpen,
}: {
  event: AlertEvent;
  metrics?: MetricCatalog;
  onOpen: () => void;
}) {
  const condition = eventCondition(metrics, event);
  const dimension = dimensionText(event.dimension);
  return (
    <li className="group/row relative flex items-center gap-3.5 px-6 py-3 transition-colors hover:bg-hover/60 max-md:px-3">
      <span
        className={cn(
          'flex size-8 shrink-0 items-center justify-center rounded-full',
          tintClasses.rose.soft,
          tintClasses.rose.text,
        )}
      >
        <HugeiconsIcon icon={metricIcon(event.metric)} className="size-4" strokeWidth={1.75} aria-hidden="true" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-baseline gap-2">
          <button
            type="button"
            onClick={onOpen}
            title={`查看 ${event.rule_name} 告警详情`}
            className="min-w-0 truncate text-left text-13 font-medium text-fg outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-[var(--focus)] focus-visible:after:ring-inset"
          >
            {event.rule_name}
          </button>
          <span className="min-w-0 shrink truncate text-12 text-fg-2">{event.client_name}</span>
          {event.evaluation_status === 'unknown' && <span className="shrink-0 text-11 text-amber">等待有效指标</span>}
          {event.evaluation_status === 'paused' && <span className="shrink-0 text-11 text-amber">暂停评估</span>}
          {event.evaluation_status === 'recovering' && <span className="shrink-0 text-11 text-teal">恢复确认中</span>}
        </div>
        <p className="mt-0.5 flex min-w-0 items-center gap-1.5 text-12 text-fg-3" title={event.condition}>
          {event.metric !== 'offline' && <span className="truncate">{metricName(metrics, event.metric)}</span>}
          <span className="shrink-0 rounded-xs bg-rose-soft px-1.5 font-mono text-11 leading-[18px] text-rose">
            {condition.threshold}
          </span>
          {condition.duration && <span className="shrink-0">{condition.duration}</span>}
          {dimension && (
            <>
              <span className="text-fg-4 max-sm:hidden">·</span>
              <span className="truncate font-mono text-11 max-sm:hidden">{dimension}</span>
            </>
          )}
          <span className="text-fg-4 max-sm:hidden">·</span>
          <span className="shrink-0 tnum max-sm:hidden">{clock(event.created_at)} 开始</span>
        </p>
      </div>
      <span className="flex shrink-0 flex-col items-end">
        <ValueText
          value={event.value}
          unit={metricUnit(metrics, event.metric)}
          className="text-14 font-semibold text-rose"
        />
        <span className="text-11 text-fg-3 tnum">已持续 {formatDuration(event.created_at, null)}</span>
      </span>
    </li>
  );
}
