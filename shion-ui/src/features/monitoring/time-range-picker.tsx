import {
  CalendarDaysIcon as CalendarDays,
  ArrowDown01Icon as ChevronDown,
  ChevronLeftIcon as ChevronLeft,
  ChevronRightIcon as ChevronRight,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useState } from 'react';
import { customWindow, type MonitoringWindow, presetWindow } from '@/apis/monitoring';
import { fieldControlClass } from '@/components/form/controls';
import { Button, IconButton } from '@/components/ui/button';
import { fieldClass } from '@/components/ui/input';
import { Popover } from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import { MAX_MONITORING_RANGE_MS, ranges, windowLabel } from '@/services/monitoring/history';

type Ymd = { y: number; m: number; d: number };

const DAY_MS = 86_400_000;
const MAX_DAYS = MAX_MONITORING_RANGE_MS / DAY_MS;
const weekdays = ['一', '二', '三', '四', '五', '六', '日'];

const pad = (value: number) => String(value).padStart(2, '0');
const toKey = ({ y, m, d }: Ymd) => `${y}-${pad(m + 1)}-${pad(d)}`;
const fromDate = (date: Date): Ymd => ({ y: date.getFullYear(), m: date.getMonth(), d: date.getDate() });
const dayStamp = ({ y, m, d }: Ymd) => Date.UTC(y, m, d);
const diffDays = (a: Ymd, b: Ymd) => Math.round((dayStamp(b) - dayStamp(a)) / DAY_MS);

function monthGrid(y: number, m: number) {
  const offset = (new Date(y, m, 1).getDay() + 6) % 7;
  return Array.from({ length: 42 }, (_, index) => fromDate(new Date(y, m, index - offset + 1)));
}

function shiftMonth(y: number, m: number, delta: number) {
  const next = new Date(y, m + delta, 1);
  return { y: next.getFullYear(), m: next.getMonth() };
}

function parseTime(hh: string, mm: string) {
  return {
    h: Math.min(23, Math.max(0, Number.parseInt(hh, 10) || 0)),
    m: Math.min(59, Math.max(0, Number.parseInt(mm, 10) || 0)),
  };
}

function toLocalDate(day: Ymd, hh: string, mm: string) {
  const { h, m } = parseTime(hh, mm);
  return new Date(day.y, day.m, day.d, h, m, 0, 0);
}

function formatDuration(ms: number) {
  const totalMinutes = Math.max(1, Math.round(ms / 60_000));
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  const parts: string[] = [];
  if (days) parts.push(`${days} 天`);
  if (hours) parts.push(`${hours} 小时`);
  if (!days && minutes) parts.push(`${minutes} 分钟`);
  return parts.join(' ') || '不足 1 分钟';
}

function initialDraft(value: MonitoringWindow) {
  const now = new Date();
  let start: Date;
  let end: Date;
  if (value.kind === 'custom') {
    start = new Date(value.start);
    end = new Date(value.end);
  } else {
    const span = ranges.find((item) => item.value === value.range)?.ms ?? DAY_MS;
    end = now;
    start = new Date(now.getTime() - span);
  }
  return {
    startDay: fromDate(start),
    endDay: fromDate(end) as Ymd | null,
    startHh: pad(start.getHours()),
    startMm: pad(start.getMinutes()),
    endHh: pad(end.getHours()),
    endMm: pad(end.getMinutes()),
    month: { y: end.getFullYear(), m: end.getMonth() },
  };
}

/**
 * 监控时间范围选择器：支持快捷相对时间（近 1 小时 ~ 近 30 天）、自然日快捷项（今天 / 昨天）
 * 以及手动日历 + 时分选择，严格限制最大跨度为 365 天且不可超过当前时间。
 */
