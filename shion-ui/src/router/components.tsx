import {
  Alert02Icon as Alert,
  CloudOffIcon as CloudOff,
  LockKeyholeIcon as LockKeyhole,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import type { FC, ReactNode } from 'react';
import { Suspense } from 'react';
import { isRouteErrorResponse, Outlet, useNavigate, useRouteError } from 'react-router';
import { ExceptionView } from '@/components/feedback/exception-view';
import { PageLoading, ScreenLoading } from '@/components/feedback/loading';
import { Button } from '@/components/ui/button';
import { Topbar } from '@/layout/components/topbar';
import { useAuthStore } from '@/stores/auth';
import { homePathFor } from '@/utils/permissions';
import type { GuardError } from './loaders';

function guardError(error: unknown): GuardError | null {
  if (!isRouteErrorResponse(error)) return null;
  const payload = error.data as Partial<GuardError> | undefined;
  if (error.status === 403) return { reason: 'forbidden' };
  if (error.status === 503 && payload?.reason === 'unreachable')
    return { reason: 'unreachable', message: payload.message ?? '服务暂时不可用，请稍后重试。' };
  return null;
}

/**
 * Element of the signed-in root route. Loaders only run on navigation, so when the session ends or
 * is being rechecked between navigations, protected content is hidden at once; the revalidation
 * triggered by the auth store then redirects or re-admits.
 */
export function SessionGate() {
  const allowed = useAuthStore((state) => state.can());
  return allowed ? <Outlet /> : <CheckingSession />;
}

/**
 * Lazy page with its loading placeholder. The wrapper only mounts once the chunk has loaded, so
 * the `page-in` transition plays when the real page appears rather than under the placeholder.
 * `panel` pages render inside the console layout; `screen` pages own the whole viewport.
 */
export function lazyLoad(Component: FC, layout: 'panel' | 'screen' = 'panel'): ReactNode {
  return (
    <Suspense fallback={layout === 'panel' ? <PageLoading /> : <ScreenLoading />}>
      <div className={layout === 'panel' ? 'flex h-full min-h-0 page-in flex-col' : 'page-in'}>
        <Component />
      </div>
    </Suspense>
  );
}

/** Shown while the HttpOnly session is verified, before the first loaders settle. */
export function CheckingSession() {
  return <ScreenLoading label="正在验证登录状态…" />;
}

function Forbidden() {
  const permissions = useAuthStore((state) => state.permissions);
  const navigate = useNavigate();
  return (
    <ExceptionView
      code="403"
      icon={<HugeiconsIcon aria-hidden="true" icon={LockKeyhole} strokeWidth={1.5} />}
      title="没有权限访问此页面"
      description="当前账号的角色不包含这项功能。如需开通，请联系管理员。"
      actions={
        <Button variant="outline" onClick={() => navigate(homePathFor(permissions))}>
          返回首页
        </Button>
      }
    />
  );
}

/** Anything else: a failed page chunk after a deploy, or a render error. Never shows a stack. */
function Unexpected({ error }: { error: unknown }) {
  const chunk =
    error instanceof Error &&
    /dynamically imported module|Importing a module script failed|Failed to fetch/i.test(error.message);
  return (
    <ExceptionView
      icon={<HugeiconsIcon aria-hidden="true" icon={Alert} strokeWidth={1.5} />}
      title={chunk ? '页面资源加载失败' : '页面出现错误'}
      description={
        chunk
          ? '前端可能刚刚更新，刷新后即可载入新版本。'
          : '页面渲染时出现异常，刷新后重试；如果反复出现，请联系管理员。'
      }
      actions={
        <Button variant="primary" onClick={() => window.location.reload()}>
          刷新页面
        </Button>
      }
    />
  );
}

function Unreachable({ message }: { message: string }) {
  const retry = useAuthStore((state) => state.retry);
  const forget = useAuthStore((state) => state.forget);
  return (
    <ExceptionView
      icon={<HugeiconsIcon aria-hidden="true" icon={CloudOff} strokeWidth={1.5} />}
      title="无法验证登录状态"
      description={message}
      actions={
        <>
          <Button variant="primary" onClick={() => void retry()}>
            重试
          </Button>
          <Button variant="ghost" onClick={() => forget('signed-out')}>
            重新登录
          </Button>
        </>
      }
    />
  );
}

/** Boundary for full-screen routes and the signed-in root. */
export function RootErrorBoundary() {
  const error = useRouteError();
  const guard = guardError(error);
  return (
    <main className="flex min-h-svh page-in flex-col bg-canvas">
      {guard?.reason === 'unreachable' ? (
        <Unreachable message={guard.message} />
      ) : guard?.reason === 'forbidden' ? (
        <Forbidden />
      ) : (
        <Unexpected error={error} />
      )}
    </main>
  );
}

/** Boundary for pages inside the console layout: the sidebar stays, the page area explains. */
export function LayoutErrorBoundary() {
  const error = useRouteError();
  const guard = guardError(error);
  return (
    <div className="flex h-full min-h-0 page-in flex-col">
      <Topbar crumbs={[{ label: guard?.reason === 'forbidden' ? '无权访问' : '页面错误' }]} />
      {guard?.reason === 'forbidden' ? (
        <Forbidden />
      ) : guard?.reason === 'unreachable' ? (
        <Unreachable message={guard.message} />
      ) : (
        <Unexpected error={error} />
      )}
    </div>
  );
}
