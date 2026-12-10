import { Button as BaseButton } from '@base-ui/react/button';
import {
  ChevronDownIcon as ChevronDown,
  ChevronUpIcon as ChevronUp,
  EyeIcon as Eye,
  LockIcon as Lock,
  RotateCcwIcon as RotateCcw,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { type ReactElement, useState } from 'react';
import type { ColumnSettings as Settings } from '@/components/table/hooks/use-column-settings';
import { Checkbox } from '@/components/ui/checkbox';
import { Popover } from '@/components/ui/popover';
import { DragHandle, SortableList } from '@/components/ui/sortable-list';
import { cn } from '@/lib/utils';

interface ColumnSettingsProps<Id extends string> {
  settings: Settings<Id>;
  /** Button that opens the panel. */
  trigger: ReactElement;
}

const rowClass = 'group/field flex h-8 items-center gap-2 rounded-pill pr-1 pl-1 text-13';

const stepButton =
  'pressable inline-flex size-6 items-center justify-center rounded-pill text-fg-3 outline-none hover:bg-active hover:text-fg data-disabled:pointer-events-none data-disabled:opacity-35 [&_svg]:size-3.5';

const footerButton =
  'pressable inline-flex h-7 items-center gap-1.5 rounded-control px-2 text-12 font-medium text-fg-2 outline-none hover:bg-hover hover:text-fg data-disabled:pointer-events-none data-disabled:opacity-45 [&_svg]:size-3.5 [&_svg]:text-fg-3';

/**
 * Field panel for a table: show or hide columns, drag or step them into a new
 * order, and reset to the defaults. Pinned columns are listed but fixed.
 */
export function ColumnSettings<Id extends string>({ settings, trigger }: ColumnSettingsProps<Id>) {
  const [open, setOpen] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  const total = settings.locked.length + settings.movable.length;
  const ids = settings.movable.map((c) => c.id as string);

  const labelOf = (id: string) => settings.movable.find((c) => c.id === id)?.label ?? id;
  const announceMove = (id: string, position: number) =>
    setAnnouncement(`${labelOf(id)} moved to position ${position + settings.locked.length} of ${total}.`);

  const step = (id: Id, delta: 1 | -1) => {
    const index = ids.indexOf(id);
    if (!ids[index + delta]) return;
    settings.move(id, delta);
    announceMove(id, index + delta + 1);
  };

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      align="end"
      ariaLabel="Fields"
      className="w-[272px] p-0"
      trigger={trigger}
    >
      <div className="flex h-9 items-center justify-between px-3 shadow-[inset_0_-1px_0_var(--line-subtle)]">
        <span className="text-12 font-medium text-fg">Fields</span>
        <span className="text-11 text-fg-3 tnum">
          {total - settings.hiddenCount} of {total} shown
        </span>
      </div>

      <div className="max-h-[min(60vh,420px)] overflow-y-auto p-1">
        <ul aria-label="Pinned fields">
          {settings.locked.map((c) => (
            <li key={c.id} className={cn(rowClass, 'text-fg-2')}>
              <span className="inline-flex h-6 w-4 items-center justify-center text-fg-4" aria-hidden="true">
                <HugeiconsIcon aria-hidden="true" icon={Lock} className="size-3" strokeWidth={1.75} />
              </span>
              <Checkbox checked disabled aria-label={`${c.label} is always shown`} />
              <span className="min-w-0 flex-1 truncate">{c.label}</span>
              <span className="pr-1.5 text-11 text-fg-3">Pinned</span>
            </li>
          ))}
        </ul>

        <SortableList
          items={settings.movable}
          getLabel={(c) => c.label}
          label="Fields"
          className="flex flex-col"
          onReorder={(_, { item, to }) => {
            settings.reorder(item.id, ids[to] as Id);
            announceMove(item.id, to + 1);
          }}
        >
          {(c, i) => {
            const hidden = settings.isHidden(c.id);
            return (
              <div className={cn(rowClass, 'focus-within:bg-hover hover:bg-hover in-data-[dragging]:bg-active')}>
                <DragHandle className="h-6 w-4 hover:bg-hover hover:text-fg-2" />
                {/* biome-ignore lint/a11y/noLabelWithoutControl: wraps a Base UI checkbox, which renders its own input */}
                <label className="flex min-w-0 flex-1 cursor-default items-center gap-2">
                  <Checkbox checked={!hidden} onCheckedChange={() => settings.toggle(c.id)} />
                  <span className={cn('min-w-0 flex-1 truncate', hidden ? 'text-fg-3' : 'text-fg')}>{c.label}</span>
                </label>
                <span className="flex items-center opacity-0 transition-opacity duration-100 group-focus-within/field:opacity-100 group-hover/field:opacity-100 [@media(hover:none)]:opacity-100">
                  <BaseButton
                    aria-label={`Move ${c.label} up`}
                    className={stepButton}
                    disabled={i === 0}
                    focusableWhenDisabled
                    onClick={() => step(c.id, -1)}
                  >
                    <HugeiconsIcon aria-hidden="true" icon={ChevronUp} strokeWidth={1.75} />
                  </BaseButton>
                  <BaseButton
                    aria-label={`Move ${c.label} down`}
                    className={stepButton}
                    disabled={i === ids.length - 1}
                    focusableWhenDisabled
                    onClick={() => step(c.id, 1)}
                  >
                    <HugeiconsIcon aria-hidden="true" icon={ChevronDown} strokeWidth={1.75} />
                  </BaseButton>
                </span>
              </div>
            );
          }}
        </SortableList>
      </div>

      <div className="flex items-center gap-1 p-1.5 shadow-[inset_0_1px_0_var(--line-subtle)]">
        <BaseButton className={footerButton} disabled={settings.hiddenCount === 0} onClick={settings.showAll}>
          <HugeiconsIcon aria-hidden="true" icon={Eye} strokeWidth={1.75} />
          Show all
        </BaseButton>
        <BaseButton
          className={cn(footerButton, 'ml-auto')}
          disabled={settings.isDefault}
          onClick={() => {
            settings.reset();
            setAnnouncement('Fields reset to the default order.');
          }}
        >
          <HugeiconsIcon aria-hidden="true" icon={RotateCcw} strokeWidth={1.75} />
          Reset
        </BaseButton>
      </div>

      <span role="status" className="sr-only">
        {announcement}
      </span>
    </Popover>
  );
}
