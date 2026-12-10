import { LockKeyholeIcon as LockKeyhole } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useNavigate } from 'react-router';
import { ExceptionView } from '@/components/feedback/exception-view';
import { Button } from '@/components/ui/button';
import { useDocumentTitle } from '@/hooks/use-document-title';
import { useAuthStore } from '@/stores/auth';
import { homePathFor } from '@/utils/permissions';

/** A safe landing page for signed-in accounts without access to any application home. */
export default function Exception403() {
  const permissions = useAuthStore((state) => state.permissions);
  const logout = useAuthStore((state) => state.logout);
  const navigate = useNavigate();
  const home = homePathFor(permissions);
  useDocumentTitle('无权访问');
  return (
    <main className="flex min-h-svh flex-col bg-canvas">
      <ExceptionView
        code="403"
        icon={<HugeiconsIcon aria-hidden="true" icon={LockKeyhole} strokeWidth={1.5} />}
        title="没有权限访问此页面"
        description="当前账号没有可访问的页面权限。如需开通，请联系管理员。"
        actions={
          home === '/403' ? (
            <Button variant="outline" onClick={() => void logout()}>
              退出登录
            </Button>
          ) : (
            <Button variant="outline" onClick={() => navigate(home, { replace: true })}>
              返回首页
            </Button>
          )
        }
      />
    </main>
  );
}
