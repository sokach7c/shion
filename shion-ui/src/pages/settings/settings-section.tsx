import { RotateCwIcon as RotateCw } from '@hugeicons/core-free-icons';
import { HugeiconsIcon, type IconSvgElement } from '@hugeicons/react';
import type { FormEvent, ReactNode } from 'react';
import { LoadingBlock } from '@/components/feedback/loading';
import { Button } from '@/components/ui/button';
import { Kbd } from '@/components/ui/kbd';
import { cn } from '@/lib/utils';

/** Settings card: icon + heading row, body, and an optional save footer. */
export function SettingsSection({
  id,
  icon: Icon,
  title,
  description,
  status,
  children,
  footer,
  onSubmit,
}: {
  id: string;
  icon: IconSvgElement;
  title: string;
  description: ReactNode;
  /** Short state on the right of the heading (online, configured…). */
  status?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  /** Wraps the body in a form; ⌘/Ctrl + Enter submits. */
  onSubmit?: (event: FormEvent<HTMLFormElement>) => void;
}) {
  const body = (
    <>
      <div className="flex flex-col gap-5 px-5 pt-1 pb-5">{children}</div>
      {footer}
    </>
  );
  return (
    <section
      id={id}
      aria-labelledby={`${id}-title`}
      data-settings-section
      className="scroll-mt-4 overflow-hidden rounded-card bg-raised shadow-[inset_0_0_0_1px_var(--line-subtle)]"
    >
      <header className="flex items-start gap-3 px-5 pt-4 pb-4">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-control bg-inset text-fg-2 shadow-[inset_0_0_0_1px_var(--line-subtle)]">
          <HugeiconsIcon icon={Icon} className="size-4" strokeWidth={1.5} aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 id={`${id}-title`} className="text-14 font-medium text-fg">
            {title}
          </h2>
          <p className="mt-0.5 text-12 text-pretty text-fg-3">{description}</p>
        </div>
        {status && <div className="flex shrink-0 items-center gap-2 pt-0.5 text-12 text-fg-3">{status}</div>}
      </header>
      {onSubmit ? (
        <form
          noValidate
          onSubmit={onSubmit}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              event.currentTarget.requestSubmit();
            }
          }}
        >
          {body}
        </form>
      ) : (
        body
      )}
    </section>
  );
}

/** Footer with dirty / error state on the left and reset + save on the right. */
export function SettingsFooter({
  dirty,
  pending,
  error,
  message,
  invalid = false,
  onReset,
}: {
  dirty: boolean;
  pending: boolean;
  error?: ReactNode;
  message?: ReactNode;
  /** Blocks saving while the draft has validation errors. */
  invalid?: boolean;
  onReset: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 bg-inset/60 px-5 py-3 shadow-[inset_0_1px_0_var(--line-subtle)]">
      <p className="min-w-0 flex-1 text-12 break-words text-fg-3" aria-live="polite">
        {error ? (
          <span className="text-rose">{error}</span>
        ) : dirty ? (
          '有未保存的修改。'
        ) : (
          (message ?? '已是最新设置。')
        )}
      </p>
      <div className="flex shrink-0 items-center gap-2">
        <Button type="button" variant="ghost" disabled={!dirty || pending} onClick={onReset}>
          还原
        </Button>
        <Button type="submit" variant="primary" disabled={!dirty || pending || invalid} aria-busy={pending}>
          {pending ? '保存中…' : '保存'}
          <Kbd variant="on-accent" className="ml-0.5 max-sm:hidden">
            ⌘↵
          </Kbd>
        </Button>
      </div>
    </div>
  );
}

