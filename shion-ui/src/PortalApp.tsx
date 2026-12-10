import { useEffect } from 'react';
import { AppProviders } from '@/app-providers';
import { ScreenLoading } from '@/components/feedback/loading';
import { Button } from '@/components/ui/button';
import { PortalLayout } from '@/layout/portal-layout';
import MySubscriptionPage from '@/pages/my-subscription';
import { startAuthSession, useAuthStore } from '@/stores/auth';

export default function PortalApp() {
  useEffect(startAuthSession, []);
  const status = useAuthStore((state) => state.status);
  const retry = useAuthStore((state) => state.retry);
  return (
    <AppProviders>
      {status === 'authenticated' ? (
        <PortalLayout mode="portal">
          <MySubscriptionPage />
        </PortalLayout>
      ) : status === 'checking' ? (
        <ScreenLoading label="正在验证会话…" />
      ) : (
        <main className="grid min-h-svh place-content-center gap-4 p-6 text-center">
          <h1>{status === 'unreachable' ? '暂时无法验证会话' : '订阅站会话已结束'}</h1>
          {status === 'unreachable' ? (
            <Button onClick={() => void retry()}>重试</Button>
          ) : (
            <p>请重新打开管理员提供的订阅站链接。</p>
          )}
        </main>
      )}
    </AppProviders>
  );
}