export function TimeRangePicker({
  value,
  onChange,
  ariaLabel = '选择时间范围',
  align = 'end',
  className,
}: {
  value: MonitoringWindow;
  onChange: (value: MonitoringWindow) => void;
  ariaLabel?: string;
  align?: 'start' | 'center' | 'end';
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const label = windowLabel(value);
  const custom = value.kind === 'custom';

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      side="bottom"
      align={align}
      ariaLabel={ariaLabel}
      className="w-[404px] max-w-[calc(100vw-24px)] overflow-hidden p-0"
      trigger={
        <button
          type="button"
          aria-label={`${ariaLabel}，当前为 ${label}`}
          className={cn(
            fieldControlClass,
            'h-7 w-auto max-w-full shrink-0 gap-1.5 px-2 text-12 whitespace-nowrap tnum',
            custom && 'text-fg shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--accent)_55%,var(--line))]',
            className,
          )}
        >
          <HugeiconsIcon
            aria-hidden="true"
            icon={CalendarDays}
            strokeWidth={1.75}
            className={cn('size-3.5 shrink-0', custom ? 'text-accent-text' : 'text-fg-3')}
          />
          <span className="truncate">{label}</span>
          <HugeiconsIcon
            aria-hidden="true"
            icon={ChevronDown}
            strokeWidth={1.75}
            className="size-3 shrink-0 text-fg-3"
          />
        </button>
      }
    >
      {open && (
        <RangePanel
          value={value}
          onApply={(next) => {
            onChange(next);
            setOpen(false);
          }}
          onClose={() => setOpen(false)}
        />
      )}
    </Popover>
  );
}