/** Loading and error placeholder for a section whose settings are still being fetched. */
export function SettingsQueryState({
  pending,
  error,
  retrying,
  onRetry,
  rows = 3,
}: {
  pending: boolean;
  error: Error | null;
  retrying: boolean;
  onRetry: () => void;
  rows?: number;
}) {
  if (pending) return <LoadingBlock label="正在加载设置…" className={rows > 4 ? 'min-h-48' : 'min-h-32'} />;
  if (error)
    return (
      <div
        role="alert"
        className="flex flex-wrap items-center gap-3 rounded-control bg-rose-soft px-3 py-2.5 text-12 text-rose"
      >
        <span className="min-w-0 flex-1">设置加载失败：{error.message}</span>
        <Button variant="outline" size="xs" disabled={retrying} onClick={onRetry}>
          <HugeiconsIcon
            aria-hidden="true"
            icon={RotateCw}
            className={cn(retrying && 'animate-spin')}
            strokeWidth={1.75}
          />
          {retrying ? '重试中…' : '重试'}
        </Button>
      </div>
    );
  return null;
}

/** Small labelled field stack used inside settings sections. */
export function SettingsField({
  label,
  hint,
  htmlFor,
  children,
  className,
}: {
  label: string;
  hint?: ReactNode;
  htmlFor?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('flex min-w-0 flex-col gap-1.5', className)}>
      {htmlFor ? (
        <label htmlFor={htmlFor} className="text-12 font-medium text-fg-2">
          {label}
        </label>
      ) : (
        <span className="text-12 font-medium text-fg-2">{label}</span>
      )}
      {children}
      {hint && <p className="text-12 text-pretty text-fg-3">{hint}</p>}
    </div>
  );
}

export type SettingsTone = 'ok' | 'warn' | 'error' | 'idle' | 'busy';

const dotTone: Record<SettingsTone, string> = {
  ok: 'bg-teal',
  warn: 'bg-amber',
  error: 'bg-rose',
  idle: 'bg-fg-4',
  busy: 'bg-accent animate-pulse',
};

/** Dot + short label shown on the right of a section heading. */
export function SettingsStatus({ tone, title, children }: { tone: SettingsTone; title?: string; children: ReactNode }) {
  return (
    <span className="flex items-center gap-1.5 whitespace-nowrap" aria-live="polite" title={title}>
      <span aria-hidden="true" className={cn('size-1.5 shrink-0 rounded-full', dotTone[tone])} />
      {children}
    </span>
  );
}

/** Inset panel whose direct children are rows separated by hairlines. */
export function SettingsGroup({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div
      className={cn(
        'flex min-w-0 flex-col overflow-hidden rounded-control bg-inset/60 shadow-[inset_0_0_0_1px_var(--line-subtle)] [&>*+*]:border-t [&>*+*]:border-line-subtle',
        className,
      )}
    >
      {children}
    </div>
  );
}

/** Row inside a SettingsGroup: optional icon, title + description, trailing control and expandable body. */
export function SettingsRow({
  icon: Icon,
  title,
  titleId,
  description,
  trailing,
  children,
  className,
}: {
  icon?: IconSvgElement;
  title: ReactNode;
  /** Id on the title so a trailing control can use `aria-labelledby`. */
  titleId?: string;
  description?: ReactNode;
  trailing?: ReactNode;
  /** Extra content under the heading row (fields shown when the row is on). */
  children?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('flex min-w-0 flex-col gap-3 px-3.5 py-3', className)}>
      <div className="flex min-w-0 items-center gap-3">
        {Icon && (
          <span className="flex size-7 shrink-0 items-center justify-center rounded-control bg-raised text-fg-2 shadow-[inset_0_0_0_1px_var(--line-subtle)]">
            <HugeiconsIcon icon={Icon} className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
          </span>
        )}
        <div className="min-w-0 flex-1">
          <div id={titleId} className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-13 font-medium text-fg">
            {title}
          </div>
          {description && <p className="mt-0.5 text-12 text-pretty text-fg-3">{description}</p>}
        </div>
        {trailing && <div className="flex shrink-0 items-center gap-2">{trailing}</div>}
      </div>
      {children}
    </div>
  );
}
