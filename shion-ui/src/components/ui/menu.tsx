import { ContextMenu as BaseContextMenu } from '@base-ui/react/context-menu';
import { Menu as BaseMenu } from '@base-ui/react/menu';
import { ArrowRight01Icon, Tick02Icon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { type ComponentPropsWithRef, type ReactElement, type ReactNode, useEffect, useRef, useState } from 'react';
import { cn } from '@/lib/utils';
import { type Align, floatingCollision, floatingGap, floatingPadding, type Side } from './floating';

interface MenuItemSpec {
  id: string;
  label: ReactNode;
  icon?: ReactNode;
  trailing?: ReactNode;
  checked?: boolean;
  disabled?: boolean;
  onSelect?: () => void;
  /** Submenu items; the row becomes a flyout trigger. */
  children?: MenuItemSpec[];
}

export type MenuEntry = MenuItemSpec | { type: 'separator' } | { type: 'label'; label: ReactNode };

function isSeparator(e: MenuEntry): e is { type: 'separator' } {
  return 'type' in e && e.type === 'separator';
}
function isLabel(e: MenuEntry): e is { type: 'label'; label: ReactNode } {
  return 'type' in e && e.type === 'label';
}

interface MenuProps {
  trigger: ReactElement;
  entries: MenuEntry[];
  side?: Side;
  align?: Align;
  width?: number;
  header?: ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

const panelClass = 'popover-in rounded-card bg-overlay p-1 shadow-popover outline-none';

const itemClass = cn(
  'relative flex h-8 cursor-default items-center gap-2 rounded-pill px-2 text-13 text-fg outline-none select-none',
  'hover:bg-hover focus:bg-hover data-disabled:pointer-events-none data-disabled:opacity-45 data-highlighted:bg-hover data-popup-open:bg-hover',
  '[&>svg]:size-4 [&>svg]:text-fg-3',
);

const ITEM_SELECTOR = '[role^="menuitem"]:not([data-disabled])';

/**
 * Pointer-opened menus land focus on the first item, so it reads as highlighted
 * right away. Keyboard opens are already handled by Base UI's list navigation.
 */
function useFocusFirstItem(open: boolean, popupRef: React.RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    if (!open) return;
    let inner = 0;
    const outer = requestAnimationFrame(() => {
      inner = requestAnimationFrame(() => {
        const popup = popupRef.current;
        if (!popup) return;
        const active = document.activeElement;
        if (active && active !== popup && popup.contains(active)) return;
        popup.querySelector<HTMLElement>(ITEM_SELECTOR)?.focus();
      });
    });
    return () => {
      cancelAnimationFrame(outer);
      cancelAnimationFrame(inner);
    };
  }, [open, popupRef]);
}

function ItemBody({ item }: { item: MenuItemSpec }) {
  return (
    <>
      {item.icon}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate">{item.label}</span>
      </span>
      {item.trailing}
    </>
  );
}

function renderEntries(entries: MenuEntry[]) {
  return entries.map((entry, i) => {
    // biome-ignore lint/suspicious/noArrayIndexKey: separators have no identity of their own
    if (isSeparator(entry)) return <BaseMenu.Separator key={`sep-${i}`} className="-mx-1 my-1 h-px bg-line-subtle" />;
    if (isLabel(entry))
      return (
        // biome-ignore lint/suspicious/noArrayIndexKey: labels have no identity of their own
        <div key={`label-${i}`} className="px-2 pt-2 pb-1 text-11 font-medium text-fg-3">
          {entry.label}
        </div>
      );
    const item = entry;
    if (item.children?.length) return <SubMenu key={item.id} item={item} />;
    if (item.checked !== undefined)
      return (
        <BaseMenu.CheckboxItem
          key={item.id}
          checked={item.checked}
          disabled={item.disabled}
          closeOnClick
          onCheckedChange={() => item.onSelect?.()}
          className={cn(itemClass, 'pr-8')}
        >
          <ItemBody item={item} />
          {item.checked && (
            <span className="absolute right-2 inline-flex text-accent-text">
              <CheckSmall />
            </span>
          )}
        </BaseMenu.CheckboxItem>
      );
    return (
      <BaseMenu.Item key={item.id} disabled={item.disabled} onClick={() => item.onSelect?.()} className={itemClass}>
        <ItemBody item={item} />
      </BaseMenu.Item>
    );
  });
}

