import {
  Alert02Icon as AlertTriangle,
  CopyIcon as Copy,
  Download01Icon as Download,
  ExternalLinkIcon as ExternalLink,
  Layers01Icon as Layers,
  ListOrderedIcon as ListOrdered,
  ServerIcon as Server,
  WaypointsIcon as Waypoints,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useNavigate } from 'react-router';
import { CodeEditor } from '@/components/code-editor';
import { StatusDot, Tag } from '@/components/display/cells';
import { Spinner } from '@/components/feedback/loading';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { cn } from '@/lib/utils';
import { useEditorStore } from '@/pages/clash/editor/state/store';
import { usePreview } from '@/pages/clash/editor/state/use-editor-actions';
import { VisualGraph } from '@/pages/clash/editor/visual-graph';
import { isInfoNode } from '@/services/subscription';
import { copyText } from '@/utils/clipboard';
import { downloadText } from '@/utils/download';

const YAML_PLACEHOLDER = `# 请先添加订阅或节点
# 配置将在此处预览

# 示例配置结构:
# proxies:
#   - name: "节点名称"
#     type: vmess
#     ...
#
# proxy-groups:
#   - name: "🚀 节点选择"
#     type: select
#     ...
#
# rules:
#   - RULE-SET,xxx,代理组
#   ...`;

const paneHeight = 'max(380px, calc(100dvh - 300px))';

/** 预览生成中：右上角的加载指示（不使用进度条） */
function Progress({ active }: { active: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        'pointer-events-none absolute top-2.5 right-2.5 z-10 inline-flex items-center gap-1.5 rounded-pill bg-overlay/90 px-2 py-1 text-11 text-fg-3 shadow-popover transition-opacity duration-300',
        active ? 'opacity-100' : 'opacity-0',
      )}
    >
      {active && <Spinner size={12} className="text-accent" />}
      生成中
    </span>
  );
}

export function PreviewCard({ loading, onSubscribe }: { loading: boolean; onSubscribe: () => void }) {
  const navigate = useNavigate();
  const preview = usePreview();
  const subscription = useEditorStore((s) => s.subscription);
  const hasNodes = useEditorStore(
    (s) =>
      s.nodes.some((n) => !isInfoNode(n.name)) ||
      (s.config.sources ?? []).some((src) => src.useProxyProviders && src.content.trim()),
  );
  const yaml = hasNodes ? (preview.data?.yaml ?? '') : '';
  const error = preview.error?.message ?? preview.data?.error ?? null;
  const ready = !loading && preview.isCurrent && Boolean(yaml) && !error;
  const generating = hasNodes && !preview.isCurrent && !error;
  const data = hasNodes ? preview.data : undefined;
  const stats = data?.stats;

  const status = loading ? (
    <StatusDot label="正在载入草稿" hollow />
  ) : !hasNodes ? (
    <StatusDot label="等待节点" hollow />
  ) : error ? (
    <StatusDot tint="rose" label="生成失败" />
  ) : generating ? (
    <StatusDot tint="sky" label="正在生成" pulse />
  ) : (
    <StatusDot tint="teal" label="已同步" />
  );

  return (
    <Tabs defaultValue="visual" className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
          <h2 className="text-13 font-medium">配置预览</h2>
          <span aria-live="polite">{status}</span>
          {stats && (
            <span className="flex fade-in flex-wrap items-center gap-1 motion-reduce:animate-none">
              <Tag icon={Server} title={`原始 ${stats.rawNodeCount} · 排除 ${stats.excludedNodeCount}`}>
                {stats.effectiveNodeCount} 节点
              </Tag>
              <Tag icon={Layers}>{stats.groupCount ?? data.groups.length} 代理组</Tag>
              <Tag icon={ListOrdered}>{stats.ruleCount ?? data.rules.length} 规则</Tag>
              {stats.providerCount > 0 && <Tag icon={Waypoints}>{stats.providerCount} providers</Tag>}
            </span>
          )}
        </div>
        <TabsList className="h-7.5 p-0.5">
          <TabsTrigger value="visual" className="h-6.5 px-2.5 text-12">
            可视化
          </TabsTrigger>
          <TabsTrigger value="yaml" className="h-6.5 px-2.5 text-12">
            YAML
          </TabsTrigger>
        </TabsList>
      </div>

      {error && (
        <div
          role="alert"
          className="flex rise-in items-center gap-3 rounded-control bg-rose/8 px-3 py-2 text-12 text-rose ring-1 ring-inset ring-rose/20"
        >
          <HugeiconsIcon icon={AlertTriangle} className="size-3.5 shrink-0" aria-hidden />
          <span className="min-w-0 flex-1 break-words">{error}</span>
          <Button
            variant="outline"
            size="xs"
            className="bg-transparent"
            disabled={preview.isFetching}
            onClick={() => void preview.refetch()}
          >
            重试
          </Button>
        </div>
      )}

      <TabsContent
        value="visual"
        className="relative min-h-[380px] flex-1 fade-in overflow-hidden rounded-card bg-raised ring-1 ring-inset ring-line-subtle motion-reduce:animate-none"
      >
        <Progress active={generating} />
        <div style={{ height: paneHeight }}>
          <VisualGraph preview={data} />
        </div>
      </TabsContent>
      <TabsContent value="yaml" className="relative min-h-[380px] flex-1 fade-in motion-reduce:animate-none">
        <Progress active={generating} />
        <CodeEditor
          value={yaml || YAML_PLACEHOLDER}
          readOnly
          ariaLabel="生成的 YAML 配置"
          height={paneHeight}
          className="rounded-card shadow-[inset_0_0_0_1px_var(--line-subtle)]"
          allowFullscreen
          fullscreenTitle={subscription ? `${subscription.name}.yaml` : '配置预览 · YAML'}
        />
      </TabsContent>

      <div className="flex flex-wrap items-center gap-2">
        <Button variant="primary" size="sm" disabled={!ready} onClick={onSubscribe}>
          <HugeiconsIcon aria-hidden="true" icon={ExternalLink} />
          {subscription ? '保存订阅' : '生成订阅链接'}
        </Button>
        <Button
          variant="outline"
          size="sm"
          className="bg-transparent"
          disabled={!ready}
          onClick={() => downloadText(yaml, `${subscription?.name || 'config'}.yaml`)}
        >
          <HugeiconsIcon aria-hidden="true" icon={Download} />
          下载配置
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className="text-fg-2"
          disabled={!ready}
          onClick={() => void copyText(yaml, ' YAML')}
        >
          <HugeiconsIcon aria-hidden="true" icon={Copy} />
          复制 YAML
        </Button>
        {subscription && (
          <Button variant="ghost" size="sm" className="ml-auto text-fg-3" onClick={() => navigate('/clash/editor')}>
            退出编辑
          </Button>
        )}
        {!ready && !loading && (
          <span className="text-12 text-fg-3 max-sm:basis-full">
            {!hasNodes ? '导入节点后即可生成。' : error ? '修正错误后即可生成。' : '预览生成后即可保存。'}
          </span>
        )}
      </div>
    </Tabs>
  );
}
