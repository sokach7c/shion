import {
  CheckIcon as Check,
  ChevronDownIcon as ChevronDown,
  Search01Icon as Search,
  UserAdd01Icon as UserAdd,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { type KeyboardEvent, type ReactNode, useRef, useState } from 'react';
import type { XrayResource, XrayResources } from '@/apis/xray';
import { fieldControlClass } from '@/components/form/controls';
import { Popover } from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import { protocolLabels } from '@/services/xray/model';
import { useXrayRendered } from '@/services/xray/store';
import type { ResourceTarget, XrayOutbound } from '@/services/xray/types';

export const resourceKey = (r: ResourceTarget) => JSON.stringify([r.kind, r.clientId, r.resourceId]);
export const targetRef = (r: ResourceTarget): ResourceTarget => ({
  kind: r.kind,
  clientId: r.clientId,
  resourceId: r.resourceId,
});
export { useXrayResources } from '@/services/xray/queries';
export const findResource = (data: XrayResources | undefined, target: ResourceTarget | null | undefined) =>
  target ? data?.targets.find((r) => resourceKey(r) === resourceKey(target)) : undefined;
export function targetName(data: XrayResources | undefined, target: ResourceTarget | null | undefined) {
  return target ? (findResource(data, target)?.label ?? `资源 ${target.resourceId}（请核对）`) : '';
}

/* ---------- 通用可搜索选择器 ---------- */

export type PickerOption = {
  value: string;
  label: ReactNode;
  /** 用于搜索的纯文本。 */
  search: string;
  /** 右侧弱化信息，如地址或协议。 */
  meta?: ReactNode;
  /** 选项前的标记（协议色块等）。 */
  mark?: ReactNode;
  disabled?: boolean;
  /** 禁用原因，显示在选项下方。 */
  reason?: string;
};
export type PickerGroup = { label: string; options: PickerOption[] };

/**
 * 可搜索的分组单选：触发器与 `SelectMenu` 同款，弹层顶部为搜索框，选项分组列出并显示地址等附加信息；
 * 不可选项保留在列表中并写明原因。方向键在选项间移动，Enter 选择。
 */
export function OptionPicker({
  value,
  groups,
  onChange,
  placeholder,
  ariaLabel,
  searchPlaceholder = '搜索名称或地址',
  renderValue,
  invalid,
}: {
  value: string;
  groups: PickerGroup[];
  onChange: (value: string) => void;
  placeholder: string;
  ariaLabel: string;
  searchPlaceholder?: string;
  renderValue?: (option: PickerOption) => ReactNode;
  invalid?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const all = groups.flatMap((g) => g.options);
  const selected = all.find((o) => o.value === value);
  const term = query.trim().toLowerCase();
  const visible = groups
    .map((g) => ({ ...g, options: g.options.filter((o) => !term || o.search.toLowerCase().includes(term)) }))
    .filter((g) => g.options.length);
  const move = (event: KeyboardEvent, from: 'search' | 'list') => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const items = [...(listRef.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])];
    if (!items.length) return;
    const index = from === 'search' ? -1 : items.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === 'ArrowDown' ? Math.min(items.length - 1, index + 1) : index - 1;
    if (next < 0) searchRef.current?.focus();
    else items[next]?.focus();
  };
  const pick = (next: string) => {
    onChange(next);
    setOpen(false);
    setQuery('');
  };
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery('');
      }}
      ariaLabel={ariaLabel}
      initialFocus={searchRef}
      className="w-[max(var(--anchor-width),300px)] max-w-[calc(100vw-32px)] p-0"
      trigger={
        <button
          type="button"
          aria-label={ariaLabel}
          aria-invalid={invalid || undefined}
          className={cn(fieldControlClass, 'h-auto min-h-8 w-full justify-between gap-2 py-1.5')}
        >
          <span className={cn('min-w-0 flex-1 truncate', !selected && 'text-fg-3')}>
            {selected ? (renderValue ? renderValue(selected) : selected.label) : placeholder}
          </span>
          <HugeiconsIcon
            aria-hidden="true"
            icon={ChevronDown}
            className="size-3.5 shrink-0 text-fg-3"
            strokeWidth={1.75}
          />
        </button>
      }
    >
      <div className="flex items-center gap-2 border-b border-line-subtle px-2.5 py-2">
        <HugeiconsIcon icon={Search} className="size-3.5 shrink-0 text-fg-3" strokeWidth={1.75} aria-hidden="true" />
        <input
          ref={searchRef}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => move(event, 'search')}
          placeholder={searchPlaceholder}
          aria-label={`搜索${ariaLabel}`}
          className="h-6 min-w-0 flex-1 bg-transparent text-13 text-fg outline-none placeholder:text-fg-3"
        />
      </div>
      <div
        ref={listRef}
        onKeyDown={(event) => move(event, 'list')}
        className="max-h-[min(360px,calc(var(--available-height)-48px))] overflow-y-auto overscroll-contain p-1"
      >
        {!visible.length && <p className="px-2 py-3 text-center text-12 text-fg-3">没有匹配的选项</p>}
        {visible.map((group) => (
          <div key={group.label} className="pb-1">
            <p className="px-2 pt-1.5 pb-1 text-11 font-medium text-fg-3">{group.label}</p>
            {group.options.map((option) => {
              const active = option.value === value;
              return (
                <button
                  key={option.value}
                  type="button"
                  disabled={option.disabled}
                  aria-pressed={active}
                  onClick={() => pick(option.value)}
                  className="flex w-full items-start gap-2 rounded-pill px-2 py-1.5 text-left text-13 text-fg outline-none hover:bg-hover focus-visible:bg-hover disabled:cursor-not-allowed disabled:hover:bg-transparent"
                >
                  {option.mark && <span className="mt-0.5 shrink-0">{option.mark}</span>}
                  <span className={cn('min-w-0 flex-1', option.disabled && 'opacity-50')}>
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="min-w-0 flex-1 truncate">{option.label}</span>
                      {option.meta && <span className="shrink-0 font-mono text-11 text-fg-3">{option.meta}</span>}
                    </span>
                    {option.reason && <span className="mt-0.5 block text-11 leading-4 text-fg-3">{option.reason}</span>}
                  </span>
                  <HugeiconsIcon
                    icon={Check}
                    className={cn('mt-0.5 size-3.5 shrink-0 text-accent-text', !active && 'invisible')}
                    strokeWidth={2}
                    aria-hidden="true"
                  />
                </button>
              );
            })}
          </div>
        ))}
      </div>
    </Popover>
  );
}

