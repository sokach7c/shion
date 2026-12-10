import {
  Alert02Icon as Alert,
  MoonIcon as Moon,
  Search01Icon as Search,
  Sun01Icon as Sun,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useQuery } from '@tanstack/react-query';
import { useTheme } from 'next-themes';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { CountryFlag } from '@/components/display/country-flag';
import { DialogOverlay } from '@/components/ui/dialog';
import { Kbd, Keys } from '@/components/ui/kbd';
import { PERMISSIONS } from '@/constants/permissions';
import { tintClasses } from '@/constants/tint';
import { getRouteNavigation } from '@/layout/utils/navigation';
import { cn } from '@/lib/utils';
import { firingAlertsQuery } from '@/services/alerts/queries';
import { statusMeta } from '@/services/clients/display';
import { useClientList } from '@/services/clients/queries';
import { formatDuration } from '@/services/tasks/model';
import { useAuthStore } from '@/stores/auth';

interface Item {
  id: string;
  group: string;
  label: string;
  /** Inline secondary text after the label (e.g. a client's domain). */
  hint?: string;
  /** Light subtitle on the right, before `trailing`. */
  description?: ReactNode;
  trailing?: ReactNode;
  icon: ReactNode;
  keywords: string;
  /** Only listed while searching (keeps the default list short). */
  searchOnly?: boolean;
  run: () => void;
}

/** Entries shown before typing; the rest appear when they match the search. */
const PREVIEW_ALERTS = 5;
const PREVIEW_CLIENTS = 6;

interface CommandPaletteProps {
  open: boolean;
  initialQuery?: string;
  onClose: () => void;
}

