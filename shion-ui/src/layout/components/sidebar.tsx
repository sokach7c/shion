import type { SunriseIcon as Sunrise } from '@hugeicons/core-free-icons';
import {
  CommandIcon as Command,
  KeyRoundIcon as KeyRound,
  LogOutIcon as LogOut,
  MonitorIcon as Monitor,
  MoonIcon as Moon,
  RssIcon as Rss,
  Search01Icon as Search,
  Settings02Icon as Settings2,
  SquarePenIcon as SquarePen,
  Sun01Icon as Sun,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useTheme } from 'next-themes';
import type { ReactNode } from 'react';
import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { BrandLockup } from '@/components/display/brand-mark';
import { UserAvatar } from '@/components/display/user-avatar';
import { IconButton } from '@/components/ui/button';
import { Kbd } from '@/components/ui/kbd';
import type { MenuEntry } from '@/components/ui/menu';
import { Menu } from '@/components/ui/menu';
import { PERMISSIONS } from '@/constants/permissions';
import { ChangePasswordDialog } from '@/features/account/change-password-dialog';
import { getRouteNavigation, getRouteNavigationTree, isNavigationActive } from '@/layout/utils/navigation';
import { cn } from '@/lib/utils';
import { useAuthStore, useControllerBuild } from '@/stores/auth';
import { useLayoutActions } from '@/stores/layout';
import type { NavigationItem, NavigationNode } from '@/types/router';
import { personalSubscriptionPath } from '@/utils/base-path';
import { displayName } from '@/utils/user';
import { FavoriteClients } from './favorite-clients';

function NavLink({
  href,
  icon,
  label,
  active,
  onNavigate,
}: {
  href: string;
  icon?: ReactNode;
  label: string;
  active: boolean;
  onNavigate?: () => void;
}) {
  return (
    <Link
      to={href}
      aria-current={active ? 'page' : undefined}
      onClick={onNavigate}
      className={cn(
        'group relative flex h-7 items-center gap-2 rounded-control pr-1.5 pl-2 text-13 transition-colors duration-100 outline-none',
        active ? 'bg-selected text-fg' : 'text-fg-2 hover:bg-hover hover:text-fg',
      )}
    >
      {icon}
      <span className="flex-1 truncate">{label}</span>
    </Link>
  );
}

function RouteMenuNode({
  depth = 0,
  node,
  pathname,
  onNavigate,
}: {
  depth?: number;
  node: NavigationNode;
  pathname: string;
  onNavigate?: () => void;
}) {
  if ('children' in node) {
    return (
      <div className={depth ? 'mt-1 ml-3 border-l border-line pl-2' : 'mt-4'}>
        <div className="flex h-7 items-center pr-1 pl-2">
          <span className="text-11 font-medium text-fg-3">{node.label}</span>
        </div>
        <div className="flex flex-col gap-px">
          {node.children.map((child) => (
            <RouteMenuNode
              key={'children' in child ? child.id : child.href}
              depth={depth + 1}
              node={child}
              pathname={pathname}
              onNavigate={onNavigate}
            />
          ))}
        </div>
      </div>
    );
  }
  if (node.placement === 'account') return null;
  const active = isNavigationActive(node, pathname);
  return (
    <NavLink
      href={node.href}
      label={node.label}
      icon={navIcon(node.icon, active)}
      active={active}
      onNavigate={onNavigate}
    />
  );
}

function navIcon(Icon: typeof Sunrise, active: boolean) {
  return (
    <HugeiconsIcon
      aria-hidden="true"
      icon={Icon}
      className={cn('size-4 shrink-0', active ? 'text-fg' : 'text-fg-3 group-hover:text-fg-2')}
      strokeWidth={1.5}
    />
  );
}

