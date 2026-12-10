import { cn } from '@/lib/utils';

export function MonitoringPresetCard({
  name,
  summary,
  isDefault,
  selected,
  disabled,
  onSelect,
}: {
  name: string;
  summary: string;
  isDefault: boolean;
  selected: boolean;
  disabled: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      disabled={disabled}
      onClick={onSelect}
      className={cn(
        'flex min-w-0 flex-col gap-1.5 rounded-control p-3 text-left transition-[background-color,box-shadow] duration-150 outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)] disabled:opacity-60',
        selected
          ? 'bg-teal/5 shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--data-teal)_35%,transparent)]'
          : 'bg-inset/60 shadow-[inset_0_0_0_1px_var(--line-subtle)] hover:bg-hover',
      )}
    >
      <span className="flex flex-wrap items-center gap-1.5 text-13 font-medium text-fg">
        {name}
        {isDefault && <span className="rounded-pill bg-teal/10 px-1.5 text-10 text-teal">默认</span>}
      </span>
      <span className="text-11 text-pretty text-fg-3 tnum">{summary}</span>
    </button>
  );
}
