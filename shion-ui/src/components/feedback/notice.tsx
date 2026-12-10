import {
  AlertCircleIcon as CircleAlert,
  CheckmarkCircle02Icon as CircleCheck,
  InfoIcon as Info,
  TriangleAlertIcon as TriangleAlert,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon, type IconSvgElement } from '@hugeicons/react';
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

const noticeTone = {
  info: {
    icon: Info,
    className: 'bg-inset/60 text-fg-2 shadow-[inset_0_0_0_1px_var(--line-subtle)]',
    iconClass: 'text-fg-3',
  },
  warn: {
    icon: TriangleAlert,
    className: 'bg-amber/10 text-fg-2 shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--data-amber)_22%,transparent)]',
    iconClass: 'text-amber',
  },
  error: { icon: CircleAlert, className: 'bg-rose-soft text-rose', iconClass: 'text-rose' },
  success: {
    icon: CircleCheck,
    className: 'bg-teal/10 text-fg-2 shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--data-teal)_22%,transparent)]',
    iconClass: 'text-teal',
  },
} as const;

type NoticeTone = keyof typeof noticeTone;

/**
 * Inline callout for consequences, warnings and errors (page banners, sections, dialogs).
 * `error` is announced as an alert; trailing `action` holds a link or a small button.
 */
export function Notice({
  tone = 'info',
  title,
  icon,
  children,
  action,
  className,
}: {
  tone?: NoticeTone;
  title?: ReactNode;
  /** Overrides the tone's default icon. */
  icon?: IconSvgElement;
  children?: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  const style = noticeTone[tone];
  return (
    <div
      role={tone === 'error' ? 'alert' : undefined}
      className={cn(
        'flex min-w-0 shrink-0 items-start gap-2.5 rounded-control px-3 py-2.5 text-12',
        style.className,
        className,
      )}
    >
      <HugeiconsIcon
        icon={icon ?? style.icon}
        className={cn('mt-px size-3.5 shrink-0', style.iconClass)}
        strokeWidth={1.75}
        aria-hidden="true"
      />
      <div className="min-w-0 flex-1 text-pretty break-words">
        {title && <p className="font-medium text-fg">{title}</p>}
        {children && <div className={cn(title && 'mt-0.5', tone !== 'error' && 'text-fg-3')}>{children}</div>}
      </div>
      {action && <div className="-my-0.5 flex shrink-0 items-center gap-2">{action}</div>}
    </div>
  );
}

type EmptyTone = 'neutral' | 'danger';

const emptyTone = {
  neutral: {
    glyph: 'text-fg-2',
    glow: 'bg-fg opacity-[0.06]',
    mark: 'bg-accent shadow-[0_0_0_3px_var(--accent-soft)]',
  },
  danger: {
    glyph: 'text-rose',
    glow: 'bg-rose opacity-[0.16]',
    mark: 'bg-rose shadow-[0_0_0_3px_var(--data-rose-soft)]',
  },
} as const;

/**
 * Icon emblem of an empty state: a raised tile inside two hairline rings that fade towards the
 * bottom, a soft tinted glow behind it and a small accent mark riding the outer ring. Decorative.
 */
function EmptyEmblem({ icon, tone, size }: { icon: IconSvgElement; tone: EmptyTone; size: 'sm' | 'md' }) {
  const style = emptyTone[tone];
  const md = size === 'md';
  return (
    <span
      aria-hidden="true"
      className={cn(
        'relative flex shrink-0 items-center justify-center',
        md ? '-my-3 size-[104px]' : '-my-2 size-[72px]',
      )}
    >
      <span className={cn('absolute inset-[18%] rounded-full blur-xl', style.glow)} />
      <span className="absolute inset-0 rounded-full [mask-image:linear-gradient(to_bottom,#000_30%,transparent_90%)] shadow-[inset_0_0_0_1px_var(--line-subtle)]" />
      <span
        className={cn(
          'absolute rounded-full [mask-image:linear-gradient(to_bottom,#000_40%,transparent_95%)] shadow-[inset_0_0_0_1px_var(--line)]',
          md ? 'inset-[17px]' : 'inset-[11px]',
        )}
      />
      {/* Mark on the outer ring at roughly one o'clock. */}
      <span
        className={cn(
          'absolute rounded-full',
          md ? 'top-[4px] right-[23px] size-1.5' : 'top-[3px] right-[16px] size-1',
          style.mark,
        )}
      />
      <span
        className={cn(
          'relative flex items-center justify-center bg-linear-to-b from-raised to-inset shadow-[inset_0_1px_0_var(--glass-highlight),0_0_0_1px_var(--line),0_8px_20px_-10px_rgb(0_0_0/0.35)]',
          md ? 'size-11 rounded-[13px]' : 'size-9 rounded-[11px]',
          style.glyph,
        )}
      >
        <HugeiconsIcon icon={icon} className={md ? 'size-5' : 'size-4'} strokeWidth={1.6} />
      </span>
    </span>
  );
}

/**
 * Empty list, no filter results or failure placeholder: an icon emblem, title, one-line
 * description, extra content and actions. Framed (default) sits on a soft inset card with a
 * fading dot grid; `framed={false}` drops the card for use inside an existing panel or table.
 * `size="sm"` tightens everything for inline lists; `tone="danger"` tints the emblem for
 * load failures.
 */
export function EmptyState({
  icon,
  title,
  description,
  children,
  action,
  framed = true,
  size = 'md',
  tone = 'neutral',
  className,
}: {
  icon?: IconSvgElement;
  title?: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
  framed?: boolean;
  size?: 'sm' | 'md';
  tone?: EmptyTone;
  className?: string;
}) {
  const md = size === 'md';
  return (
    <div
      role={tone === 'danger' ? 'alert' : undefined}
      className={cn(
        'relative isolate flex rise-in flex-col items-center justify-center overflow-hidden px-6 text-center',
        md ? 'gap-4 py-12' : 'gap-3 py-7',
        framed && 'rounded-card bg-inset/50 shadow-[inset_0_0_0_1px_var(--line-subtle)]',
        className,
      )}
    >
      {framed && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 -z-10 bg-[radial-gradient(var(--line-strong)_1px,transparent_1.2px)] [mask-image:radial-gradient(ellipse_50%_70%_at_50%_42%,#000_10%,transparent_75%)] [background-size:14px_14px] opacity-70"
        />
      )}
      {icon && <EmptyEmblem icon={icon} tone={tone} size={size} />}
      {(title || description) && (
        <div className={cn('flex flex-col', md ? 'max-w-sm gap-1.5' : 'max-w-xs gap-1')}>
          {title && <p className={cn('font-medium text-balance text-fg', md ? 'text-14' : 'text-13')}>{title}</p>}
          {description && (
            <p className={cn('text-pretty break-words', md ? 'text-13 text-fg-3' : 'text-12 text-fg-3')}>
              {description}
            </p>
          )}
        </div>
      )}
      {children}
      {action && <div className={cn('flex flex-wrap items-center justify-center gap-2', md && 'mt-1')}>{action}</div>}
    </div>
  );
}

/**
 * Dashed "add" tile or button (new plan, new template, add relay group, add source). The one card
 * style that keeps a real dashed `border`; everything else is outlined with inset rings.
 */
export const addTileClass =
  'border border-dashed border-line bg-transparent text-fg-3 shadow-none transition-colors hover:border-line-strong hover:bg-hover hover:text-fg';
