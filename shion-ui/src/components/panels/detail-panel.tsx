import { ChevronDownIcon as ChevronDown, ChevronUpIcon as ChevronUp, XIcon as X } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import type { ComponentProps, ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { IconButton } from '@/components/ui/button';
import { Kbd } from '@/components/ui/kbd';
import { type Tint, tintClasses } from '@/constants/tint';
import { cn } from '@/lib/utils';

/**
 * Record detail panel: floats over the right edge of the app (sheet layer, below dialogs),
 * non-modal so the table behind stays clickable. J / K step through rows, Esc closes
 * (see `useDetailPanel`).
 */
export function DetailPanel({
  label,
  index,
  total,
  onPrev,
  onNext,
  onClose,
  actions,
  footer,
  children,
}: {
  label: string;
  index: number;
  total: number;
  onPrev: () => void;
  onNext: () => void;
  onClose: () => void;
  /** Extra actions in the top bar. */
  actions?: ReactNode;
  /** Primary actions on the right of the bottom bar. */
  footer?: ReactNode;
  children: ReactNode;
}) {
  return createPortal(
    <aside
      aria-label={label}
      className="sheet-in fixed inset-y-0 right-0 z-40 flex w-full flex-col overflow-hidden bg-overlay shadow-modal sm:inset-y-2 sm:right-2 sm:w-[480px] sm:rounded-card"
    >
      <div className="flex h-12 shrink-0 items-center gap-1 px-3 shadow-[inset_0_-1px_0_var(--line-subtle)]">
        <IconButton label="上一条" title="上一条 (K)" onClick={onPrev} disabled={index === 0 || !total}>
          <HugeiconsIcon aria-hidden="true" icon={ChevronUp} strokeWidth={1.5} />
        </IconButton>
        <IconButton label="下一条" title="下一条 (J)" onClick={onNext} disabled={index >= total - 1}>
          <HugeiconsIcon aria-hidden="true" icon={ChevronDown} strokeWidth={1.5} />
        </IconButton>
        <span className="ml-1 text-13 text-fg-3 tnum">
          {index < 0 ? '—' : index + 1} / {total}
        </span>
        <div className="ml-auto flex items-center gap-1">
          {actions}
          <IconButton label="关闭详情" title="关闭 (Esc)" onClick={onClose}>
            <HugeiconsIcon aria-hidden="true" icon={X} strokeWidth={1.5} />
          </IconButton>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">{children}</div>

      <div className="flex h-14 shrink-0 items-center gap-1.5 bg-inset/60 px-6 text-12 text-fg-3 shadow-[inset_0_1px_0_var(--line-subtle)] max-sm:px-4">
        <span className="flex items-center gap-1.5 max-sm:hidden">
          <Kbd variant="flat">J</Kbd>
          <Kbd variant="flat">K</Kbd>
          <span className="mr-2">切换</span>
          <Kbd variant="flat">Esc</Kbd>
          <span>关闭</span>
        </span>
        <div className="ml-auto flex items-center gap-2">{footer}</div>
      </div>
    </aside>,
    document.body,
  );
}

/** Panel title: mark, name and subtitle, with badges below. */
export function DetailHeader({
  mark,
  title,
  subtitle,
  badges,
}: {
  mark?: ReactNode;
  title: string;
  subtitle?: ReactNode;
  badges?: ReactNode;
}) {
  return (
    <header className="flex flex-col gap-3 px-6 pt-6 pb-5 max-sm:px-4">
      <div className="flex items-center gap-3.5">
        {mark}
        <div className="flex min-w-0 flex-col gap-1">
          <h2 className="truncate text-20 font-medium tracking-tight text-balance text-fg" title={title}>
            {title}
          </h2>
          {subtitle && <p className="flex min-w-0 items-center gap-1.5 text-13 text-fg-2">{subtitle}</p>}
        </div>
      </div>
      {badges && <div className="flex flex-wrap items-center gap-1.5">{badges}</div>}
    </header>
  );
}

/** Field list: fixed-width labels on the left, one-line values on the right. */
export function DetailFields({ className, ...props }: ComponentProps<'dl'>) {
  return (
    <dl
      className={cn(
        'grid grid-cols-[112px_minmax(0,1fr)] items-start gap-x-4 gap-y-1 px-6 pb-6 text-13 max-sm:px-4',
        className,
      )}
      {...props}
    />
  );
}

export function DetailField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="flex min-h-8 items-center text-fg-3">{label}</dt>
      <dd className="flex min-h-8 min-w-0 items-center text-fg">{children}</dd>
    </>
  );
}

export function DetailSection({
  title,
  count,
  action,
  children,
}: {
  title: string;
  count?: number;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-3 border-t border-line-subtle px-6 py-5 max-sm:px-4">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-13 text-fg-3">
          {title}
          {count !== undefined && <span className="ml-2 tnum">{count}</span>}
        </h3>
        {action}
      </div>
      {children}
    </section>
  );
}

/** Large tinted mark for the panel header (record type or name initials). */
export function DetailMark({ initials, tint }: { initials: string; tint: Tint }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'flex size-11 shrink-0 items-center justify-center rounded-card text-14 font-semibold',
        tintClasses[tint].soft,
        tintClasses[tint].text,
      )}
    >
      {initials}
    </span>
  );
}
