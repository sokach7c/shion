import { ShieldCheckIcon as ShieldCheck, UserRoundIcon as UserRound } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import type { User } from '@/apis/auth';
import { roleLabels, statusLabels } from '@/constants/users';
import { cn } from '@/lib/utils';
import { formatDateTime, relativeTime } from '@/utils/format';

const pill =
  'inline-flex h-[18px] max-w-full shrink-0 items-center gap-1 rounded-pill px-1.5 text-11 font-medium whitespace-nowrap';

export function RoleTag({ role }: { role: User['role'] }) {
  const admin = role === 'admin';
  const Icon = admin ? ShieldCheck : UserRound;
  return (
    <span
      className={cn(
        pill,
        admin
          ? 'bg-[color-mix(in_oklab,var(--data-violet)_14%,transparent)] text-violet'
          : 'text-fg-2 shadow-[inset_0_0_0_1px_var(--line)]',
      )}
    >
      <HugeiconsIcon icon={Icon} className="size-3 shrink-0" strokeWidth={2} aria-hidden="true" />
      <span className="truncate">{roleLabels[role]}</span>
    </span>
  );
}

export function BuiltinTag() {
  return (
    <span className={cn(pill, 'bg-active text-fg-2')} title="内置管理员不可删除，角色与状态不可修改">
      内置
    </span>
  );
}

export function SelfTag() {
  return (
    <span className={cn(pill, 'bg-accent-soft text-accent-text')} title="当前登录的账号">
      你
    </span>
  );
}

export function StatusDot({ enabled }: { enabled: boolean }) {
  return (
    <span className="inline-flex items-center gap-2 whitespace-nowrap">
      <span
        aria-hidden="true"
        className={cn(
          'size-1.5 shrink-0 rounded-full',
          enabled ? 'bg-teal shadow-[0_0_0_3px_var(--data-teal-soft)]' : 'shadow-[inset_0_0_0_1.5px_var(--fg-4)]',
        )}
      />
      <span className={enabled ? 'text-fg-2' : 'text-fg-3'}>{statusLabels[enabled ? 'enabled' : 'disabled']}</span>
    </span>
  );
}

/** Relative time with the full date and time on hover. */
export function TimeCell({ value, empty = '—' }: { value: string | null; empty?: string }) {
  if (!value) return <span className="text-fg-4">{empty}</span>;
  return (
    <time dateTime={value} title={formatDateTime(value)} className="whitespace-nowrap text-fg-2 tnum">
      {relativeTime(value)}
    </time>
  );
}

/** Plain text cell; blank values show a dash. */
export function TextCell({ value, mono }: { value: string; mono?: boolean }) {
  if (!value.trim()) return <span className="text-fg-4">—</span>;
  return (
    <span className={cn('block truncate text-fg-2', mono && 'font-mono text-12 tnum')} title={value}>
      {value}
    </span>
  );
}
