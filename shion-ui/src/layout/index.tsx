import { XIcon as X } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { lazy, Suspense, useEffect } from 'react';
import { Outlet, useLocation, useMatches } from 'react-router';
import { IconButton } from '@/components/ui/button';
import { DialogOverlay } from '@/components/ui/dialog';
import { PERMISSIONS } from '@/constants/permissions';
import { useOpenSession } from '@/hooks/use-dialog-content';
import { useHotkey } from '@/hooks/use-hotkey';
import { useMediaQuery } from '@/hooks/use-media-query';
import { Sidebar, SidebarContent } from '@/layout/components/sidebar';
import { useAuthStore } from '@/stores/auth';
import { useLayoutStore } from '@/stores/layout';
import type { RouteHandle } from '@/types/router';
import { setDocumentTitle } from '@/utils/title';

// 命令面板与全局接入弹窗按需载入：首次打开时才下载对应代码，之后保持挂载。
const CommandPalette = lazy(() =>
  import('@/layout/components/command-palette').then((module) => ({ default: module.CommandPalette })),
);
const ClientCreateHost = lazy(() =>
  // biome-ignore lint/style/noRestrictedImports: 控制台外壳按需挂载客户端接入弹窗（与路由一样属于组合根），懒加载保持页面代码分包。
  import('@/pages/clients/client-create-host').then((module) => ({
    default: module.ClientCreateHost,
  })),
);

/**
 * Two-pane layout: fixed-width navigation rail plus a rounded-xs content panel.
 * Owns global overlays (command palette, mobile nav) and
 * the keyboard shortcuts that open them.
 */
export default function Layout() {
  const { pathname } = useLocation();
  const matches = useMatches();
  const isDesktop = useMediaQuery('(min-width: 64rem)');
  const palette = useLayoutStore((state) => state.palette);
  const navOpen = useLayoutStore((state) => state.navOpen);
  const clientCreate = useLayoutStore((state) => state.clientCreate);
  const paletteLoaded = useOpenSession(palette.open) > 0;
  const closeNav = useLayoutStore((state) => state.closeNav);
  const canManage = useAuthStore((state) => state.can(PERMISSIONS.systemManage));

  useEffect(
    () => () => {
      useLayoutStore.getState().reset();
    },
    [],
  );

  // Routes with a static title set it here; detail pages set their own.
  const routeTitle = (matches.at(-1)?.handle as RouteHandle | undefined)?.title;
  const pageKey = matches.at(-1)?.id ?? pathname;
  useEffect(() => {
    if (routeTitle !== undefined && pathname) setDocumentTitle(routeTitle);
  }, [routeTitle, pathname]);

  useEffect(() => {
    if (isDesktop) closeNav();
  }, [isDesktop, closeNav]);

  useHotkey(
    'meta+k',
    (e) => {
      e.preventDefault();
      useLayoutStore.getState().togglePalette();
    },
    { allowInInputs: true },
  );

  return (
    <>
      <div className="flex h-dvh w-full overflow-hidden bg-canvas">
        <a
          href="#main"
          onClick={(e) => {
            // Move focus without adding a history entry or scrolling the layout.
            e.preventDefault();
            document.getElementById('main')?.focus();
          }}
          className="sr-only z-50 rounded-control bg-overlay px-3 py-2 text-13 text-fg shadow-popover focus:not-sr-only focus:fixed focus:top-3 focus:left-3"
        >
          跳转到主要内容
        </a>
        <Sidebar />
        <main
          id="main"
          tabIndex={-1}
          data-focus-ring="none"
          className="relative my-[var(--layout-gap)] mr-[var(--layout-gap)] ml-[var(--layout-gap)] min-w-0 flex-1 overflow-hidden rounded-panel bg-surface shadow-panel lg:ml-0"
        >
          {/* 按命中的路由重新挂载；页面切换动画由 lazyLoad 在页面代码载入后播放，同一路由内的参数变化不会重放 */}
          <div key={pageKey} className="flex h-full min-h-0 flex-col">
            <Outlet />
          </div>
        </main>
      </div>

      <DialogOverlay
        open={navOpen}
        onClose={closeNav}
        ariaLabel="导航菜单"
        backdropClassName="z-[65] lg:hidden"
        className="fixed inset-y-0 left-0 z-[65] w-[var(--sidebar-w)] rise-in shadow-modal outline-none lg:hidden"
      >
        <nav aria-label="主导航" className="flex h-full flex-col bg-canvas px-2 pt-2 pb-2">
          <IconButton label="关闭导航" className="absolute top-2 -right-9 text-fg" onClick={closeNav}>
            <HugeiconsIcon aria-hidden="true" icon={X} strokeWidth={1.5} />
          </IconButton>
          <SidebarContent onNavigate={closeNav} />
        </nav>
      </DialogOverlay>

      {paletteLoaded && (
        <Suspense fallback={null}>
          <CommandPalette
            open={palette.open}
            initialQuery={palette.query}
            onClose={() => useLayoutStore.getState().closePalette()}
          />
        </Suspense>
      )}
      {canManage && clientCreate > 0 && (
        <Suspense fallback={null}>
          <ClientCreateHost />
        </Suspense>
      )}
    </>
  );
}