function RangePanel({
  value,
  onApply,
  onClose,
}: {
  value: MonitoringWindow;
  onApply: (value: MonitoringWindow) => void;
  onClose: () => void;
}) {
  const init = initialDraft(value);
  const [startDay, setStartDay] = useState<Ymd>(init.startDay);
  const [endDay, setEndDay] = useState<Ymd | null>(init.endDay);
  const [hovered, setHovered] = useState<Ymd | null>(null);
  const [startHh, setStartHh] = useState(init.startHh);
  const [startMm, setStartMm] = useState(init.startMm);
  const [endHh, setEndHh] = useState(init.endHh);
  const [endMm, setEndMm] = useState(init.endMm);
  const [month, setMonth] = useState(init.month);

  const now = new Date();
  const today = fromDate(now);
  const todayKey = toKey(today);
  const pickingEnd = endDay === null;

  const isDayDisabled = (day: Ymd) => {
    if (toKey(day) > todayKey) return true;
    if (pickingEnd && Math.abs(diffDays(startDay, day)) > MAX_DAYS) return true;
    return false;
  };

  function pickDay(day: Ymd) {
    if (isDayDisabled(day)) return;
    if (!pickingEnd) {
      setStartDay(day);
      setEndDay(null);
      setHovered(null);
      return;
    }
    const [first, second] = dayStamp(day) < dayStamp(startDay) ? [day, startDay] : [startDay, day];
    const spanDays = diffDays(first, second);
    const secondIsToday = toKey(second) === todayKey;
    const nowHh = pad(now.getHours());
    const nowMm = pad(now.getMinutes());

    let nextStartHh = '00';
    let nextStartMm = '00';
    let nextEndHh = secondIsToday ? nowHh : '23';
    let nextEndMm = secondIsToday ? nowMm : '59';

    if (spanDays === MAX_DAYS) {
      // 达到跨度上限时对齐首尾时分。
      if (secondIsToday) {
        nextStartHh = nowHh;
        nextStartMm = nowMm;
        nextEndHh = nowHh;
        nextEndMm = nowMm;
      } else {
        nextStartHh = '00';
        nextStartMm = '00';
        nextEndHh = '00';
        nextEndMm = '00';
      }
    }

    setStartDay(first);
    setEndDay(second);
    setHovered(null);
    setStartHh(nextStartHh);
    setStartMm(nextStartMm);
    setEndHh(nextEndHh);
    setEndMm(nextEndMm);
  }

  function applyQuickCalendar(kind: 'today' | 'yesterday') {
    const current = new Date();
    const startOfToday = new Date(current.getFullYear(), current.getMonth(), current.getDate(), 0, 0, 0, 0);
    if (kind === 'today') {
      const end = current.getTime() > startOfToday.getTime() ? current : new Date(startOfToday.getTime() + 60_000);
      onApply(customWindow(startOfToday.toISOString(), end.toISOString()));
      return;
    }
    const startOfYesterday = new Date(current.getFullYear(), current.getMonth(), current.getDate() - 1, 0, 0, 0, 0);
    onApply(customWindow(startOfYesterday.toISOString(), startOfToday.toISOString()));
  }

  // 预览区间：已选结束日用真实起止，仅选了起点时按鼠标悬停位置高亮。
  const previewEnd = endDay ?? (hovered && !isDayDisabled(hovered) ? hovered : startDay);
  const [rangeStart, rangeEnd] =
    dayStamp(previewEnd) < dayStamp(startDay) ? [previewEnd, startDay] : [startDay, previewEnd];
  const rangeStartKey = toKey(rangeStart);
  const rangeEndKey = toKey(rangeEnd);

  const startDate = toLocalDate(startDay, startHh, startMm);
  const endDate = endDay ? toLocalDate(endDay, endHh, endMm) : null;
  const spanMs = endDate ? endDate.getTime() - startDate.getTime() : 0;

  let error: string | null = null;
  if (!endDate) error = '请选择结束日期';
  else if (spanMs <= 0) error = '结束时间必须晚于开始时间';
  else if (endDate.getTime() > Date.now() + 30_000) error = '结束时间不能晚于当前时间';
  else if (spanMs > MAX_MONITORING_RANGE_MS) error = `时间范围不能超过 ${MAX_DAYS} 天`;

  const canGoNext = month.y < today.y || (month.y === today.y && month.m < today.m);
  const monthTitle = `${month.y} 年 ${month.m + 1} 月`;

  return (
    <div className="flex flex-col sm:grid sm:grid-cols-[116px_minmax(0,1fr)]">
      {/* 左侧快捷时间 */}
      <div className="flex flex-col border-b border-line-subtle bg-inset/45 p-2 sm:border-r sm:border-b-0">
        <p className="px-2 pt-1 pb-1.5 text-11 font-medium text-fg-3">快捷选择</p>
        <div className="flex flex-wrap gap-1 sm:flex-col">
          {ranges.map((item) => {
            const active = value.kind === 'preset' && value.range === item.value;
            return (
              <button
                key={item.value}
                type="button"
                aria-pressed={active}
                onClick={() => onApply(presetWindow(item.value))}
                className={cn(
                  'flex h-7 pressable items-center rounded-control px-2 text-left text-12 whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]',
                  active ? 'bg-accent-soft font-medium text-accent-text' : 'text-fg-2 hover:bg-hover hover:text-fg',
                )}
              >
                {item.fullLabel}
              </button>
            );
          })}
          <span aria-hidden="true" className="my-1 hidden h-px bg-line-subtle sm:block" />
          <button
            type="button"
            onClick={() => applyQuickCalendar('today')}
            className="flex h-7 pressable items-center rounded-control px-2 text-left text-12 whitespace-nowrap text-fg-2 transition-colors outline-none hover:bg-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
          >
            今天
          </button>
          <button
            type="button"
            onClick={() => applyQuickCalendar('yesterday')}
            className="flex h-7 pressable items-center rounded-control px-2 text-left text-12 whitespace-nowrap text-fg-2 transition-colors outline-none hover:bg-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
          >
            昨天
          </button>
        </div>
        <p className="mt-auto hidden px-2 pt-3 text-11 text-fg-4 sm:block">最长可选 {MAX_DAYS} 天</p>
      </div>

      {/* 右侧自定义日历与时间 */}
      <div className="flex min-w-0 flex-col">
        <div className="flex items-center gap-1 px-2.5 pt-2">
          <span className="px-1.5 text-13 font-medium text-fg tnum">{monthTitle}</span>
          <span className="flex-1" />
          <IconButton
            label="上个月"
            className="size-7 [&_svg]:size-4"
            onClick={() => setMonth((prev) => shiftMonth(prev.y, prev.m, -1))}
          >
            <HugeiconsIcon aria-hidden="true" icon={ChevronLeft} strokeWidth={1.75} />
          </IconButton>
          <IconButton
            label="下个月"
            disabled={!canGoNext}
            className="size-7 [&_svg]:size-4"
            onClick={() => setMonth((prev) => shiftMonth(prev.y, prev.m, 1))}
          >
            <HugeiconsIcon aria-hidden="true" icon={ChevronRight} strokeWidth={1.75} />
          </IconButton>
        </div>

        <div className="px-2.5 pt-1 pb-2">
          <div className="grid grid-cols-7 text-center text-11 text-fg-4" aria-hidden="true">
            {weekdays.map((day) => (
              <span key={day} className="flex h-6 items-center justify-center">
                {day}
              </span>
            ))}
          </div>
          <div className="grid grid-cols-7 gap-y-0.5" onMouseLeave={() => setHovered(null)}>
            {monthGrid(month.y, month.m).map((day) => {
              const key = toKey(day);
              const outside = day.m !== month.m;
              const disabled = isDayDisabled(day);
              const isStart = key === rangeStartKey;
              const isEnd = key === rangeEndKey;
              const inRange = key > rangeStartKey && key < rangeEndKey;
              const isToday = key === todayKey;
              const singleEndpoint = isStart && isEnd;

              return (
                <button
                  key={key}
                  type="button"
                  disabled={disabled}
                  aria-pressed={isStart || isEnd}
                  aria-current={isToday ? 'date' : undefined}
                  aria-label={`${day.y} 年 ${day.m + 1} 月 ${day.d} 日${isToday ? '（今天）' : ''}`}
                  onMouseEnter={() => {
                    if (pickingEnd && !disabled) setHovered(day);
                  }}
                  onClick={() => pickDay(day)}
                  className={cn(
                    'relative flex h-7 w-full items-center justify-center text-12 tnum outline-none focus-visible:z-10 focus-visible:ring-2 focus-visible:ring-[var(--focus)] disabled:pointer-events-none disabled:opacity-30',
                    isStart || isEnd
                      ? cn(
                          'bg-accent font-medium text-on-accent',
                          singleEndpoint ? 'rounded-control' : isStart ? 'rounded-l-control' : 'rounded-r-control',
                        )
                      : inRange
                        ? cn('bg-accent-soft text-fg', outside && 'text-fg-3')
                        : cn(
                            'rounded-control hover:bg-hover',
                            outside ? 'text-fg-4' : 'text-fg',
                            isToday && 'font-medium text-accent-text',
                          ),
                  )}
                >
                  {day.d}
                  {isToday && !isStart && !isEnd && (
                    <span aria-hidden="true" className="absolute bottom-1 size-1 rounded-full bg-accent" />
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* 起止时分微调 */}
        <div className="flex flex-col gap-2 border-t border-line-subtle px-3 py-2.5 text-12">
          <div className="flex items-center justify-between gap-2">
            <span className="shrink-0 text-fg-3">开始</span>
            <div className="flex items-center gap-1.5 tnum">
              <span className="text-fg">{toKey(startDay)}</span>
              <TimeInput label="开始小时" value={startHh} max={23} onChange={setStartHh} />
              <span className="text-fg-4">:</span>
              <TimeInput label="开始分钟" value={startMm} max={59} onChange={setStartMm} />
            </div>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="shrink-0 text-fg-3">结束</span>
            <div className="flex items-center gap-1.5 tnum">
              <span className={cn(endDay ? 'text-fg' : 'text-fg-4')}>{endDay ? toKey(endDay) : '待选择日期'}</span>
              <TimeInput label="结束小时" value={endHh} max={23} disabled={!endDay} onChange={setEndHh} />
              <span className="text-fg-4">:</span>
              <TimeInput label="结束分钟" value={endMm} max={59} disabled={!endDay} onChange={setEndMm} />
            </div>
          </div>
        </div>

        {/* 状态提示与确认栏 */}
        <div className="flex items-center gap-2 border-t border-line-subtle px-3 py-2">
          <span
            role={error ? 'alert' : undefined}
            className={cn('min-w-0 flex-1 truncate text-11 tnum', error ? 'text-rose' : 'text-fg-3')}
          >
            {error ?? `已选 ${formatDuration(spanMs)}`}
          </span>
          <Button variant="ghost" size="xs" onClick={onClose}>
            取消
          </Button>
          <Button
            variant="primary"
            size="xs"
            disabled={!!error || !endDate}
            onClick={() => {
              if (!error && endDate) onApply(customWindow(startDate.toISOString(), endDate.toISOString()));
            }}
          >
            应用
          </Button>
        </div>
      </div>
    </div>
  );
}

/** 两位数时 / 分输入：支持 ↑ ↓ 键调节，失焦自动补零并约束范围。 */
function TimeInput({
  label,
  value,
  max,
  disabled,
  onChange,
}: {
  label: string;
  value: string;
  max: number;
  disabled?: boolean;
  onChange: (value: string) => void;
}) {
  const clamp = (next: number) => pad(((next % (max + 1)) + max + 1) % (max + 1));
  return (
    <input
      aria-label={label}
      inputMode="numeric"
      maxLength={2}
      disabled={disabled}
      value={value}
      onChange={(event) => onChange(event.target.value.replace(/\D/g, ''))}
      onBlur={() => onChange(pad(Math.min(max, Number.parseInt(value, 10) || 0)))}
      onFocus={(event) => event.currentTarget.select()}
      onKeyDown={(event) => {
        if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
        event.preventDefault();
        onChange(clamp((Number.parseInt(value, 10) || 0) + (event.key === 'ArrowUp' ? 1 : -1)));
      }}
      className={cn(fieldClass, 'h-6 w-9 px-0 text-center text-12 tnum')}
    />
  );
}