/* ---------- 出口 ---------- */

const outboundDot: Record<string, string> = { freedom: 'bg-teal', blackhole: 'bg-rose' };
const Dot = ({ className }: { className: string }) => (
  <span aria-hidden="true" className={cn('mt-1 block size-1.5 rounded-full', className)} />
);
const endpoint = (r: XrayResource) => (r.address ? `${r.address}:${r.port}` : '');

function resourceOptions(resources: XrayResource[], kind: XrayResource['kind']): PickerOption[] {
  return resources
    .filter((r) => r.kind === kind)
    .map((r) => ({
      value: `ref:${resourceKey(r)}`,
      label: r.label,
      search: `${r.label} ${r.address}`,
      meta: endpoint(r),
      mark: <Dot className={kind === 'external' ? 'bg-amber' : 'bg-violet'} />,
      disabled: !r.proxyAvailable,
      reason: !r.proxyAvailable ? r.proxyReason || '不能用作代理出口' : undefined,
    }));
}

/** 已选值在目录中已不存在时，仍然列出并提示重新选择。 */
function withMissing(groups: PickerGroup[], value: string, label: string) {
  if (value === '__none__' || groups.some((g) => g.options.some((o) => o.value === value))) return groups;
  return [
    {
      label: '当前选择',
      options: [{ value, label, search: label, mark: <Dot className="bg-rose" />, reason: '已不可用，请重新选择' }],
    },
    ...groups,
  ];
}

