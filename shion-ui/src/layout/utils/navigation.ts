import { matchPath, resolvePath } from 'react-router';
import type { Permission } from '@/constants/permissions';
import routes, { userRoutes } from '@/router/routes';
import type { NavigationItem, NavigationNode, RouteObject } from '@/types/router';
import { hasPermission } from '@/utils/permissions';

/** Preserve route groups and inherited permissions in the menu tree. */
export function getRouteNavigationTree(
  permissions: readonly Permission[],
  list: readonly RouteObject[] = [...routes, ...userRoutes],
  parentPath = '/',
): NavigationNode[] {
  return [...list]
    .sort((a, b) => (a.handle?.menu?.order ?? 0) - (b.handle?.menu?.order ?? 0))
    .flatMap<NavigationNode>((route) => {
      const handle = route.handle;
      if (handle?.hidden || !hasPermission(permissions, handle?.permission)) return [];
      const path = resolvePath(route.path ?? '', parentPath).pathname;
      const menu = handle?.menu;
      const label = menu?.label ?? handle?.title;
      const children = route.children ? getRouteNavigationTree(permissions, route.children as RouteObject[], path) : [];
      if (route.children && label) {
        return children.length ? [{ id: route.id ?? path, label, children }] : [];
      }
      const href = menu?.href ?? path;
      if (!menu || !label || /[:*]/.test(href)) return children;
      return [
        {
          href,
          label,
          icon: menu.icon,
          matchPath: path,
          keywords: menu.keywords ?? `${label} ${href}`,
          description: menu.description,
          placement: menu.placement ?? 'sidebar',
        },
        ...children,
      ];
    });
}

/** Command search uses the leaves of the same route tree. */
export function getRouteNavigation(permissions: readonly Permission[]): NavigationItem[] {
  const flatten = (nodes: NavigationNode[]): NavigationItem[] =>
    nodes.flatMap((node) => ('children' in node ? flatten(node.children) : [node]));
  return flatten(getRouteNavigationTree(permissions));
}

export function isNavigationActive(item: NavigationItem, pathname: string) {
  return matchPath({ path: item.matchPath, end: item.end ?? true }, pathname) !== null;
}
