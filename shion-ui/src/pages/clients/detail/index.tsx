import { useParams } from 'react-router';
import { PageLoading } from '@/components/feedback/loading';
import { EmptyState } from '@/components/feedback/notice';
import { Button, ButtonLink } from '@/components/ui/button';
import { useDocumentTitle } from '@/hooks/use-document-title';
import { queryClient } from '@/lib/query-client';
import { ClientDetail } from '@/pages/clients/detail/client-detail';
import { clientNeighbors } from '@/services/clients/model';
import { useLiveClientsState } from '@/services/clients/queries';
import { queryKeys } from '@/services/query-keys';

export default function ClientDetailPage() {
  const { id = '' } = useParams();
  const { clients: list, loading, error } = useLiveClientsState();
  const client = list.find((row) => row.id === id);
  useDocumentTitle(client?.name ?? '客户端');
  if (loading) return <PageLoading label="正在加载客户端…" />;
  if (error)
    return (
      <div role="alert" className="p-6 text-fg-3">
        <p>{error}</p>
        <Button onClick={() => void queryClient.invalidateQueries({ queryKey: queryKeys.clients.all })}>重试</Button>
      </div>
    );
  if (!client)
    return (
      <EmptyState
        title="客户端不存在或已删除"
        description="请返回列表查看当前可用的客户端。"
        action={<ButtonLink to="/clients">返回客户端管理</ButtonLink>}
      />
    );
  return <ClientDetail key={id} server={client} nav={clientNeighbors(list, id)} />;
}
