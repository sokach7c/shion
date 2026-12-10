import {
  ArrowDown01Icon as ChevronDown,
  LogOutIcon as LogOut,
  MonitorIcon as Monitor,
  MoonIcon as Moon,
  Sun01Icon as Sun,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useTheme } from 'next-themes';
import { type ReactNode, useState } from 'react';
import { BrandLockup } from '@/components/display/brand-mark';
import { UserAvatar } from '@/components/display/user-avatar';
import type { MenuEntry } from '@/components/ui/menu';
import { Menu } from '@/components/ui/menu';
import { useDocumentTitle } from '@/hooks/use-document-title';
import { PortalBackdrop } from '@/layout/components/portal-backdrop';
import { useAuthStore } from '@/stores/auth';
import { displayName } from '@/utils/user';

const menuIcon = (icon: typeof Sun) => <HugeiconsIcon aria-hidden="true" icon={icon} strokeWidth={1.5} />;

export function PortalLayout({
  mode,
  children,
  label,
  accountEntries = [],
}: {
  mode: 'account' | 'portal';
  children?: ReactNode;
  /** Section name next to the brand in account mode (the portal always shows 订阅门户). */
  label?: string;
  accountEntries?: MenuEntry[];
}) {
  const user = useAuthStore((state) => state.user);
  const logout = useAuthStore((state) => state.logout);
  const { theme = 'system', setTheme } = useTheme();
  const [leaving, setLeaving] = useState(false);

  useDocumentTitle(mode === 'portal' ? '订阅门户' : undefined);

  const themeItem = (id: string, label: string, icon: typeof Sun): MenuEntry => ({
    id: `theme-${id}`,
    label,
    icon: menuIcon(icon),
    checked: theme === id,
    onSelect: () => setTheme(id),
  });
  async function signOut() {
    setLeaving(true);
    await logout();
    setLeaving(false);
  }

  const entries: MenuEntry[] = [
    ...accountEntries,
    { type: 'label', label: '主题' },
    themeItem('system', '跟随系统', Monitor),
    themeItem('light', '浅色', Sun),
    themeItem('dark', '深色', Moon),
    { type: 'separator' },
    {
      id: 'logout',
      label: leaving ? '退出中…' : mode === 'portal' ? '退出订阅门户' : '退出登录',
      icon: menuIcon(LogOut),
      disabled: leaving,
      onSelect: () => void signOut(),
    },
  ];

  return (
    <div lang="zh-CN" className="relative isolate flex h-dvh flex-col overflow-hidden bg-canvas text-fg">
      {/* 背景：向下渐隐的方格线 + 漂移的虚化光斑与信号环 */}
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10">
        <div
          className="absolute inset-0 bg-[length:36px_36px] min-[901px]:bg-[length:48px_48px]"
          style={{
            backgroundImage:
              'linear-gradient(color-mix(in oklab, var(--fg-1) 4%, transparent) 1px, transparent 1px), linear-gradient(90deg, color-mix(in oklab, var(--fg-1) 4%, transparent) 1px, transparent 1px)',
            maskImage: 'linear-gradient(to bottom, black, black 55%, transparent)',
            WebkitMaskImage: 'linear-gradient(to bottom, black, black 55%, transparent)',
          }}
        />
        <PortalBackdrop />
      </div>

      <a
        href="#subscription-content"
        onClick={(event) => {
          event.preventDefault();
          document.getElementById('subscription-content')?.focus();
        }}
        className="sr-only z-20 rounded-control bg-surface px-4 py-2 text-13 focus:not-sr-only focus:absolute focus:top-2 focus:left-2"
      >
        跳转到订阅内容
      </a>

      <header className="relative shrink-0 border-b border-line bg-canvas/95 pt-[env(safe-area-inset-top)]">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-5 py-3.5 sm:px-8">
          <div className="flex items-center gap-3 rounded-control outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]">
            <BrandLockup size={22} />
            <span className="border-l border-line pl-3 text-12 text-fg-3">
              {mode === 'portal' ? '订阅门户' : (label ?? '我的订阅')}
            </span>
          </div>
          {user && (
            <Menu
              align="end"
              width={208}
              entries={entries}
              header={
                user.email ? (
                  <>
                    <div className="truncate px-2 pt-2 pb-1 text-12 text-fg-3">{user.email}</div>
                    <hr className="-mx-1 my-1 h-px border-0 bg-line-subtle" />
                  </>
                ) : undefined
              }
              trigger={
                <button
                  type="button"
                  aria-label="账号菜单"
                  className="flex h-8 max-w-48 items-center gap-2 rounded-control pr-2 pl-1.5 transition-colors duration-100 outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-[var(--focus)] data-popup-open:bg-hover"
                >
                  <UserAvatar name={displayName(user)} src={user.avatar} size={24} />
                  <span className="truncate text-12 text-fg-2">{displayName(user)}</span>
                  <HugeiconsIcon
                    aria-hidden="true"
                    icon={ChevronDown}
                    className="size-3 shrink-0 text-fg-3"
                    strokeWidth={1.75}
                  />
                </button>
              }
            />
          )}
        </div>
      </header>

      <main id="subscription-content" tabIndex={-1} className="relative min-h-0 flex-1 overflow-y-auto outline-none">
        <div className="mx-auto max-w-6xl px-5 py-10 sm:px-8 sm:py-14">{children}</div>
      </main>

      <footer className="relative shrink-0 border-t border-line bg-canvas/95 pb-[env(safe-area-inset-bottom)]">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-x-3 gap-y-1 px-5 py-2 text-12 text-fg-3 sm:px-8">
          <span>Shion · 个人订阅门户</span>
          <span>仅展示当前账户的套餐与用量</span>
        </div>
      </footer>
    </div>
  );
}
