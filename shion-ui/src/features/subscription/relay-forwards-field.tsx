import { CheckIcon as Check } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { Pill } from '@/components/display/pill';
import { InboundFieldRow } from '@/features/subscription/inbound-form';
import { cn } from '@/lib/utils';
import type { IPFilter, RelayForwardOption, RelayForwardRef } from '@/services/plans/model';

const refKey = (ref: RelayForwardRef) => `${ref.client_id}:${ref.forward_id}`;

function formatEndpoint(host: string, port: number) {
  if (!host) return `:${port}`;
  return host.includes(':') && !host.startsWith('[') ? `[${host}]:${port}` : `${host}:${port}`;
}

/**
 * 订阅中转入口多选：仅当目标入站存在可用的端口转发（或已保存了待清理的失效引用）时显示。
 * 勾选后，订阅导出会自动生成「直连 + 中转」多节点，共享落地入站的凭据、配额与计费。
 */
export function RelayForwardsField({
  targetKey,
  options,
  loading = false,
  error = false,
  onRetry,
  value,
  ipLimit,
  ipFilter,
  onChange,
}: {
  targetKey: string;
  options: RelayForwardOption[];
  loading?: boolean;
  error?: boolean;
  onRetry: () => void;
  value: RelayForwardRef[];
  ipLimit?: number | null;
  ipFilter?: IPFilter | null;
  onChange: (next: RelayForwardRef[]) => void;
}) {
  const available = options.filter((item) => item.target_key === targetKey);
  const availableKeys = new Set(available.map(refKey));
  const selectedKeys = new Set(value.map(refKey));
  const unresolved = value.filter((ref) => !availableKeys.has(refKey(ref)));
  const stale = loading || error ? [] : unresolved;

  if (!error && !available.length && !unresolved.length) return null;

  const toggle = (ref: RelayForwardRef) => {
    const key = refKey(ref);
    if (selectedKeys.has(key)) {
      onChange(value.filter((item) => refKey(item) !== key));
    } else {
      onChange([...value, { client_id: ref.client_id, forward_id: ref.forward_id }]);
    }
  };

  const hasIpConstraint = (ipLimit ?? 0) > 0 || Boolean(ipFilter && ipFilter.mode !== 'off');

  return (
    <InboundFieldRow label="中转节点">
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap gap-1.5">
          {available.map((option) => {
            const key = refKey(option);
            const checked = selectedKeys.has(key);
            return (
              <button
                key={key}
                type="button"
                aria-pressed={checked}
                onClick={() => toggle(option)}
                className={cn(
                  'inline-flex min-h-8 max-w-full items-center gap-2 rounded-control px-2.5 py-1 text-left text-12 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-accent',
                  checked
                    ? 'bg-accent-soft text-fg shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--accent)_45%,transparent)]'
                    : 'bg-inset/50 text-fg-2 shadow-[inset_0_0_0_1px_var(--line)] hover:bg-hover',
                )}
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    'flex size-3.5 shrink-0 items-center justify-center rounded-xs',
                    checked ? 'bg-accent text-on-accent' : 'shadow-[inset_0_0_0_1px_var(--line-strong)]',
                  )}
                >
                  {checked && <HugeiconsIcon aria-hidden="true" icon={Check} className="size-2.5" strokeWidth={3} />}
                </span>
                <span className="min-w-0 truncate font-medium">
                  {option.client_name}
                  {option.remark ? ` · ${option.remark}` : ''}
                </span>
                <span className="shrink-0 font-mono text-11 text-fg-3">{formatEndpoint(option.host, option.port)}</span>
                {!option.published && <Pill tone="amber">未发布</Pill>}
                {option.published && !option.online && <Pill tone="neutral">离线</Pill>}
              </button>
            );
          })}
          {(loading || error) &&
            unresolved.map((ref) => {
              const key = refKey(ref);
              return (
                <span
                  key={key}
                  className="inline-flex min-h-8 items-center gap-1.5 rounded-control bg-inset/60 px-2.5 py-1 text-12 text-fg-2 shadow-[inset_0_0_0_1px_var(--line)]"
                >
                  <span className="font-mono text-11">{ref.forward_id}</span>
                  <span className="text-fg-3">{loading ? '加载中…' : '保留引用'}</span>
                </span>
              );
            })}
          {stale.map((ref) => {
            const key = refKey(ref);
            return (
              <button
                key={key}
                type="button"
                onClick={() => toggle(ref)}
                title="此端口转发已停用、删除或不再指向当前入站，点击移除"
                className="inline-flex min-h-8 items-center gap-1.5 rounded-control bg-rose-soft px-2.5 py-1 text-12 text-rose shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--data-rose)_40%,transparent)] hover:opacity-85"
              >
                <span className="font-mono text-11">{ref.forward_id}</span>
                <span>已失效 · 移除 ×</span>
              </button>
            );
          })}
        </div>
        {error ? (
          <p className="text-11 text-amber">
            中转入口目录加载失败，当前保留已选引用；刷新后可继续调整。
            <button type="button" className="ml-2 underline" onClick={onRetry}>
              重试
            </button>
          </p>
        ) : (
          <p className="text-11 text-fg-3">
            {value.length > 0
              ? `订阅将同时生成直连节点与 ${value.length} 个中转节点，共享当前入站配额与倍率。`
              : '勾选后，订阅将额外生成对应中转节点，与直连节点共享当前入站配额与倍率。'}
          </p>
        )}
        {value.length > 0 && hasIpConstraint && (
          <p className="text-11 text-amber">
            提示：中转流量到达落地入站时来源 IP 为中转机 IP，历史 IP 上限与来源名单将按中转机 IP 生效。
          </p>
        )}
      </div>
    </InboundFieldRow>
  );
}
