import { useQuery } from '@tanstack/react-query';
import { Notice } from '@/components/feedback/notice';
import { Button } from '@/components/ui/button';
import { plansQuery } from '@/services/plans/queries';

/** 保留冲突表单，只有用户明确选择重新加载才放弃编辑。 */
export function PlanConflict({ error, onReload }: { error: Error | null; onReload: () => void }) {
  const conflict = !!error && 'status' in error && error.status === 409;
  const query = useQuery({ ...plansQuery, enabled: conflict, staleTime: 0 });
  if (!conflict) return null;
  return (
    <Notice
      tone="warn"
      action={
        <Button
          type="button"
          size="xs"
          disabled={query.isFetching}
          onClick={async () => {
            const result = await query.refetch();
            if (result.isSuccess) onReload();
          }}
        >
          {query.isFetching ? '读取中…' : query.error ? '重试加载' : '放弃修改并重新加载'}
        </Button>
      }
    >
      {query.error ? '最新配置读取失败' : '保存冲突，请核对最新配置。'}
    </Notice>
  );
}