function SubMenu({ item }: { item: MenuItemSpec }) {
  const [open, setOpen] = useState(false);
  const popupRef = useRef<HTMLDivElement>(null);
  return (
    <BaseMenu.SubmenuRoot open={open} onOpenChange={setOpen}>
      <BaseMenu.SubmenuTrigger disabled={item.disabled} delay={0} className={itemClass}>
        <ItemBody item={item} />
        <ChevronRightSmall />
      </BaseMenu.SubmenuTrigger>
      <BaseMenu.Portal>
        <BaseMenu.Positioner
          className="z-[81] outline-none"
          sideOffset={floatingGap}
          alignOffset={-4}
          collisionPadding={floatingPadding}
        >
          <BaseMenu.Popup
            ref={popupRef}
            className={cn(panelClass, 'max-h-[var(--available-height)] overflow-y-auto overscroll-contain')}
          >
            <div style={{ width: 200 }}>{renderEntries(item.children ?? [])}</div>
          </BaseMenu.Popup>
        </BaseMenu.Positioner>
      </BaseMenu.Portal>
    </BaseMenu.SubmenuRoot>
  );
}

/**
 * Dropdown menu built on Base UI. The trigger element is rendered as-is and
 * receives `aria-haspopup`, `aria-expanded` and `data-popup-open`.
 */
export function Menu({
  trigger,
  entries,
  side = 'bottom',
  align = 'start',
  width = 224,
  header,
  open: openProp,
  onOpenChange,
}: MenuProps) {
  const [openState, setOpenState] = useState(false);
  const open = openProp ?? openState;
  const popupRef = useRef<HTMLDivElement>(null);
  useFocusFirstItem(open, popupRef);

  const setOpen = (next: boolean) => {
    setOpenState(next);
    onOpenChange?.(next);
  };

  return (
    <BaseMenu.Root open={open} onOpenChange={setOpen}>
      <BaseMenu.Trigger render={trigger} />
      <BaseMenu.Portal>
        <BaseMenu.Positioner
          className="z-[80] outline-none"
          side={side}
          align={align}
          sideOffset={floatingGap}
          collisionPadding={floatingPadding}
          collisionAvoidance={floatingCollision}
        >
          <BaseMenu.Popup ref={popupRef} className={cn(panelClass, 'min-w-48')}>
            <div style={{ width }}>
              {header}
              {renderEntries(entries)}
            </div>
          </BaseMenu.Popup>
        </BaseMenu.Positioner>
      </BaseMenu.Portal>
    </BaseMenu.Root>
  );
}

function CheckSmall() {
  return <HugeiconsIcon icon={Tick02Icon} size={16} strokeWidth={2} aria-hidden="true" />;
}

function ChevronRightSmall() {
  return (
    <HugeiconsIcon icon={ArrowRight01Icon} size={14} strokeWidth={1.75} aria-hidden="true" className="text-fg-3" />
  );
}

/* ---------------------------------------------------------------------------
 * Composable parts, for menus whose rows carry custom content (forms,
 * previews, radio groups). Same look as `Menu`.
 * ------------------------------------------------------------------------- */

type WithClass<T> = Omit<T, 'className'> & { className?: string };

export const MenuRoot = BaseMenu.Root;
export const MenuTrigger = BaseMenu.Trigger;
export const MenuGroup = BaseMenu.Group;

interface MenuContentProps {
  side?: Side;
  align?: Align;
  sideOffset?: number;
  className?: string;
  children: ReactNode;
}

export function MenuContent({
  side = 'bottom',
  align = 'start',
  sideOffset = floatingGap,
  className,
  children,
}: MenuContentProps) {
  return (
    <BaseMenu.Portal>
      <BaseMenu.Positioner
        className="z-[80] outline-none"
        side={side}
        align={align}
        sideOffset={sideOffset}
        collisionPadding={floatingPadding}
        collisionAvoidance={floatingCollision}
      >
        <BaseMenu.Popup
          className={cn(panelClass, 'max-h-[var(--available-height)] min-w-40 overflow-y-auto', className)}
        >
          {children}
        </BaseMenu.Popup>
      </BaseMenu.Positioner>
    </BaseMenu.Portal>
  );
}

