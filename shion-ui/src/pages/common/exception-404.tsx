import { CompassIcon as Compass } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useNavigate } from 'react-router';
import { ExceptionView } from '@/components/feedback/exception-view';
import { Button } from '@/components/ui/button';
import { useDocumentTitle } from '@/hooks/use-document-title';

export default function Exception404() {
  const navigate = useNavigate();
  useDocumentTitle('页面不存在');
  return (
    <main className="flex min-h-svh flex-col bg-canvas">
      <ExceptionView
        code="404"
        icon={<HugeiconsIcon aria-hidden="true" icon={Compass} strokeWidth={1.5} />}
        title="页面不存在"
        description="链接可能已失效，或页面已被移动。"
        actions={
          <Button variant="outline" onClick={() => navigate('/', { replace: true })}>
            返回首页
          </Button>
        }
      />
    </main>
  );
}
