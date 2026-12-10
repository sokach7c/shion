import { Tabs as BaseTabs } from '@base-ui/react/tabs';
import type { ComponentPropsWithRef } from 'react';
import { cn } from '@/lib/utils';

type WithClass<T> = Omit<T, 'className'> & { className?: string };

/** Tab set; `value` / `onValueChange` control the selected panel. */
export function Tabs({ className, ...rest }: WithClass<ComponentPropsWithRef<typeof BaseTabs.Root>>) {
  return <BaseTabs.Root className={cn('flex min-h-0 flex-col', className)} {...rest} />;
}

/** Compact segmented tab strip with a sliding indicator. */
export function TabsList({ className, children, ...rest }: WithClass<ComponentPropsWithRef<typeof BaseTabs.List>>) {
  return (
    <BaseTabs.List
      className={cn(
        'relative isolate inline-flex h-7 w-max shrink-0 items-center rounded-control bg-inset p-0.5 shadow-[inset_0_0_0_1px_var(--line-subtle)]',
        className,
      )}
      {...rest}
    >
      {children}
      <BaseTabs.Indicator className="absolute top-0.5 left-0 -z-10 h-6 w-[var(--active-tab-width)] translate-x-[var(--active-tab-left)] rounded-pill bg-raised shadow-[0_0_0_1px_var(--line),0_1px_2px_rgb(0_0_0/0.12)] transition-[translate,width] duration-200 ease-[var(--ease-out)]" />
    </BaseTabs.List>
  );
}

export function TabsTrigger({ className, ...rest }: WithClass<ComponentPropsWithRef<typeof BaseTabs.Tab>>) {
  return (
    <BaseTabs.Tab
      className={cn(
        'inline-flex h-6 items-center justify-center gap-1.5 rounded-pill px-2.5 text-12 font-medium whitespace-nowrap text-fg-3 transition-colors duration-150 outline-none hover:text-fg-2 focus-visible:outline-2 focus-visible:outline-[var(--focus)] data-active:text-fg [&_svg]:size-3.5',
        className,
      )}
      {...rest}
    />
  );
}

export function TabsContent({ className, ...rest }: WithClass<ComponentPropsWithRef<typeof BaseTabs.Panel>>) {
  return <BaseTabs.Panel className={cn('min-h-0 outline-none', className)} {...rest} />;
}
