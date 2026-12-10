import { ChevronRightIcon as ChevronRight, PanelLeftIcon as PanelLeft } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { ThemeToggle } from '@/components/motion/theme-toggle';
import { IconButton } from '@/components/ui/button';
import { NotificationMenu, topbarToolClass } from '@/layout/components/inbox-menu';
import { cn } from '@/lib/utils';
import { useLayoutActions } from '@/stores/layout';

export interface Crumb {
  label: string;
  href?: string;
}

/** Render slot for page actions in the Topbar; called on every Topbar render. */
export type TopbarActions = () => ReactNode;

interface TopbarProps {
  crumbs: Crumb[];
  scrolled?: boolean;
  /** Render slot: page-specific actions, placed right of the breadcrumb before the global tools. */
  actions?: TopbarActions;
}

/**
 * Global header: navigation toggle and breadcrumb on the left; page actions from the
 * `actions` render slot, then the global tools (notifications, theme) on the right.
 */
export function Topbar({ crumbs, scrolled = false, actions }: TopbarProps) {
  const { openNav } = useLayoutActions();
  const pageActions = actions?.();
  const hasActions = pageActions !== undefined && pageActions !== null && pageActions !== false;

  return (
    <header
      data-scrolled={scrolled}
      className="relative z-10 h-[var(--topbar-h)] shrink-0 after:pointer-events-none after:absolute after:inset-x-0 after:bottom-0 after:h-px after:bg-line-subtle after:opacity-0 after:transition-opacity after:duration-150 data-[scrolled=true]:after:opacity-100"
    >
      <div className="mx-auto flex h-full w-full items-center gap-3 px-6">
        <IconButton label="Open navigation" className="-ml-1.5 lg:hidden" onClick={openNav}>
          <HugeiconsIcon aria-hidden="true" icon={PanelLeft} strokeWidth={1.5} />
        </IconButton>

        <nav aria-label="Breadcrumb" className="min-w-0 flex-1">
          <ol className="flex min-w-0 items-center gap-1.5 text-13">
            {crumbs.map((c, i) => {
              const last = i === crumbs.length - 1;
              return (
                // biome-ignore lint/suspicious/noArrayIndexKey: 面包屑按位置渲染，可能出现同名层级
                <li key={i} className={cn('flex min-w-0 items-center gap-1.5', last ? 'shrink' : 'shrink-0')}>
                  {i > 0 && (
                    <HugeiconsIcon
                      aria-hidden="true"
                      icon={ChevronRight}
                      className="size-3.5 shrink-0 text-fg-4"
                      strokeWidth={1.75}
                    />
                  )}
                  {last ? (
                    <span aria-current="page" className="flex min-w-0 items-center gap-1.5 font-medium text-fg">
                      <span className="truncate">{c.label}</span>
                    </span>
                  ) : c.href ? (
                    <Link
                      to={c.href}
                      className="flex min-w-0 items-center gap-1.5 rounded-xs text-fg-3 transition-colors hover:text-fg"
                    >
                      <span className="truncate">{c.label}</span>
                    </Link>
                  ) : (
                    <span className="flex min-w-0 items-center gap-1.5 text-fg-3">
                      <span className="truncate">{c.label}</span>
                    </span>
                  )}
                </li>
              );
            })}
          </ol>
        </nav>

        {hasActions && <div className="flex shrink-0 items-center gap-1.5">{pageActions}</div>}

        <div className="flex shrink-0 items-center gap-1">
          {hasActions && <span aria-hidden="true" className="mr-1.5 h-4 w-px bg-line" />}
          <NotificationMenu />
          <ThemeToggle variant="circle" className={topbarToolClass} iconClassName="size-4" />
        </div>
      </div>
    </header>
  );
}
