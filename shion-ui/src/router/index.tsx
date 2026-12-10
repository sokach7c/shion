import { lazy } from 'react';
import { createBrowserRouter, redirect } from 'react-router';
import { PERMISSIONS } from '@/constants/permissions';
import Layout from '@/layout';
import { UserLayout } from '@/layout/user-layout';
import { useAuthStore } from '@/stores/auth';
import type { RouteObject } from '@/types/router';
import { consoleBase } from '@/utils/base-path';
import { CheckingSession, LayoutErrorBoundary, lazyLoad, RootErrorBoundary, SessionGate } from './components';
import type { GuardFallback } from './loaders';
import { authLoader, guestLoader, permissionLoader, setupLoader } from './loaders';
import routes, { userRoutes } from './routes';

/**
 * Gives every route that declares `handle.permission` a guard loader. Parent groups guard their
 * whole subtree; React Router runs all matched loaders before rendering any of them.
 */
function withPermissionLoaders(list: RouteObject[], fallback: GuardFallback = 'forbidden'): RouteObject[] {
  return list.map((route) => {
    const permission = route.handle?.permission;
    const children = route.children ? withPermissionLoaders(route.children as RouteObject[], fallback) : undefined;
    return {
      ...route,
      ...(permission && !route.loader ? { loader: permissionLoader(permission, fallback) } : {}),
      ...(children ? { children } : {}),
    } as RouteObject;
  });
}

const tree: RouteObject[] = [
  {
    path: '/setup',
    loader: setupLoader,
    hydrateFallbackElement: <CheckingSession />,
    errorElement: <RootErrorBoundary />,
    element: lazyLoad(
      lazy(() => import('@/pages/setup')),
      'screen',
    ),
  },
  {
    path: '/login',
    loader: guestLoader,
    hydrateFallbackElement: <CheckingSession />,
    errorElement: <RootErrorBoundary />,
    element: lazyLoad(
      lazy(() => import('@/pages/login')),
      'screen',
    ),
  },
  {
    // Signed-in root: the loader admits verified sessions, the gate hides content between navigations.
    id: 'session',
    loader: authLoader,
    hydrateFallbackElement: <CheckingSession />,
    errorElement: <RootErrorBoundary />,
    element: <SessionGate />,
    children: [
      {
        element: <UserLayout />,
        loader: permissionLoader(PERMISSIONS.profileView, 'redirect'),
        children: withPermissionLoaders(userRoutes, 'redirect'),
      },
      {
        path: '/403',
        element: lazyLoad(
          lazy(() => import('@/pages/common/exception-403')),
          'screen',
        ),
      },
      {
        path: '/404',
        element: lazyLoad(
          lazy(() => import('@/pages/common/exception-404')),
          'screen',
        ),
      },
      {
        path: '*',
        loader: () => redirect('/404'),
      },
      {
        // The console layout. Accounts without it land on their own home page instead.
        path: '/',
        loader: permissionLoader(PERMISSIONS.console, 'redirect'),
        element: <Layout />,
        children: [
          {
            // Errors from console pages (403, failed chunks) render inside the layout.
            id: 'console',
            errorElement: <LayoutErrorBoundary />,
            children: withPermissionLoaders(routes, 'redirect'),
          },
        ],
      },
    ],
  },
];

const router = createBrowserRouter(tree as Parameters<typeof createBrowserRouter>[0], {
  basename: consoleBase || '/',
});

/*
 * Loaders only run on navigation. Sign-in, sign-out, expiry, cross-tab changes and permission
 * updates all land in the auth store, so re-run the matched guards whenever its outcome changes.
 */
const unsubscribe = useAuthStore.subscribe((state, previous) => {
  if (state.status === 'checking') return;
  if (
    state.status !== previous.status ||
    state.sessionEpoch !== previous.sessionEpoch ||
    state.permissions !== previous.permissions ||
    state.user?.enabled !== previous.user?.enabled
  ) {
    void router.revalidate();
  }
});
import.meta.hot?.dispose(unsubscribe);

export default router;