/**
 * 出口选择：本机出站（含协议），或把其他客户端的中继入站 / 外部入站作为代理出口（保存时由主控生成只读出站）。
 */
export function OutboundPicker({
  data,
  outbounds,
  target,
  tag,
  invalid,
  onChange,
}: {
  data?: XrayResources;
  outbounds: Pick<XrayOutbound, 'tag' | 'protocol' | 'enabled' | 'remark'>[];
  target?: ResourceTarget | null;
  tag: string;
  invalid?: boolean;
  onChange: (target: ResourceTarget | null, tag: string) => void;
}) {
  const value = target ? `ref:${resourceKey(target)}` : tag ? `tag:${tag}` : '__none__';
  const resources = data?.targets ?? [];
  const groups: PickerGroup[] = [
    {
      label: '本机出站',
      options: outbounds.map((o) => ({
        value: `tag:${o.tag}`,
        label: <span className="font-mono">{o.tag}</span>,
        search: `${o.tag} ${o.remark} ${o.protocol}`,
        meta: protocolLabels[o.protocol] ?? o.protocol,
        mark: <Dot className={outboundDot[o.protocol] ?? 'bg-sky'} />,
        reason: o.enabled ? o.remark || undefined : '已停用，发布前请启用',
      })),
    },
    { label: '其他客户端入站（中继）', options: resourceOptions(resources, 'inbound') },
    { label: '外部入站', options: resourceOptions(resources, 'external') },
  ].filter((g) => g.options.length);
  const missingLabel = target ? `资源 ${target.resourceId}` : `出站 ${tag}`;
  return (
    <OptionPicker
      value={value}
      groups={withMissing(groups, value, missingLabel)}
      placeholder="选择出口"
      ariaLabel="出口"
      searchPlaceholder="搜索出站、客户端或节点"
      invalid={invalid}
      renderValue={(o) => (
        <span className="flex min-w-0 items-center gap-2">
          {o.mark && <span className="-mt-1">{o.mark}</span>}
          <span className="min-w-0 truncate">{o.label}</span>
          {o.meta && <span className="shrink-0 font-mono text-11 text-fg-3">{o.meta}</span>}
        </span>
      )}
      onChange={(next) => {
        const ref = resources.find((r) => `ref:${resourceKey(r)}` === next);
        onChange(ref ? targetRef(ref) : null, next.startsWith('tag:') ? next.slice(4) : '');
      }}
    />
  );
}

/* ---------- 用户 ---------- */

/**
 * 多选系统用户：已选用户以可移除标签显示，「添加用户」弹层内搜索并勾选（弹层保持打开，可连续选择）。
 * 停用用户可选但会标注；目录中已不存在的用户以红色标签提示核对。
 */
