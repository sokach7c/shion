import { Tabs } from '@base-ui/react/tabs';
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

interface ViewTab<T extends string> {
  id: T;
  label: string;
  count?: number;
}

interface ViewTabsProps<T extends string> {
  value: T;
  onChange: (value: T) => void;
  views: ViewTab<T>[];
  label: string;
  /** Right-aligned summary, hidden on narrow containers. */
  aside?: ReactNode;
}

/** Underlined tab strip for saved views above a table. Arrow keys move between tabs. */
export function ViewTabs<T extends string>({ value, onChange, views, label, aside }: ViewTabsProps<T>) {
  return (
    <Tabs.Root
      value={value}
      onValueChange={(next) => onChange(next as T)}
      className="flex h-10 items-stretch gap-4 px-6 shadow-[inset_0_-1px_0_var(--line-subtle)]"
    >
      <Tabs.List
        aria-label={label}
        className="relative flex h-10 [scrollbar-width:none] items-stretch gap-5 overflow-x-auto [&>*]:shrink-0 [&>*]:whitespace-nowrap"
      >
        {views.map((v) => {
          const active = value === v.id;
          return (
            <Tabs.Tab
              key={v.id}
              value={v.id}
              className={cn(
                'group relative inline-flex items-center gap-1.5 text-13 font-medium transition-colors duration-150 outline-none focus-visible:rounded-xs',
                'after:absolute after:inset-x-0 after:bottom-0 after:h-[2px] after:rounded-full after:transition-colors after:duration-150',
                active ? 'text-fg after:bg-fg' : 'text-fg-3 after:bg-transparent hover:text-fg-2',
              )}
            >
              <span>{v.label}</span>
              {v.count !== undefined && (
                <span className={cn('text-12 font-normal tnum', active ? 'text-fg-2' : 'text-fg-3')}>{v.count}</span>
              )}
            </Tabs.Tab>
          );
        })}
      </Tabs.List>
      {aside && (
        <p className="ml-auto hidden min-w-0 items-center gap-2 text-12 text-fg-3 @min-[820px]:flex">{aside}</p>
      )}
    </Tabs.Root>
  );
}
