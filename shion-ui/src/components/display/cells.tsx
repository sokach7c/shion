import { HugeiconsIcon, type IconSvgElement } from '@hugeicons/react';

import type { ReactNode } from 'react';
import { type Tint, tintClasses } from '@/constants/tint';
import { cn } from '@/lib/utils';
import { formatDateTime, relativeTime } from '@/utils/format';

/**
 * Cell contents for management tables (People / 用户管理 baseline): one line,
 * truncating, tabular numbers. Pages compose these instead of styling cells.
 */

export function Dash() {
  return <span className="text-fg-4">—</span>;
}

/** Name column: primary label, optional badge and an inline secondary note. */
export function PrimaryCell({ title, subtitle, badge }: { title: string; subtitle?: ReactNode; badge?: ReactNode }) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <span className="truncate font-medium text-fg" title={title}>
        {title}
      </span>
      {badge}
      {subtitle && (
        <span
          className="min-w-0 truncate font-normal text-fg-3"
          title={typeof subtitle === 'string' ? subtitle : undefined}
        >
          {subtitle}
        </span>
      )}
    </span>
  );
}

/** Tag: neutral outline by default, tinted soft fill with a tint. */
export function Tag({
  tint,
  icon: Icon,
  mono,
  title,
  className,
  children,
}: {
  tint?: Tint | null;
  icon?: IconSvgElement;
  mono?: boolean;
  title?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <span
      title={title}
      className={cn(
        'inline-flex h-[18px] max-w-full min-w-0 shrink-0 items-center gap-1 rounded-pill px-1.5 text-11 font-medium whitespace-nowrap',
        tint ? cn(tintClasses[tint].soft, tintClasses[tint].text) : 'text-fg-2 shadow-[inset_0_0_0_1px_var(--line)]',
        mono && 'font-mono',
        className,
      )}
    >
      {Icon && <HugeiconsIcon icon={Icon} className="size-3 shrink-0" strokeWidth={2} aria-hidden="true" />}
      <span className="truncate">{children}</span>
    </span>
  );
}

/** Status: dot + label. `hollow` for not started / paused, `pulse` for in progress. */
export function StatusDot({
  tint,
  label,
  hollow,
  pulse,
  detail,
}: {
  tint?: Tint | null;
  label: string;
  hollow?: boolean;
  pulse?: boolean;
  detail?: ReactNode;
}) {
  const fill = tint ? tintClasses[tint].fill : 'bg-fg-4';
  return (
    <span className={cn('flex min-w-0 items-center gap-2 text-13', tint ? tintClasses[tint].text : 'text-fg-2')}>
      {hollow ? (
        <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full shadow-[inset_0_0_0_1.5px_var(--fg-4)]" />
      ) : (
        <span className="relative flex size-1.5 shrink-0" aria-hidden="true">
          {pulse && (
            <span
              className={cn('absolute inset-0 animate-ping rounded-full opacity-60 motion-reduce:animate-none', fill)}
            />
          )}
          <span className={cn('size-1.5 rounded-full', fill)} />
        </span>
      )}
      <span className="truncate">{label}</span>
      {detail && <span className="shrink-0 tnum">{detail}</span>}
    </span>
  );
}

/** Progress bar for a 0–1 ratio with a label; `null` shows a dash. */
export function Meter({
  ratio,
  tint,
  label,
  title,
  width = 'w-14',
}: {
  ratio: number | null;
  tint: Tint | null;
  label: ReactNode;
  title?: string;
  width?: string;
}) {
  if (ratio === null) return <Dash />;
  const value = Math.max(0, Math.min(1, ratio));
  return (
    <span className="flex min-w-0 items-center gap-2" title={title}>
      <span aria-hidden="true" className={cn('relative h-1.5 shrink-0 overflow-hidden rounded-full bg-track', width)}>
        <span
          className={cn('absolute inset-y-0 left-0 rounded-full', tint ? tintClasses[tint].fill : 'bg-fg-3')}
          style={{ width: `${Math.max(value * 100, value > 0 ? 6 : 0)}%` }}
        />
      </span>
      <span className="truncate text-12 text-fg-2 tnum">{label}</span>
    </span>
  );
}

/** Relative time with the full timestamp on hover; optional icon and tint (e.g. overdue). */
export function TimeCell({
  value,
  empty,
  icon: Icon,
  tint,
}: {
  value: string | null;
  empty?: ReactNode;
  icon?: IconSvgElement;
  tint?: Tint | null;
}) {
  if (!value) return empty ? <span className="truncate text-12 text-fg-3">{empty}</span> : <Dash />;
  return (
    <span
      title={formatDateTime(value)}
      className={cn('flex min-w-0 items-center gap-1.5 tnum', tint ? tintClasses[tint].text : 'text-fg-2')}
    >
      {Icon && (
        <HugeiconsIcon
          icon={Icon}
          className={cn('size-3.5 shrink-0', !tint && 'text-fg-3')}
          strokeWidth={1.75}
          aria-hidden="true"
        />
      )}
      <span className="truncate">{relativeTime(value)}</span>
    </span>
  );
}

/** Icon + text, e.g. a source or channel. */
export function IconText({
  icon: Icon,
  tint,
  title,
  dashed,
  muted,
  detail,
  children,
}: {
  icon: IconSvgElement;
  tint?: Tint | null;
  title?: string;
  dashed?: boolean;
  muted?: boolean;
  detail?: ReactNode;
  children: ReactNode;
}) {
  return (
    <span className="flex min-w-0 items-center gap-2" title={title}>
      <HugeiconsIcon
        icon={Icon}
        aria-hidden="true"
        strokeWidth={1.75}
        className={cn('size-3.5 shrink-0', tint ? tintClasses[tint].text : 'text-fg-3')}
      />
      <span
        className={cn(
          'truncate',
          muted ? 'text-fg-3' : 'text-fg-2',
          dashed && 'underline decoration-fg-4 decoration-dashed underline-offset-4',
        )}
      >
        {children}
      </span>
      {detail && <span className="shrink-0 text-12 text-fg-3 tnum">{detail}</span>}
    </span>
  );
}

/** Four-step signal strength glyph (inherits the text color). */
export function SignalBars({ level, className }: { level: number; className?: string }) {
  return (
    <span aria-hidden="true" className={cn('inline-flex h-2.5 items-end gap-px', className)}>
      {[1, 2, 3, 4].map((i) => (
        <span
          key={i}
          style={{ height: `${25 + i * 18.75}%` }}
          className={cn('w-[2px] rounded-[0.5px]', i <= level ? 'bg-current' : 'bg-current/25')}
        />
      ))}
    </span>
  );
}
