import { Popover as BasePopover } from '@base-ui/react/popover';
import {
  CalendarDaysIcon as CalendarDays,
  ChevronLeftIcon as ChevronLeft,
  ChevronRightIcon as ChevronRight,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { type KeyboardEvent, useEffect, useRef, useState } from 'react';
import { cn } from '@/lib/utils';
import { Button, IconButton } from './button';
import { type Align, floatingCollision, floatingGap, floatingPadding, type Side } from './floating';
import { fieldClass } from './input';

/**
 * 日期 / 日期时间选择器：触发按钮 + 弹出日历（月视图、年月视图、可选时间行）。
 * 值与原生 input 的格式一致：`YYYY-MM-DD`，带时间为 `YYYY-MM-DDTHH:mm`（本地时间），空字符串表示未选择。
 */

type Ymd = { y: number; m: number; d: number };

const pad = (value: number) => String(value).padStart(2, '0');
const weekdays = ['一', '二', '三', '四', '五', '六', '日'];
const timePresets = ['00:00', '09:00', '12:00', '18:00', '23:59'];
const months = Array.from({ length: 12 }, (_, index) => index);

function parse(value: string): { date: Ymd | null; time: string } {
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/.exec(value);
  if (!match) return { date: null, time: '00:00' };
  const [, y, m, d, hh = '00', mm = '00'] = match;
  return { date: { y: Number(y), m: Number(m) - 1, d: Number(d) }, time: `${hh}:${mm}` };
}

const toKey = ({ y, m, d }: Ymd) => `${y}-${pad(m + 1)}-${pad(d)}`;
const fromDate = (date: Date): Ymd => ({ y: date.getFullYear(), m: date.getMonth(), d: date.getDate() });
const shift = ({ y, m, d }: Ymd, days: number) => fromDate(new Date(y, m, d + days));
const daysIn = (y: number, m: number) => new Date(y, m + 1, 0).getDate();

/** 同一天换月：月末日期在短月里取最后一天。 */
function shiftMonth({ y, m, d }: Ymd, months: number): Ymd {
  const first = new Date(y, m + months, 1);
  return { y: first.getFullYear(), m: first.getMonth(), d: Math.min(d, daysIn(first.getFullYear(), first.getMonth())) };
}

/** 6 周 × 7 天，周一开始。 */
function monthGrid(y: number, m: number) {
  const offset = (new Date(y, m, 1).getDay() + 6) % 7;
  return Array.from({ length: 42 }, (_, index) => fromDate(new Date(y, m, index - offset + 1)));
}

function normalizeTime(hh: string, mm: string) {
  const h = Math.min(23, Math.max(0, Number.parseInt(hh, 10) || 0));
  const m = Math.min(59, Math.max(0, Number.parseInt(mm, 10) || 0));
  return `${pad(h)}:${pad(m)}`;
}

interface DatePickerProps {
  value: string;
  onChange: (value: string) => void;
  /** 同时选择时间（时:分）。 */
  withTime?: boolean;
  /** 显示「清除」，允许回到未选择。 */
  clearable?: boolean;
  placeholder?: string;
  /** 可选范围（`YYYY-MM-DD`，含边界）。 */
  min?: string;
  max?: string;
  id?: string;
  ariaLabel?: string;
  ariaLabelledBy?: string;
  invalid?: boolean;
  disabled?: boolean;
  /** `field`：带边框的输入框外观；`bare`：无边框，嵌在 FieldCell 等容器里。 */
  variant?: 'field' | 'bare';
  /** Popup alignment against the trigger; left-aligned by default. */
  align?: Align;
  side?: Side;
  className?: string;
}

export function DatePicker({
  value,
  onChange,
  withTime,
  clearable,
  placeholder = withTime ? '选择日期和时间' : '选择日期',
  min,
  max,
  id,
  ariaLabel,
  ariaLabelledBy,
  invalid,
  disabled,
  variant = 'field',
  align = 'start',
  side = 'bottom',
  className,
}: DatePickerProps) {
  const [open, setOpen] = useState(false);
  const popupRef = useRef<HTMLDivElement>(null);
  const { date, time } = parse(value);
  const label = date ? (withTime ? `${toKey(date)} ${time}` : toKey(date)) : null;

  return (
    <BasePopover.Root open={open} onOpenChange={(next) => setOpen(next)}>
      <BasePopover.Trigger
        id={id}
        disabled={disabled}
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        aria-invalid={invalid || undefined}
        className={cn(
          'group/date flex min-w-0 items-center gap-2 text-left outline-none disabled:opacity-45',
          variant === 'field' &&
            cn(
              fieldClass,
              'h-7 px-2.5 aria-[invalid=true]:shadow-[inset_0_0_0_1px_var(--data-rose)] data-popup-open:shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--accent)_70%,transparent),0_0_0_3px_var(--accent-soft)]',
            ),
          variant === 'bare' && 'h-5 w-full text-13 font-medium text-fg',
          className,
        )}
      >
        <span className={cn('min-w-0 flex-1 truncate tnum', !label && 'font-normal text-fg-4')}>
          {label ?? placeholder}
        </span>
        <HugeiconsIcon
          icon={CalendarDays}
          className="size-3.5 shrink-0 text-fg-3 transition-colors group-hover/date:text-fg-2 group-data-[popup-open]/date:text-accent-text"
          strokeWidth={1.75}
          aria-hidden="true"
        />
      </BasePopover.Trigger>
      <BasePopover.Portal>
        <BasePopover.Positioner
          className="z-[80] outline-none"
          side={side}
          align={align}
          sideOffset={floatingGap}
          collisionPadding={floatingPadding}
          collisionAvoidance={floatingCollision}
        >
          <BasePopover.Popup
            ref={popupRef}
            // 打开时聚焦已选日期（未选时为今天）
            initialFocus={() => popupRef.current?.querySelector<HTMLElement>('[data-day][tabindex="0"]') ?? true}
            aria-label={withTime ? '选择日期和时间' : '选择日期'}
            className="w-[284px] popover-in rounded-card bg-overlay shadow-popover outline-none"
          >
            {open && (
              <Calendar
                value={value}
                withTime={withTime}
                clearable={clearable}
                min={min}
                max={max}
                onChange={onChange}
                onDone={() => setOpen(false)}
              />
            )}
          </BasePopover.Popup>
        </BasePopover.Positioner>
      </BasePopover.Portal>
    </BasePopover.Root>
  );
}

function Calendar({
  value,
  withTime,
  clearable,
  min,
  max,
  onChange,
  onDone,
}: {
  value: string;
  withTime?: boolean;
  clearable?: boolean;
  min?: string;
  max?: string;
  onChange: (value: string) => void;
  onDone: () => void;
}) {
  const { date, time } = parse(value);
  const today = fromDate(new Date());
  const [focus, setFocus] = useState<Ymd>(date ?? today);
  const [view, setView] = useState<'days' | 'months'>('days');
  const [hh, setHh] = useState(time.slice(0, 2));
  const [mm, setMm] = useState(time.slice(3, 5));
  const gridRef = useRef<HTMLDivElement>(null);
  const moved = useRef(false);

  const outOfRange = (day: Ymd) => (min ? toKey(day) < min : false) || (max ? toKey(day) > max : false);
  const commit = (day: Ymd, nextTime = normalizeTime(hh, mm)) =>
    onChange(withTime ? `${toKey(day)}T${nextTime}` : toKey(day));

  const pick = (day: Ymd) => {
    if (outOfRange(day)) return;
    setFocus(day);
    commit(day);
    if (!withTime) onDone();
  };

  const setTime = (nextHh: string, nextMm: string) => {
    setHh(nextHh);
    setMm(nextMm);
    if (date) commit(date, normalizeTime(nextHh, nextMm));
  };

  // 键盘移动后把焦点带到新的日期上（首次打开由 Popup 的初始焦点处理）
  useEffect(() => {
    if (!moved.current) return;
    gridRef.current?.querySelector<HTMLElement>(`[data-day="${toKey(focus)}"]`)?.focus();
  }, [focus]);

  function onGridKey(event: KeyboardEvent<HTMLDivElement>) {
    const weekday = (new Date(focus.y, focus.m, focus.d).getDay() + 6) % 7;
    let next: Ymd;
    switch (event.key) {
      case 'ArrowLeft':
        next = shift(focus, -1);
        break;
      case 'ArrowRight':
        next = shift(focus, 1);
        break;
      case 'ArrowUp':
        next = shift(focus, -7);
        break;
      case 'ArrowDown':
        next = shift(focus, 7);
        break;
      case 'PageUp':
        next = shiftMonth(focus, event.shiftKey ? -12 : -1);
        break;
      case 'PageDown':
        next = shiftMonth(focus, event.shiftKey ? 12 : 1);
        break;
      case 'Home':
        next = shift(focus, -weekday);
        break;
      case 'End':
        next = shift(focus, 6 - weekday);
        break;
      default:
        return;
    }
    event.preventDefault();
    moved.current = true;
    setFocus(next);
  }

  const title = `${focus.y} 年 ${focus.m + 1} 月`;
  const navButton = 'size-7 [&_svg]:size-4';

  return (
    <div className="flex flex-col">
      <div className="flex items-center gap-1 px-2 pt-2">
        <button
          type="button"
          onClick={() => setView(view === 'days' ? 'months' : 'days')}
          aria-label={view === 'days' ? `${title}，切换到选择月份` : '返回日期'}
          className="flex h-7 pressable items-center rounded-control px-2 text-13 font-medium text-fg tnum outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
        >
          {view === 'days' ? title : `${focus.y} 年`}
        </button>
        <span className="flex-1" />
        <IconButton
          label={view === 'days' ? '上个月' : '上一年'}
          className={navButton}
          onClick={() => setFocus(shiftMonth(focus, view === 'days' ? -1 : -12))}
        >
          <HugeiconsIcon aria-hidden="true" icon={ChevronLeft} strokeWidth={1.75} />
        </IconButton>
        <IconButton
          label={view === 'days' ? '下个月' : '下一年'}
          className={navButton}
          onClick={() => setFocus(shiftMonth(focus, view === 'days' ? 1 : 12))}
        >
          <HugeiconsIcon aria-hidden="true" icon={ChevronRight} strokeWidth={1.75} />
        </IconButton>
      </div>

      {view === 'days' ? (
        <div className="px-2 pt-1.5 pb-2">
          <div className="grid grid-cols-7 text-center text-11 text-fg-4" aria-hidden="true">
            {weekdays.map((day) => (
              <span key={day} className="flex h-7 items-center justify-center">
                {day}
              </span>
            ))}
          </div>
          <div ref={gridRef} className="grid grid-cols-7 gap-y-0.5" onKeyDown={onGridKey}>
            {monthGrid(focus.y, focus.m).map((day) => {
              const key = toKey(day);
              const outside = day.m !== focus.m;
              const selected = date !== null && key === toKey(date);
              const isToday = key === toKey(today);
              const disabled = outOfRange(day);
              return (
                <button
                  key={key}
                  type="button"
                  data-day={key}
                  tabIndex={key === toKey(focus) ? 0 : -1}
                  disabled={disabled}
                  aria-pressed={selected}
                  aria-current={isToday ? 'date' : undefined}
                  aria-label={`${day.y} 年 ${day.m + 1} 月 ${day.d} 日${isToday ? '（今天）' : ''}`}
                  onClick={() => pick(day)}
                  className={cn(
                    'relative mx-auto flex size-8 pressable items-center justify-center rounded-control text-13 tnum outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)] disabled:pointer-events-none disabled:opacity-35',
                    selected
                      ? 'bg-accent font-medium text-on-accent'
                      : cn(
                          'hover:bg-hover',
                          outside ? 'text-fg-4' : 'text-fg',
                          isToday && 'font-medium text-accent-text',
                        ),
                  )}
                >
                  {day.d}
                  {isToday && !selected && (
                    <span aria-hidden="true" className="absolute bottom-1 size-1 rounded-full bg-accent" />
                  )}
                </button>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-3 gap-1 p-2">
          {months.map((month) => {
            const on = month === focus.m;
            return (
              <button
                key={month}
                type="button"
                aria-pressed={on}
                onClick={() => {
                  setFocus({ y: focus.y, m: month, d: Math.min(focus.d, daysIn(focus.y, month)) });
                  setView('days');
                }}
                className={cn(
                  'flex h-10 pressable items-center justify-center rounded-control text-13 tnum outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]',
                  on ? 'bg-accent font-medium text-on-accent' : 'text-fg hover:bg-hover',
                )}
              >
                {month + 1} 月
              </button>
            );
          })}
        </div>
      )}

      {withTime && (
        <div className="flex flex-col gap-2 px-3 py-2.5 shadow-[inset_0_1px_0_var(--line-subtle)]">
          <div className="flex items-center gap-2 text-12 text-fg-3">
            <span>时间</span>
            <TimeInput label="小时" value={hh} max={23} onChange={(next) => setTime(next, mm)} />
            <span className="text-fg-4">:</span>
            <TimeInput label="分钟" value={mm} max={59} onChange={(next) => setTime(hh, next)} />
            {!date && <span className="ml-auto text-11 text-fg-4">先选择日期</span>}
          </div>
          <div className="flex flex-wrap gap-1">
            {timePresets.map((preset) => {
              const on = date !== null && normalizeTime(hh, mm) === preset;
              return (
                <button
                  key={preset}
                  type="button"
                  aria-pressed={on}
                  onClick={() => setTime(preset.slice(0, 2), preset.slice(3, 5))}
                  className={cn(
                    'inline-flex h-6 pressable items-center rounded-pill px-2 text-11 tnum outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]',
                    on
                      ? 'bg-selected text-fg shadow-[inset_0_0_0_1px_var(--line-strong)]'
                      : 'text-fg-3 shadow-[inset_0_0_0_1px_var(--line-subtle)] hover:text-fg-2',
                  )}
                >
                  {preset}
                </button>
              );
            })}
          </div>
        </div>
      )}

      <div className="flex items-center gap-1 px-2 py-2 shadow-[inset_0_1px_0_var(--line-subtle)]">
        <Button
          variant="ghost"
          size="xs"
          onClick={() => {
            if (withTime) {
              const now = new Date();
              const nextTime = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
              setHh(nextTime.slice(0, 2));
              setMm(nextTime.slice(3, 5));
              setFocus(today);
              commit(today, nextTime);
            } else pick(today);
          }}
        >
          {withTime ? '现在' : '今天'}
        </Button>
        {clearable && value && (
          <Button
            variant="ghost"
            size="xs"
            className="text-fg-3"
            onClick={() => {
              onChange('');
              onDone();
            }}
          >
            清除
          </Button>
        )}
        {withTime && (
          <Button variant="primary" size="xs" className="ml-auto" onClick={onDone}>
            完成
          </Button>
        )}
      </div>
    </div>
  );
}

/** 两位数的时 / 分输入：↑ ↓ 逐一调整，失焦时补零并限制范围。 */
function TimeInput({
  label,
  value,
  max,
  onChange,
}: {
  label: string;
  value: string;
  max: number;
  onChange: (value: string) => void;
}) {
  const clamp = (next: number) => pad(((next % (max + 1)) + max + 1) % (max + 1));
  return (
    <input
      aria-label={label}
      inputMode="numeric"
      maxLength={2}
      value={value}
      onChange={(event) => onChange(event.target.value.replace(/\D/g, ''))}
      onBlur={() => onChange(pad(Math.min(max, Number.parseInt(value, 10) || 0)))}
      onFocus={(event) => event.currentTarget.select()}
      onKeyDown={(event) => {
        if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
        event.preventDefault();
        onChange(clamp((Number.parseInt(value, 10) || 0) + (event.key === 'ArrowUp' ? 1 : -1)));
      }}
      className={cn(fieldClass, 'h-7 w-10 px-0 text-center text-13 tnum')}
    />
  );
}
