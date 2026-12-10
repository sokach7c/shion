import { HistoryIcon as History } from '@hugeicons/core-free-icons';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { getXrayVersionDetailApi, getXrayVersionHistoryApi } from '@/apis/xray';
import { ConfirmPopover } from '@/components/feedback/confirm-popover';
import { LoadingText } from '@/components/feedback/loading';
import { ViewSheet } from '@/components/panels/settings';
import { Button } from '@/components/ui/button';
import { queryKeys } from '@/services/query-keys';
import { diffLines } from '@/services/xray/diff';
import { generateConfig } from '@/services/xray/generate';
import { userAuthorizedInbound } from '@/services/xray/model';
import { useXrayDraft, useXrayEditorConfig, useXrayLoaded, useXrayRendered, useXrayStore } from '@/services/xray/store';
import { formatDateTime } from '@/utils/format';

export function VersionHistory({
  id,
  open,
  onOpenChange,
}: {
  id: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [offset, setOffset] = useState(0);
  const [selected, setSelected] = useState<number | null>(null);
  const history = useQuery({
    queryKey: queryKeys.clients.xrayVersions(id, offset),
    queryFn: () => getXrayVersionHistoryApi(id, offset),
    enabled: open,
  });
  const detail = useQuery({
    queryKey: queryKeys.clients.xrayVersion(id, selected),
    queryFn: () => getXrayVersionDetailApi(id, selected as number),
    enabled: open && selected !== null,
  });
  const loaded = useXrayLoaded(id);
  const config = useXrayEditorConfig(id);
  const rendered = useXrayRendered(id);
  const useDraft = !!useXrayDraft(id);
  function restore() {
    if (selected === null || !loaded || useXrayStore.getState().busy[id] || !detail.data) return;
    const editor = structuredClone(detail.data.editor);
    editor.inbounds = editor.inbounds.map(userAuthorizedInbound);
    useXrayStore.getState().update(id, () => editor);
  }
  const diff =
    detail.data && loaded
      ? diffLines(
          useDraft ? generateConfig(config).text : rendered || generateConfig(config).text,
          JSON.stringify(detail.data.config, null, 2),
        )
      : [];
  return (
    <ViewSheet
      open={open}
      onOpenChange={onOpenChange}
      icon={History}
      title="历史配置版本"
      description="选择历史版本查看差异；恢复到当前浏览器草稿，另行发布后才完成回滚。失败链路须先核对或结束发布解除占用。"
    >
      {history.isPending && <LoadingText>正在加载…</LoadingText>}
      {history.error && (
        <Button variant="ghost" onClick={() => void history.refetch()}>
          加载失败，重试
        </Button>
      )}
      {history.data?.length === 0 && <p className="text-fg-3">暂无发布配置记录。</p>}
      {history.data?.map((item) => (
        <Button
          key={item.version}
          variant={selected === item.version ? 'outline' : 'ghost'}
          onClick={() => setSelected(item.version)}
          className="h-auto justify-start text-left whitespace-normal"
        >
          #{item.version} · {item.description} · {item.actor} · {formatDateTime(item.created_at)}
        </Button>
      ))}
      <div className="flex gap-2">
        <Button variant="ghost" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - 30))}>
          上一页
        </Button>
        <Button variant="ghost" disabled={(history.data?.length ?? 0) < 30} onClick={() => setOffset(offset + 30)}>
          下一页
        </Button>
      </div>
      {selected !== null && (
        <>
          <p className="text-12 text-fg-3">当前编辑版本 → 历史版本 #{selected}</p>
          {detail.isPending ? (
            <p>正在加载差异…</p>
          ) : detail.error ? (
            <Button onClick={() => void detail.refetch()}>差异加载失败，重试</Button>
          ) : (
            <pre className="max-h-96 overflow-auto rounded-control bg-inset p-3 text-11">
              {diff.map((line) => (
                <div
                  key={`${line.oldNo}-${line.newNo}-${line.kind}`}
                  className={line.kind === 'add' ? 'text-teal' : line.kind === 'remove' ? 'text-rose' : 'text-fg-3'}
                >
                  {line.kind === 'add' ? '+ ' : line.kind === 'remove' ? '- ' : '  '}
                  {line.text}
                </div>
              ))}
            </pre>
          )}
          <ConfirmPopover
            align="start"
            variant="warning"
            title={`恢复版本 #${selected} 为新草稿？`}
            description={`将覆盖当前浏览器中的本地修改。恢复后的 VLESS、VMess、Trojan 仅使用套餐用户授权，不恢复手工账号；需要另行发布。`}
            confirmText="恢复为草稿"
            onConfirm={restore}
            trigger={
              <Button className="self-start" disabled={!detail.data}>
                恢复为草稿
              </Button>
            }
          />
        </>
      )}
    </ViewSheet>
  );
}
