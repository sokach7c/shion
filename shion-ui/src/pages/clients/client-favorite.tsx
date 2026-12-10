import { StarIcon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useMutation } from '@tanstack/react-query';
import { updateClientFavoriteApi } from '@/apis/clients';
import { queryClient } from '@/lib/query-client';
import { cn } from '@/lib/utils';
import type { ClientAsset } from '@/services/clients/model';
import { queryKeys } from '@/services/query-keys';
import { useAuthStore } from '@/stores/auth';

/**
 * 收藏按钮。`icon`（卡片）：已收藏为琥珀实心星与浅色底，未收藏时仅在悬停 / 聚焦卡片时出现（触屏始终可见）；
 * `chip`（详情页标题旁）：带文字的小胶囊，与 Agent / Xray 徽标同高。
 */
export function ClientFavorite({ client, variant = 'icon' }: { client: ClientAsset; variant?: 'icon' | 'chip' }) {
  const mutation = useMutation({
    mutationFn: async () => {
      const sessionEpoch = useAuthStore.getState().sessionEpoch;
      const updated = await updateClientFavoriteApi(client.id, !client.isFavorite);
      if (sessionEpoch !== useAuthStore.getState().sessionEpoch) return;
      await queryClient.cancelQueries({ queryKey: queryKeys.clients.all, exact: true });
      if (sessionEpoch !== useAuthStore.getState().sessionEpoch) return;
      queryClient.setQueryData<ClientAsset[]>(queryKeys.clients.all, (rows) =>
        rows?.map((row) => (row.id === updated.id ? updated : row)),
      );
      await queryClient.invalidateQueries({ queryKey: queryKeys.clients.all, exact: true });
    },
  });
  const on = client.isFavorite;
  const label = `${on ? '取消收藏' : '收藏'} ${client.name}`;
  const star = (
    <HugeiconsIcon
      aria-hidden="true"
      icon={StarIcon}
      fill={on ? 'currentColor' : 'none'}
      strokeWidth={1.75}
      className={cn(
        'size-3.5 transition-transform duration-150 motion-reduce:transition-none',
        mutation.isPending && 'scale-90',
      )}
    />
  );
  if (variant === 'chip')
    return (
      <button
        type="button"
        aria-label={label}
        title={label}
        aria-pressed={on}
        disabled={mutation.isPending}
        onClick={() => mutation.mutate()}
        className={cn(
          'inline-flex h-6 shrink-0 pressable items-center gap-1 rounded-control px-2 text-12 transition-colors outline-none focus-visible:shadow-[0_0_0_2px_var(--focus)] disabled:opacity-60',
          on
            ? 'bg-amber/10 text-amber shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--data-amber)_30%,transparent)]'
            : 'bg-inset text-fg-3 shadow-[inset_0_0_0_1px_var(--line)] hover:bg-hover hover:text-fg',
        )}
      >
        {star}
        {on ? '已收藏' : '收藏'}
      </button>
    );
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={on}
      disabled={mutation.isPending}
      onClick={() => mutation.mutate()}
      className={cn(
        'relative z-10 grid size-7 shrink-0 pressable place-items-center rounded-pill transition-[color,background-color,opacity] outline-none focus-visible:opacity-100 focus-visible:shadow-[0_0_0_2px_var(--focus)] disabled:opacity-60',
        on
          ? 'bg-amber/10 text-amber hover:bg-amber/15'
          : 'text-fg-3 hover:bg-hover hover:text-amber [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-focus-within/card:opacity-100 [@media(hover:hover)]:group-hover/card:opacity-100',
      )}
    >
      {star}
    </button>
  );
}
