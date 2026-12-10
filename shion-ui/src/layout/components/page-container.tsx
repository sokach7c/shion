import { type CSSProperties, type ReactNode, type RefObject, useRef } from 'react';
import { useScrolled } from '@/hooks/use-scrolled';
import { type Crumb, Topbar, type TopbarActions } from '@/layout/components/topbar';
import { cn } from '@/lib/utils';

export interface PageContainerProps {
  /** Topbar breadcrumb trail. */
  crumbs: Crumb[];
  /** Render slot: page actions (buttons) in the Topbar, before the global tools. */
  actions?: TopbarActions;

  /** Page heading, rendered as the page's `<h1>`. */
  title?: ReactNode;
  /** Slot: one-line summary under the heading (counts, purpose). */
  description?: ReactNode;
  /** Slot: right side of the heading row for short live status. */
  extra?: ReactNode;
  /** Slot: replaces the whole heading block. Pass `false` to render no heading. */
  header?: ReactNode;
  /** Slot: full-width strip under the heading, e.g. `ViewTabs`. */
  tabs?: ReactNode;
  children?: ReactNode;

  /**
   * `full` lets the body run edge to edge (tables, toolbars bring their own gutters);
   * `contained` centers everything in a padded column capped at `maxWidth`.
   */
  layout?: 'full' | 'contained';
  /** Column cap for `contained` layout, in px. */
  maxWidth?: number;
  /**
   * When true (default) the container owns vertical scrolling and the topbar hairline
   * follows it. Set false when the body manages its own scroll areas.
   */
  scroll?: boolean;
  /** Ref to the scroll port, for pages that need to scroll programmatically. */
  scrollRef?: RefObject<HTMLDivElement | null>;

  className?: string;
  headerClassName?: string;
  bodyClassName?: string;
}

/** Slots treat `undefined`, `null` and `false` (from `cond && node`) as empty. */
function filled(node: ReactNode) {
  return node !== undefined && node !== null && node !== false;
}

/**
 * Page heading (title, one-line description, short live status on the right). Used by
 * `PageContainer` and by full-bleed views that render their own `Topbar`.
 */
export function PageHeader({
  title,
  description,
  extra,
  className,
}: {
  title?: ReactNode;
  description?: ReactNode;
  /** Short live status on the right of the heading row. */
  extra?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn('flex flex-wrap items-end justify-between gap-x-6 gap-y-3 px-6 pt-4 pb-4 max-md:px-3', className)}
    >
      <div className="min-w-0 flex-1 basis-80">
        {filled(title) && <h1 className="text-28 font-medium text-fg">{title}</h1>}
        {filled(description) && <div className="mt-1 text-14 [text-wrap:pretty] text-fg-2">{description}</div>}
      </div>
      {filled(extra) && <div className="flex min-w-0 items-center gap-2 pb-0.5 text-13 text-fg-3">{extra}</div>}
    </div>
  );
}

/**
 * Page frame: topbar + heading (title, description, extra) + optional tabs + body,
 * following the Crew page header.
 */
export function PageContainer({
  crumbs,
  actions,
  title,
  description,
  extra,
  header,
  tabs,
  children,
  layout = 'full',
  maxWidth = 1600,
  scroll = true,
  scrollRef,
  className,
  headerClassName,
  bodyClassName,
}: PageContainerProps) {
  const ownRef = useRef<HTMLDivElement>(null);
  const ref = scrollRef ?? ownRef;
  const { y: scrolled } = useScrolled(ref);
  const contained = layout === 'contained';
  const columnStyle: CSSProperties | undefined = contained ? { maxWidth } : undefined;

  const heading =
    header !== undefined ? (
      header
    ) : filled(title) || filled(description) || filled(extra) ? (
      <PageHeader
        title={title}
        description={description}
        extra={extra}
        className={cn(contained && 'px-0 max-md:px-0', headerClassName)}
      />
    ) : null;

  const column = (
    <div
      className={cn(
        '@container relative mx-auto flex w-full flex-col',
        scroll ? 'min-h-full' : 'min-h-0 flex-1',
        contained && 'px-6 pb-8',
        className,
      )}
      style={columnStyle}
    >
      {heading}
      {tabs}
      <div className={cn('relative flex min-h-0 flex-1 flex-col', bodyClassName)}>{children}</div>
    </div>
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      <Topbar crumbs={crumbs} scrolled={scroll && scrolled} actions={actions} />
      {scroll ? (
        <div ref={ref} className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto">
          {column}
        </div>
      ) : (
        <div ref={ref} className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {column}
        </div>
      )}
    </div>
  );
}
