import { useMutation, useQueryClient } from '@tanstack/react-query';
import { cancelTaskApi } from '@/apis/infrastructure';
import { toast } from '@/components/ui/toast';
import { queryKeys } from '@/services/query-keys';

export function useCancelTask() {
  const cache = useQueryClient();
  return useMutation({
    mutationFn: cancelTaskApi,
    onSuccess: async (task) => {
      cache.setQueryData(queryKeys.tasks.detail(task.id), task);
      await Promise.all([
        cache.invalidateQueries({ queryKey: queryKeys.tasks.all }),
        cache.invalidateQueries({ queryKey: queryKeys.clients.all }),
      ]);
      toast.success('已取消任务等待');
    },
  });
}