export function CommandPalette({ open, initialQuery = '', onClose }: CommandPaletteProps) {
  const navigate = useNavigate();
  const { setTheme: setPreference } = useTheme();
  const [query, setQuery] = useState(initialQuery);
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open) {
      setQuery(initialQuery);
      setActive(0);
    }
  }, [open, initialQuery]);

  const permissions = useAuthStore((state) => state.permissions);
  const canManage = useAuthStore((state) => state.can(PERMISSIONS.systemManage));
  const clients = useClientList(false);
  const firing = useQuery({
    ...firingAlertsQuery(),
    enabled: open && canManage,
    refetchInterval: open ? 15_000 : false,
  });
  const go = (to: string) => {
    onClose();
    navigate(to);
  };

  // Plain render-time computation; React Compiler memoizes it.
  const items = ((): Item[] => {
    const pages = getRouteNavigation(permissions).map<Item>((item) => ({
      id: `p-${item.href}`,
      group: '前往页面',
      label: item.label,
      icon: <HugeiconsIcon aria-hidden="true" icon={item.icon} strokeWidth={1.5} />,
      description: item.description,
      trailing: item.shortcut ? <Keys variant="flat" keys={[...item.shortcut]} /> : undefined,
      keywords: `${item.keywords} ${item.description ?? ''}`,
      run: () => go(item.href),
    }));
    const alerts = (firing.data?.items ?? []).map<Item>((event, index) => ({
      id: `a-${event.id}`,
      group: '告警中',
      label: event.rule_name,
      hint: event.client_name,
      icon: <HugeiconsIcon aria-hidden="true" icon={Alert} strokeWidth={1.5} className="text-rose" />,
      description: `已持续 ${formatDuration(event.created_at, null)}`,
      keywords: `${event.rule_name} ${event.client_name} ${event.metric} alert 告警`,
      searchOnly: index >= PREVIEW_ALERTS,
      run: () => go(`/system/alerts?event=${event.id}`),
    }));
    // Favourites first, then the list's own order.
    const servers = canManage
      ? [...(clients.data ?? [])].sort((a, b) => Number(b.isFavorite) - Number(a.isFavorite))
      : [];
    const clientItems = servers.map<Item>((client, index) => {
      const status = statusMeta[client.status];
      return {
        id: `c-${client.id}`,
        group: '客户端',
        label: client.name,
        hint: client.domain || client.ip || undefined,
        icon: <CountryFlag country={client.country} className="size-4" />,
        description: (
          <span className="flex items-center gap-1.5">
            <span
              aria-hidden="true"
              className={cn('size-1.5 rounded-full', status.tint ? tintClasses[status.tint].fill : 'bg-fg-4')}
            />
            {status.label}
          </span>
        ),
        keywords: [
          client.name,
          client.domain,
          client.ip,
          client.ipv6,
          client.hostname,
          client.group,
          client.provider,
          client.country,
          client.city,
          ...client.tags,
          'client 客户端',
        ]
          .filter(Boolean)
          .join(' '),
        searchOnly: index >= PREVIEW_CLIENTS,
        run: () => go(`/clients/${client.id}`),
      };
    });
    const actions: Item[] = [
      {
        id: 't-dark',
        group: '操作',
        label: '切换为深色主题',
        icon: <HugeiconsIcon aria-hidden="true" icon={Moon} strokeWidth={1.5} />,
        keywords: '主题 深色 暗色 theme dark',
        run: () => {
          setPreference('dark');
          onClose();
        },
      },
      {
        id: 't-light',
        group: '操作',
        label: '切换为浅色主题',
        icon: <HugeiconsIcon aria-hidden="true" icon={Sun} strokeWidth={1.5} />,
        keywords: '主题 浅色 亮色 theme light',
        run: () => {
          setPreference('light');
          onClose();
        },
      },
    ];
    return [...alerts, ...pages, ...clientItems, ...actions];
  })();

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items.filter((i) => !i.searchOnly);
    return items.filter((i) => i.keywords.toLowerCase().includes(q) || i.label.toLowerCase().includes(q));
  }, [items, query]);
  const groupNotes: Record<string, string | undefined> = {
    告警中: firing.data ? `${firing.data.total} 个` : undefined,
    客户端:
      canManage && clients.data && !query.trim() ? `共 ${clients.data.length} 台，输入名称、域名或 IP 搜索` : undefined,
  };

  // Reset the highlight while rendering when the result set changes, instead of an extra effect pass.
  const resultKey = `${filtered.length}:${query}`;
  const [shownKey, setShownKey] = useState(resultKey);
  if (shownKey !== resultKey) {
    setShownKey(resultKey);
    setActive(0);
  }

  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const groups = filtered.reduce<{ name: string; items: { item: Item; index: number }[] }[]>((acc, item, index) => {
    const last = acc[acc.length - 1];
    if (last && last.name === item.group) last.items.push({ item, index });
    else acc.push({ name: item.group, items: [{ item, index }] });
    return acc;
  }, []);

  return (
    <DialogOverlay
      open={open}
      onClose={onClose}
      ariaLabel="命令面板"
      initialFocus={inputRef}
      className="fixed top-[14vh] left-1/2 z-[70] w-[640px] max-w-[calc(100vw-2rem)] palette-in overflow-hidden rounded-card bg-overlay shadow-modal outline-none"
      onKeyDown={(e) => {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          setActive((a) => Math.min(a + 1, filtered.length - 1));
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          setActive((a) => Math.max(a - 1, 0));
        } else if (e.key === 'Enter') {
          e.preventDefault();
          filtered[active]?.run();
        }
      }}
    >
      <div className="flex h-12 items-center gap-2.5 px-4 shadow-[inset_0_-1px_0_var(--line-subtle)]">
        <HugeiconsIcon aria-hidden="true" icon={Search} className="size-4 shrink-0 text-fg-3" strokeWidth={1.5} />
        <input
          ref={inputRef}
          role="combobox"
          aria-label="搜索页面、客户端、告警与操作"
          aria-expanded
          aria-controls="palette-list"
          aria-activedescendant={filtered[active] ? `palette-${filtered[active].id}` : undefined}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="搜索页面、客户端或告警…"
          className="h-full min-w-0 flex-1 bg-transparent text-14 text-fg outline-none placeholder:text-fg-3"
        />
        <Kbd variant="flat">esc</Kbd>
      </div>
      <div
        ref={listRef}
        id="palette-list"
        role="listbox"
        aria-label="搜索结果"
        className="max-h-[min(52vh,440px)] overflow-y-auto p-1.5"
      >
        {filtered.length === 0 && (
          <p className="px-3 py-8 text-center text-13 text-fg-3">没有找到与“{query}”匹配的结果。</p>
        )}
        {groups.map((g) => (
          <div key={g.name} className="pb-1">
            <div className="flex items-baseline gap-2 px-2.5 pt-2 pb-1 text-11">
              <span className="font-medium text-fg-3">{g.name}</span>
              {groupNotes[g.name] && <span className="truncate text-fg-4 tnum">{groupNotes[g.name]}</span>}
            </div>
            {g.items.map(({ item, index }) => (
              // biome-ignore lint/a11y/useFocusableInteractive: options are driven by aria-activedescendant from the input
              <div
                key={item.id}
                id={`palette-${item.id}`}
                role="option"
                aria-selected={index === active}
                data-index={index}
                onMouseMove={() => setActive(index)}
                onClick={item.run}
                className={cn(
                  'flex h-9 cursor-default items-center gap-2.5 rounded-control px-2.5 text-13 text-fg',
                  index === active && 'bg-hover',
                )}
              >
                <span className="flex size-4 shrink-0 items-center justify-center text-fg-3 [&>svg]:size-4">
                  {item.icon}
                </span>
                <span className="min-w-0 flex-1 truncate">
                  {item.label}
                  {item.hint && <span className="ml-2 text-12 text-fg-3">{item.hint}</span>}
                </span>
                {item.description && (
                  <span
                    className={cn(
                      'max-w-[45%] shrink-0 truncate text-12 tnum max-sm:hidden',
                      index === active ? 'text-fg-3' : 'text-fg-4',
                    )}
                  >
                    {item.description}
                  </span>
                )}
                {item.trailing}
              </div>
            ))}
          </div>
        ))}
      </div>
      <div className="flex h-9 items-center gap-3 px-3 text-11 text-fg-3 shadow-[inset_0_1px_0_var(--line-subtle)]">
        <span className="flex items-center gap-1">
          <Keys variant="flat" keys={['↑', '↓']} /> 选择
        </span>
        <span className="flex items-center gap-1">
          <Kbd variant="flat">↵</Kbd> 打开
        </span>
        <span className="flex items-center gap-1">
          <Kbd variant="flat">esc</Kbd> 关闭
        </span>
      </div>
    </DialogOverlay>
  );
}