export function MenuLabel({ className, ...rest }: WithClass<ComponentPropsWithRef<typeof BaseMenu.GroupLabel>>) {
  return <BaseMenu.GroupLabel className={cn('px-2 pt-2 pb-1 text-11 font-medium text-fg-3', className)} {...rest} />;
}

export function MenuSeparator({ className }: { className?: string }) {
  return <BaseMenu.Separator className={cn('-mx-1 my-1 h-px bg-line-subtle', className)} />;
}

type MenuItemProps = WithClass<ComponentPropsWithRef<typeof BaseMenu.Item>> & { variant?: 'default' | 'destructive' };

export function MenuItem({ variant = 'default', className, ...rest }: MenuItemProps) {
  return (
    <BaseMenu.Item
      className={cn(
        itemClass,
        variant === 'destructive' && 'text-rose data-highlighted:bg-rose-soft [&>svg]:text-rose',
        className,
      )}
      {...rest}
    />
  );
}

/**
 * Menu item with an icon, a title and a one-line description, for "create" style menus
 * (new certificate, new subscription). Taller than a plain item so the two lines breathe.
 */
export function MenuOptionItem({
  icon,
  title,
  description,
  className,
  ...rest
}: Omit<MenuItemProps, 'children' | 'title'> & { icon: ReactNode; title: ReactNode; description?: ReactNode }) {
  return (
    <MenuItem className={cn('h-auto min-h-12 items-start gap-2.5 py-2.5 [&>svg]:mt-0.5', className)} {...rest}>
      {icon}
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate leading-5">{title}</span>
        {description && <span className="text-12 leading-4 text-fg-3">{description}</span>}
      </span>
    </MenuItem>
  );
}

export const MenuSub = BaseMenu.SubmenuRoot;

export function MenuSubTrigger({
  className,
  children,
  ...rest
}: WithClass<ComponentPropsWithRef<typeof BaseMenu.SubmenuTrigger>>) {
  return (
    <BaseMenu.SubmenuTrigger delay={0} className={cn(itemClass, className)} {...rest}>
      {children}
      <span className="ml-auto inline-flex">
        <ChevronRightSmall />
      </span>
    </BaseMenu.SubmenuTrigger>
  );
}

export function MenuSubContent({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <BaseMenu.Portal>
      <BaseMenu.Positioner
        className="z-[81] outline-none"
        sideOffset={floatingGap}
        alignOffset={-4}
        collisionPadding={floatingPadding}
      >
        <BaseMenu.Popup
          className={cn(panelClass, 'max-h-[var(--available-height)] min-w-40 overflow-y-auto', className)}
        >
          {children}
        </BaseMenu.Popup>
      </BaseMenu.Positioner>
    </BaseMenu.Portal>
  );
}

/* ---------------------------------------------------------------------------
 * Context menu (right-click), sharing the same surface and item styling.
 * ------------------------------------------------------------------------- */

export const ContextMenuRoot = BaseContextMenu.Root;
export const ContextMenuTrigger = BaseContextMenu.Trigger;

export function ContextMenuContent({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <BaseContextMenu.Portal>
      <BaseContextMenu.Positioner
        className="z-[80] outline-none"
        collisionPadding={floatingPadding}
        collisionAvoidance={floatingCollision}
      >
        <BaseContextMenu.Popup
          className={cn(panelClass, 'max-h-[var(--available-height)] min-w-44 overflow-y-auto', className)}
        >
          {children}
        </BaseContextMenu.Popup>
      </BaseContextMenu.Positioner>
    </BaseContextMenu.Portal>
  );
}

export function ContextMenuSeparator({ className }: { className?: string }) {
  return <BaseContextMenu.Separator className={cn('-mx-1 my-1 h-px bg-line-subtle', className)} />;
}

type ContextMenuItemProps = WithClass<ComponentPropsWithRef<typeof BaseContextMenu.Item>> & {
  variant?: 'default' | 'destructive';
};

export function ContextMenuItem({ variant = 'default', className, ...rest }: ContextMenuItemProps) {
  return (
    <BaseContextMenu.Item
      className={cn(
        itemClass,
        variant === 'destructive' && 'text-rose data-highlighted:bg-rose-soft [&>svg]:text-rose',
        className,
      )}
      {...rest}
    />
  );
}
