import { Link, useLocation } from 'react-router';
import { LoadingText } from '@/components/feedback/loading';
import { OperatingSystemIcon } from '@/constants/icons';
import { tintClasses } from '@/constants/tint';
import { cn } from '@/lib/utils';
import { statusMeta } from '@/services/clients/display';
import { useClientList } from '@/services/clients/queries';

export function FavoriteClients({ onNavigate }: { onNavigate?: () => void }) {
  const { pathname } = useLocation();
  const query = useClientList();
  const favorites = query.data?.filter((client) => client.isFavorite) ?? [];
  return (
    <div className="mt-4">
      <div className="flex h-7 items-center justify-between pr-1 pl-2">
        <span className="text-11 font-medium text-fg-3">收藏客户端</span>
        <span className="pr-1 text-11 text-fg-3 tnum">{favorites.length || ''}</span>
      </div>
      {query.isPending ? <LoadingText className="px-2 py-1">正在加载…</LoadingText> : null}
      {query.isError ? (
        <button
          type="button"
          className="px-2 py-1 text-left text-12 text-fg-3 hover:text-fg"
          onClick={() => void query.refetch()}
        >
          状态更新失败，点击重试
        </button>
      ) : null}
      {!query.isPending && !query.isError && favorites.length === 0 ? (
        <p className="px-2 py-1 text-12 text-fg-3">点击客户端旁的星标即可收藏</p>
      ) : null}
      <div className="flex flex-col gap-px">
        {favorites.map((client) => {
          const href = `/clients/${client.id}`;
          const active = pathname === href;
          const meta = statusMeta[client.status];
          const label = query.isError ? '待更新' : meta.label;
          const fill = !query.isError && meta.tint ? tintClasses[meta.tint].fill : 'bg-fg-3';
          return (
            <Link
              key={client.id}
              to={href}
              onClick={onNavigate}
              aria-current={active ? 'page' : undefined}
              title={`${client.name} · ${label}`}
              className={cn(
                'group flex h-7 items-center gap-2 rounded-control pr-2.5 pl-2 text-13 transition-colors duration-100 outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]',
                active ? 'bg-selected text-fg' : 'text-fg-2 hover:bg-hover hover:text-fg',
              )}
            >
              <OperatingSystemIcon os={client.os} className="size-4 shrink-0" />
              <span className="min-w-0 flex-1 truncate">{client.name}</span>
              <span className="flex shrink-0 items-center gap-1.5 text-11 text-fg-3">
                <span aria-hidden="true" className={cn('size-1.5 rounded-full', fill)} />
                {label}
              </span>
            </Link>
          );
        })}
      </div>
    </div>
  );
}
