import {
  Alert02Icon as AlertTriangle,
  ListTreeIcon as ListTree,
  Redo02Icon as Redo2,
  Undo02Icon as Undo2,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useState } from 'react';
import { Tag } from '@/components/display/cells';
import { Button, ButtonLink, IconButton } from '@/components/ui/button';
import { useDocumentTitle } from '@/hooks/use-document-title';
import { Topbar } from '@/layout/components/topbar';
import { ConfigCard } from '@/pages/clash/editor/config-card';
import { SubscriptionLinkDialog, TemplateUploadDialog } from '@/pages/clash/editor/editor-dialogs';
import { PreviewCard } from '@/pages/clash/editor/preview-card';
import { useEditorStore } from '@/pages/clash/editor/state/store';
import {
  useDraftPersistence,
  useHistoryShortcuts,
  useLoadDraft,
  useUnsavedGuard,
} from '@/pages/clash/editor/state/use-editor-lifecycle';

export function EditorView({ subscriptionId }: { subscriptionId: string | null }) {
  const { ready, error, retry, serverUpdatedAt } = useLoadDraft(subscriptionId);
  useDraftPersistence(ready, serverUpdatedAt);
  const canUndo = useEditorStore((s) => s.past.length > 0);
  const canRedo = useEditorStore((s) => s.future.length > 0);
  const undo = useEditorStore((s) => s.undo);
  const redo = useEditorStore((s) => s.redo);
  const subscription = useEditorStore((s) => s.subscription);
  const [dialog, setDialog] = useState<'subscription' | 'template' | null>(null);
  useUnsavedGuard();
  useHistoryShortcuts();
  useDocumentTitle(subscription ? `编辑 ${subscription.name}` : 'Clash 配置生成');
  const loading = !ready && !error;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Topbar
        crumbs={[{ label: '在线工具' }, { label: subscription ? '编辑配置' : 'Clash 配置生成' }]}
        actions={() => (
          <>
            <IconButton label="撤销" title="撤销 (Ctrl+Z)" disabled={!canUndo} onClick={undo}>
              <HugeiconsIcon aria-hidden="true" icon={Undo2} strokeWidth={1.5} />
            </IconButton>
            <IconButton label="重做" title="重做 (Ctrl+Shift+Z)" disabled={!canRedo} onClick={redo}>
              <HugeiconsIcon aria-hidden="true" icon={Redo2} strokeWidth={1.5} />
            </IconButton>
            <ButtonLink to="/clash" variant="outline">
              <HugeiconsIcon aria-hidden="true" icon={ListTree} strokeWidth={1.5} />
              <span className="max-sm:sr-only">配置管理</span>
            </ButtonLink>
          </>
        )}
      />

      <div className="flex h-10 shrink-0 items-center gap-2 px-6 text-12 text-fg-3 shadow-[inset_0_-1px_0_var(--line-subtle)] max-md:px-3">
        {subscription ? (
          <>
            <Tag tint="violet">编辑中</Tag>
            <span className="truncate text-13 font-medium text-fg">{subscription.name}</span>
          </>
        ) : (
          <>
            <Tag>新建</Tag>
            <span className="truncate">聚合订阅源，生成并管理 Clash 配置</span>
          </>
        )}
        <span className="ml-auto shrink-0 max-sm:hidden">草稿自动保存在本地</span>
      </div>

      <main className="flex min-h-0 flex-1 flex-col overflow-y-auto lg:overflow-hidden">
        {error ? (
          <div className="flex flex-1 items-start justify-center p-6">
            <div
              role="alert"
              className="flex w-full max-w-md rise-in flex-col items-start gap-3 rounded-card bg-raised p-4 shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--data-rose)_25%,transparent)]"
            >
              <span className="flex items-center gap-2 text-13 font-medium text-rose">
                <HugeiconsIcon icon={AlertTriangle} className="size-4" aria-hidden />
                草稿加载失败
              </span>
              <p className="text-12 text-pretty text-fg-3">{error}</p>
              <Button variant="outline" size="sm" onClick={retry}>
                重试
              </Button>
            </div>
          </div>
        ) : (
          <div className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[minmax(0,1fr)_minmax(340px,420px)]">
            <div
              id="preview"
              className="flex min-h-[520px] min-w-0 flex-col px-6 py-5 shadow-[inset_0_-1px_0_var(--line-subtle)] max-md:px-3 lg:min-h-0 lg:overflow-y-auto lg:shadow-none"
            >
              <PreviewCard loading={loading} onSubscribe={() => setDialog('subscription')} />
            </div>
            <aside
              id="config"
              className="flex min-w-0 flex-col lg:min-h-0 lg:overflow-y-auto lg:shadow-[inset_1px_0_0_var(--line-subtle)]"
            >
              <ConfigCard loading={loading} onUploadTemplate={() => setDialog('template')} />
            </aside>
          </div>
        )}
      </main>

      {ready && (
        <>
          <SubscriptionLinkDialog
            open={dialog === 'subscription'}
            onOpenChange={(open) => setDialog(open ? 'subscription' : null)}
          />
          <TemplateUploadDialog
            open={dialog === 'template'}
            onOpenChange={(open) => setDialog(open ? 'template' : null)}
          />
        </>
      )}
    </div>
  );
}
