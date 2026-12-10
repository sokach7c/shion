import { Outlet, useMatches, useNavigate } from 'react-router';
import type { MenuEntry } from '@/components/ui/menu';
import { PERMISSIONS } from '@/constants/permissions';
import { useDocumentTitle } from '@/hooks/use-document-title';
import { useAuthStore } from '@/stores/auth';
import { PortalLayout } from './portal-layout';

/** 用户端外壳：页头只有品牌、当前页面名和账号菜单（管理端入口、主题、退出），不再提供页面导航。 */
export function UserLayout() {
  const navigate = useNavigate();
  const matches = useMatches();
  const can = useAuthStore((s) => s.can);
  const title = [...matches]
    .reverse()
    .map((m) => (m.handle as { title?: string } | undefined)?.title)
    .find(Boolean);
  useDocumentTitle(title ?? '我的订阅');
  const entries: MenuEntry[] = can(PERMISSIONS.console)
    ? [{ id: 'console', label: '进入管理端', onSelect: () => navigate('/dashboard') }, { type: 'separator' }]
    : [];
  return (
    <PortalLayout mode="account" label={title ?? '我的订阅'} accountEntries={entries}>
      <Outlet />
    </PortalLayout>
  );
}
