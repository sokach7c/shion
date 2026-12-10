import { ArrowLeftRightIcon as ArrowRightLeft, TrashIcon as Trash2 } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import type { ReactNode } from 'react';
import { Fragment } from 'react';
import type { RuleBehavior, TargetRef } from '@/apis/clash';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  MenuContent,
  MenuGroup,
  MenuItem,
  MenuLabel,
  MenuRoot,
  MenuSeparator,
  MenuTrigger,
} from '@/components/ui/menu';
import { cn } from '@/lib/utils';

export type RowState = 'active' | 'moved' | 'removed';
export type RuleSource = 'preset' | 'custom' | 'manual' | 'experimental';
export type MoveTarget = TargetRef & { name: string };

const sourceStyle: Record<RuleSource, { className: string; label: string }> = {
  preset: { className: 'shadow-[inset_0_0_0_1px_var(--line)] bg-sky/10 text-sky', label: '预设' },
  custom: {
    className: 'shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--data-teal)_20%,transparent)] bg-teal/10 text-teal',
    label: '自定义',
  },
  manual: {
    className:
      'shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--accent)_20%,transparent)] bg-accent/10 text-accent-text',
    label: '自定义',
  },
  experimental: {
    className: 'shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--data-amber)_30%,transparent)] bg-amber/10 text-amber',
    label: '实验性',
  },
};

export function TextBadge({ children }: { children: ReactNode }) {
  return (
    <Badge variant="outline" className="bg-inset/40 text-10 text-fg-3 shadow-[inset_0_0_0_1px_var(--line)]">
      {children}
    </Badge>
  );
}

export function NoResolveBadge() {
  return (
    <Badge
      variant="outline"
      className="bg-amber/10 text-10 text-amber shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--data-amber)_30%,transparent)]"
    >
      no-resolve
    </Badge>
  );
}

export function SourceBadge({ source }: { source: RuleSource }) {
  return (
    <Badge variant="outline" className={cn('text-10', sourceStyle[source].className)}>
      {sourceStyle[source].label}
    </Badge>
  );
}

export function behaviorLabel(behavior: RuleBehavior) {
  return behavior === 'ipcidr' ? 'IP' : behavior === 'classical' ? '综合' : '域名';
}

export function RuleRow({
  title,
  detail,
  state = 'active',
  badges,
  actions,
}: {
  title: string;
  detail: string;
  state?: RowState;
  badges?: ReactNode;
  actions?: ReactNode;
}) {
  const inactive = state !== 'active';
  const moved = state === 'moved';
  return (
    <div
      className={cn(
        'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 rounded-pill bg-inset/50 px-2 py-2 ring-1 ring-inset ring-line-subtle',
        inactive &&
          (moved
            ? 'bg-accent/10 shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--accent)_25%,transparent)]'
            : 'bg-rose/10 shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--data-rose)_20%,transparent)]'),
      )}
    >
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
          <span
            className={cn(
              'min-w-0 text-12 leading-5 font-medium break-words',
              inactive
                ? cn('text-fg-3 line-through', moved ? 'decoration-orange-300/70' : 'decoration-red-300/70')
                : 'text-fg',
            )}
            title={title}
          >
            {title}
          </span>
          {inactive && (
            <Badge
              variant="outline"
              className={cn(
                'px-1.5 py-0 text-10',
                moved
                  ? 'bg-accent/10 text-accent shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--accent)_50%,transparent)]'
                  : 'bg-rose/10 text-rose shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--data-rose)_50%,transparent)]',
              )}
            >
              {moved ? '已移动' : '已移除'}
            </Badge>
          )}
          {badges}
        </div>
        <div
          className={cn(
            'min-w-0 font-mono text-12 break-all',
            inactive
              ? cn('text-fg-3 line-through', moved ? 'decoration-orange-300/50' : 'decoration-red-300/50')
              : 'text-fg-3',
          )}
          title={detail}
        >
          {detail}
        </div>
      </div>
      {actions && <div className="flex shrink-0 items-center justify-end gap-1.5">{actions}</div>}
    </div>
  );
}

export function MoveMenu({
  title,
  targets,
  current,
  onMove,
}: {
  title: string;
  targets: MoveTarget[];
  current?: TargetRef;
  onMove: (target: MoveTarget) => void;
}) {
  const kinds: { kind: 'module' | 'custom'; label: string; empty: string }[] = [
    { kind: 'module', label: '内置分组', empty: '暂无内置分组' },
    { kind: 'custom', label: '自定义组', empty: '暂无自定义组' },
  ];
  return (
    <MenuRoot>
      <MenuTrigger
        render={
          <Button
            variant="ghost"
            size="sm"
            className="text-fg-3 hover:text-accent-text [&_svg]:size-3.5"
            title={title}
            aria-label={title}
          />
        }
      >
        <HugeiconsIcon aria-hidden="true" icon={ArrowRightLeft} />
      </MenuTrigger>
      <MenuContent align="end" className="w-56">
        <MenuGroup>
          {kinds.map((group, index) => {
            const list = targets.filter((t) => t.kind === group.kind);
            return (
              <Fragment key={group.kind}>
                {index > 0 && <MenuSeparator className="bg-inset/40" />}
                <MenuLabel className="px-2 py-1 text-12 font-medium text-fg-3">{group.label}</MenuLabel>
                {list.length === 0 ? (
                  <MenuItem className="text-12 text-fg-3" disabled>
                    {group.empty}
                  </MenuItem>
                ) : (
                  list.map((target) => (
                    <MenuItem
                      key={`${target.kind}:${target.id}`}
                      disabled={current?.kind === target.kind && current.id === target.id}
                      className="text-12 text-fg"
                      onClick={() => onMove(target)}
                    >
                      {target.name}
                    </MenuItem>
                  ))
                )}
              </Fragment>
            );
          })}
        </MenuGroup>
      </MenuContent>
    </MenuRoot>
  );
}

export function DeleteButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <Button
      variant="ghost"
      size="sm"
      className="text-fg-3 hover:text-rose [&_svg]:size-3.5"
      title={label}
      aria-label={label}
      onClick={onClick}
    >
      <HugeiconsIcon aria-hidden="true" icon={Trash2} />
    </Button>
  );
}