export function SidebarContent({ onNavigate }: { onNavigate?: () => void }) {
  const { pathname: path } = useLocation();
  const { openPalette, requestClientCreate } = useLayoutActions();
  const { theme: preference = 'system', setTheme: setPreference } = useTheme();
  const user = useAuthStore((state) => state.user);
  const permissions = useAuthStore((state) => state.permissions);
  const logout = useAuthStore((state) => state.logout);
  const canManage = permissions.includes(PERMISSIONS.systemManage);
  const build = useControllerBuild();
  const navigate = useNavigate();
  const [passwordOpen, setPasswordOpen] = useState(false);

  const navigation = getRouteNavigation(permissions);
  const tree = getRouteNavigationTree(permissions);
  const rootItems = tree.filter(
    (item): item is NavigationItem => !('children' in item) && item.placement === 'sidebar',
  );
  const sections = tree.filter((item) => 'children' in item);

  const themeItem = (id: 'system' | 'dark' | 'light', label: string, Icon: typeof Sun): MenuEntry => ({
    id,
    label,
    icon: <HugeiconsIcon aria-hidden="true" icon={Icon} strokeWidth={1.5} />,
    checked: preference === id,
    onSelect: () => setPreference(id),
  });

  const accountEntries: MenuEntry[] = [
    { type: 'label', label: '主题' },
    themeItem('system', '跟随系统', Monitor),
    themeItem('dark', '深色', Moon),
    themeItem('light', '浅色', Sun),
    { type: 'separator' },
    {
      id: 'commands',
      label: '命令面板',
      icon: <HugeiconsIcon aria-hidden="true" icon={Command} strokeWidth={1.5} />,
      trailing: <Kbd variant="flat">⌘K</Kbd>,
      onSelect: () => openPalette(),
    },
    { type: 'separator' },
    ...navigation
      .filter((item) => item.placement === 'account')
      .map<MenuEntry>((item) => ({
        id: item.href,
        label: item.label,
        icon: <HugeiconsIcon aria-hidden="true" icon={item.icon} strokeWidth={1.5} />,
        onSelect: () => {
          onNavigate?.();
          navigate(item.href);
        },
      })),
    {
      id: 'my-subscription',
      label: '我的订阅',
      icon: <HugeiconsIcon aria-hidden="true" icon={Rss} strokeWidth={1.5} />,
      onSelect: () => navigate(personalSubscriptionPath),
    },
    {
      id: 'password',
      label: '修改密码',
      icon: <HugeiconsIcon aria-hidden="true" icon={KeyRound} strokeWidth={1.5} />,
      onSelect: () => setPasswordOpen(true),
    },
    {
      id: 'signout',
      label: '退出登录',
      icon: <HugeiconsIcon aria-hidden="true" icon={LogOut} strokeWidth={1.5} />,
      onSelect: () => void logout(),
    },
  ];

  return (
    <>
      <div className="flex items-center gap-1">
        <Link
          to="/"
          onClick={onNavigate}
          className="flex h-8 min-w-0 flex-1 items-center rounded-control pr-2 pl-1.5 outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
        >
          <BrandLockup size={20} />
          {build && (
            <span
              className="ml-2 truncate rounded-xs bg-inset px-1.5 py-0.5 font-mono text-11 text-fg-3"
              title={`主控 ${build.detail}`}
            >
              {build.badge}
            </span>
          )}
        </Link>
        {canManage && (
          <IconButton
            label="接入服务器"
            title="接入服务器"
            onClick={() => {
              onNavigate?.();
              requestClientCreate();
            }}
          >
            <HugeiconsIcon aria-hidden="true" icon={SquarePen} strokeWidth={1.5} />
          </IconButton>
        )}
      </div>

      <button
        type="button"
        onClick={() => openPalette()}
        className="mt-2 flex h-8 w-full items-center gap-2 rounded-control bg-surface px-2 text-13 text-fg-3 shadow-[inset_0_0_0_1px_var(--line-subtle)] transition-[box-shadow,color] duration-100 outline-none hover:text-fg-2 hover:shadow-[inset_0_0_0_1px_var(--line)]"
      >
        <HugeiconsIcon aria-hidden="true" icon={Search} className="size-4" strokeWidth={1.5} />
        <span className="flex-1 text-left">搜索页面或操作…</span>
        <Kbd>⌘K</Kbd>
      </button>

      <div className="mt-3 no-scrollbar flex min-h-0 flex-1 flex-col overflow-y-auto">
        <div className="flex flex-col gap-px">
          {rootItems.map((item) => {
            const active = isNavigationActive(item, path);
            return (
              <NavLink
                key={item.href}
                href={item.href}
                active={active}
                icon={navIcon(item.icon, active)}
                label={item.label}
                onNavigate={onNavigate}
              />
            );
          })}
        </div>

        {sections.map((section) => (
          <RouteMenuNode key={section.id} node={section} pathname={path} onNavigate={onNavigate} />
        ))}

        {canManage && <FavoriteClients onNavigate={onNavigate} />}
      </div>

      <div className="pt-2">
        <Menu
          side="top"
          align="start"
          width={224}
          entries={accountEntries}
          header={
            <>
              <div className="truncate px-2 pt-2 pb-1 text-12 font-normal text-fg-3">
                {user ? `@${user.username}` : ''}
                {build && <div className="mt-1 truncate font-mono text-11">主控 {build.detail}</div>}
              </div>
              <hr className="-mx-1 my-1 h-px border-0 bg-line-subtle" />
            </>
          }
          trigger={
            <button
              type="button"
              className="flex h-10 w-full items-center gap-2.5 rounded-control px-2 text-left transition-colors duration-100 outline-none hover:bg-hover data-popup-open:bg-hover"
            >
              {user && (
                <>
                  <UserAvatar name={displayName(user)} src={user.avatar} size={24} />
                  <span className="flex min-w-0 flex-1 flex-col text-left">
                    <span className="truncate text-13 leading-4 font-medium text-fg">{displayName(user)}</span>
                    <span className="truncate text-12 leading-4 text-fg-3" title={user.email || undefined}>
                      {user.email || '未设置邮箱'}
                    </span>
                  </span>
                </>
              )}
              <HugeiconsIcon
                aria-hidden="true"
                icon={Settings2}
                className="size-4 shrink-0 text-fg-3"
                strokeWidth={1.5}
              />
              <span className="sr-only">账户与设置</span>
            </button>
          }
        />
      </div>
      <ChangePasswordDialog open={passwordOpen} onClose={() => setPasswordOpen(false)} />
    </>
  );
}

export function Sidebar() {
  return (
    <nav aria-label="主导航" className="hidden h-full w-[var(--sidebar-w)] shrink-0 flex-col px-2 pt-2 pb-2 lg:flex">
      <SidebarContent />
    </nav>
  );
}