export function UserPicker({
  users,
  value,
  loading,
  onChange,
}: {
  users: XrayResources['users'];
  value: string[];
  loading?: boolean;
  onChange: (value: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  const term = query.trim().toLowerCase();
  const matches = users.filter((u) => !term || u.name.toLowerCase().includes(term)).slice(0, 200);
  const toggle = (id: string) => onChange(value.includes(id) ? value.filter((v) => v !== id) : [...value, id]);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-1.5">
        {value.map((id) => {
          const user = users.find((u) => u.id === id);
          return (
            <span
              key={id}
              className={cn(
                'inline-flex h-7 items-center gap-1 rounded-control pr-1 pl-2.5 text-12 shadow-[inset_0_0_0_1px_var(--line)]',
                !user &&
                  !loading &&
                  'text-rose shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--data-rose)_40%,transparent)]',
              )}
            >
              {user?.name ?? (loading ? `用户 ${id}` : `用户 ${id}（请核对）`)}
              {user && !user.enabled && <span className="text-11 text-fg-3">停用</span>}
              <button
                type="button"
                aria-label={`移除用户 ${user?.name ?? id}`}
                onClick={() => toggle(id)}
                className="grid size-5 place-items-center rounded-xs text-fg-3 hover:bg-hover hover:text-fg"
              >
                ×
              </button>
            </span>
          );
        })}
        <Popover
          open={open}
          onOpenChange={(next) => {
            setOpen(next);
            if (!next) setQuery('');
          }}
          ariaLabel="选择用户"
          initialFocus={searchRef}
          className="w-72 p-0"
          trigger={
            <button
              type="button"
              className="inline-flex h-7 items-center gap-1.5 rounded-control px-2.5 text-12 text-fg-2 shadow-[inset_0_0_0_1px_var(--line)] hover:bg-hover hover:text-fg"
            >
              <HugeiconsIcon icon={UserAdd} className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
              {value.length ? '添加用户' : '选择用户'}
            </button>
          }
        >
          <div className="flex items-center gap-2 border-b border-line-subtle px-2.5 py-2">
            <HugeiconsIcon
              icon={Search}
              className="size-3.5 shrink-0 text-fg-3"
              strokeWidth={1.75}
              aria-hidden="true"
            />
            <input
              ref={searchRef}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索用户名"
              aria-label="搜索用户"
              className="h-6 min-w-0 flex-1 bg-transparent text-13 text-fg outline-none placeholder:text-fg-3"
            />
            {value.length > 0 && (
              <button type="button" onClick={() => onChange([])} className="shrink-0 text-11 text-fg-3 hover:text-fg">
                清空
              </button>
            )}
          </div>
          <div className="max-h-72 overflow-y-auto overscroll-contain p-1">
            {loading && <p className="px-2 py-3 text-center text-12 text-fg-3">正在读取用户…</p>}
            {!loading && !matches.length && <p className="px-2 py-3 text-center text-12 text-fg-3">没有匹配的用户</p>}
            {matches.map((user) => {
              const checked = value.includes(user.id);
              return (
                <label
                  key={user.id}
                  className="flex h-8 cursor-default items-center gap-2 rounded-pill px-2 text-13 hover:bg-hover"
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggle(user.id)}
                    className="size-3.5 accent-[var(--accent)]"
                  />
                  <span className="min-w-0 flex-1 truncate">{user.name}</span>
                  {!user.enabled && <span className="text-11 text-fg-3">停用</span>}
                </label>
              );
            })}
          </div>
          <p className="border-t border-line-subtle px-2.5 py-1.5 text-11 text-fg-3">
            已选 {value.length} 位 · 多个用户之间为「或」
          </p>
        </Popover>
      </div>
    </div>
  );
}

/* ---------- 受管出站 ---------- */

export type ManagedOutbound = {
  tag: string;
  label: string;
  reused: boolean;
  references: string[];
  resourceKeys: string[];
};
export function useManagedOutbounds(id: string): ManagedOutbound[] {
  const rendered = useXrayRendered(id);
  if (!rendered) return [];
  try {
    return JSON.parse(rendered)._shion?.managed_outbounds ?? [];
  } catch {
    return [];
  }
}
export function ManagedOutbounds({ clientId }: { clientId: string }) {
  const entries = useManagedOutbounds(clientId);
  if (!entries.length) return null;
  return (
    <section className="my-4 flex flex-col gap-2 rounded-card bg-raised p-4 shadow-[inset_0_0_0_1px_var(--line-subtle)]">
      <h3 className="text-13 font-medium">路由管理的出站</h3>
      <p className="text-12 text-fg-3">以下出站只读，请在对应路由中修改。保存后仍需发布才会生效。</p>
      {entries.map((item) => (
        <div key={item.tag} className="flex flex-wrap items-center gap-2 border-t border-line-subtle py-2 text-12">
          <span className="font-medium">{item.label}</span>
          <code className="break-all text-fg-3">{item.tag}</code>
          <span className="ml-auto text-fg-3">
            {item.references.length} 个引用 · {item.reused ? '复用已有出站' : '自动生成'}
          </span>
        </div>
      ))}
    </section>
  );
}
