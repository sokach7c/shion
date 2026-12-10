import { useQuery } from '@tanstack/react-query';
import { ConfirmPopover } from '@/components/feedback/confirm-popover';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/toast';
import { draftChanges } from '@/services/xray/diff';
import { xrayQueryOptions } from '@/services/xray/queries';
import { useXrayDraft, useXrayStore } from '@/services/xray/store';
import { defaultXrayConfig } from '@/services/xray/types';
import { errorMessage } from '@/utils/errors';

export function DraftChanges({ id }: { id: string }) {
  const draft = useXrayDraft(id);
  const query = useQuery(xrayQueryOptions(id));
  if (!draft) return <p className="text-13 text-fg-3">没有本地修改。</p>;
  const local = draftChanges(draft.original, draft.editor);
  const latest = query.data?.editor ?? defaultXrayConfig();
  const server = draftChanges(draft.original, latest);
  return (
    <div className="space-y-3 text-13">
      <p className="text-fg-3">
        本地基线 #{draft.base} · 服务端 #{query.data?.latest ?? '未知'}。草稿仅保存在当前浏览器内存，刷新或退出后丢失。
      </p>
      {local.length ? (
        <ul className="list-disc space-y-1 pl-5">
          {local.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      ) : (
        <p>配置与编辑前相同。</p>
      )}
      {draft.conflict && (
        <div className="rounded-control border p-3">
          <p className="text-amber">服务端基线已变化，发布已阻止。</p>
          <p className="mt-2">服务端相对原基线的变化：</p>
          {server.length ? (
            <ul className="list-disc space-y-1 pl-5">
              {server.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          ) : (
            <p>发布目标已变化，配置字段没有变化。</p>
          )}
        </div>
      )}
      {query.error && (
        <Button variant="outline" onClick={() => void query.refetch()}>
          读取最新基线失败，重试
        </Button>
      )}
      <div className="flex flex-wrap gap-2">
        <ConfirmPopover
          title="丢弃此客户端的本地修改？"
          description="重新加载服务端配置。"
          onConfirm={() =>
            useXrayStore
              .getState()
              .discard(id)
              .catch((error: Error) => toast.error(error.message))
          }
          trigger={
            <Button size="sm" variant="outline">
              丢弃修改
            </Button>
          }
        />
        {draft.conflict && (
          <ConfirmPopover
            title="使用本地配置覆盖最新基线？"
            description="请先核对上面的变化。本地配置会完整替代最新编辑配置，仍需预览并显式发布。"
            onConfirm={async () => {
              try {
                const result = await query.refetch();
                if (!result.data || result.error) throw new Error('无法读取最新基线');
                const state = useXrayStore.getState();
                if (
                  state.drafts[id]?.editor !== draft.editor ||
                  state.drafts[id]?.base !== draft.base ||
                  state.drafts[id]?.expected !== draft.expected
                )
                  throw new Error('本地修改已变化，请重新核对');
                if (state.busy[id]) throw new Error('请先核对原发布请求');
                if (
                  result.data.latest !== query.data?.latest ||
                  result.data.publication?.id !== query.data?.publication?.id
                )
                  throw new Error('服务端再次变化，请重新核对差异');
                state.hydrate(id, result.data);
                useXrayStore.setState((current) => ({
                  drafts: {
                    ...current.drafts,
                    [id]: {
                      ...draft,
                      base: result.data.latest,
                      expected: result.data.publication?.id ?? '0',
                      original: result.data.editor ?? defaultXrayConfig(),
                      conflict: false,
                    },
                  },
                }));
              } catch (error) {
                toast.error(errorMessage(error, '无法更新基线'));
              }
            }}
            trigger={
              <Button size="sm" variant="outline" disabled={!query.data}>
                保留本地并更新基线
              </Button>
            }
          />
        )}
      </div>
    </div>
  );
}
