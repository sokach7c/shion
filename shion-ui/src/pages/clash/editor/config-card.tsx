import {
  Loading03Icon as Loader2,
  Settings02Icon as Settings2,
  Upload01Icon as Upload,
  ZapIcon as Zap,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { type ReactNode, useId, useState } from 'react';
import { LoadingBlock } from '@/components/feedback/loading';
import { Button } from '@/components/ui/button';
import { Drawer } from '@/components/ui/drawer';
import { toast } from '@/components/ui/toast';
import { CdnSettingsFields } from '@/features/subscription/cdn-fields';
import { AdvancedMode } from '@/pages/clash/editor/advanced/advanced-mode';
import { SourcesList } from '@/pages/clash/editor/nodes/sources-panel';
import { isSourceParsed } from '@/pages/clash/editor/state/sources';
import { useEditorStore } from '@/pages/clash/editor/state/store';
import { useClashMeta, usePreview, useSourceImport } from '@/pages/clash/editor/state/use-editor-actions';
import { TemplatesSection } from '@/pages/clash/editor/templates-section';
import { cdnDisplayLabel, DEFAULT_CDN_PREFIX, validateCdnPrefix } from '@/utils/cdn';

/** 分区：标题 + 右侧提示，下方为内容。 */
function Block({ title, hint, children }: { title: string; hint: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex min-w-0 flex-col gap-2.5">
      <div className="flex min-h-5 flex-wrap items-baseline justify-between gap-x-2">
        <h3 className="text-13 font-medium">{title}</h3>
        <span className="text-12 text-fg-3">{hint}</span>
      </div>
      {children}
    </section>
  );
}

function CdnBlock() {
  const inputId = useId();
  const presets = useClashMeta().data?.cdnPresets ?? [];
  const defaultPrefix = presets[0]?.prefix ?? DEFAULT_CDN_PREFIX;
  const cdn = useEditorStore((s) => s.config.cdn);
  const update = useEditorStore((s) => s.update);
  const enabled = cdn?.enabled === true;
  const baseUrl = cdn?.baseUrl ?? defaultPrefix;
  const directDownload = cdn?.directDownload === true;
  const error = validateCdnPrefix(baseUrl, enabled);

  const setCdn = (next: { enabled: boolean; baseUrl: string; directDownload: boolean }, history = true) => {
    update(({ config }) => ({ config: { ...config, cdn: next } }), { history });
  };

  const hint = enabled
    ? directDownload
      ? `${cdnDisplayLabel(baseUrl, presets)} · 规则直连`
      : cdnDisplayLabel(baseUrl, presets)
    : directDownload
      ? '规则集直连下载'
      : '直连';

  return (
    <Block title="CDN 加速" hint={hint}>
      <div className="rounded-card bg-raised/60 p-3.5 shadow-[inset_0_0_0_1px_var(--line-subtle)]">
        <CdnSettingsFields
          id={inputId}
          toggleLabel="启用 GitHub 链接 CDN 加速"
          toggleDescription="关闭时保持原始地址；开启后直接反馈在生成配置与预览中，不影响模板与原始导入源。"
          presets={presets}
          enabled={enabled}
          baseUrl={baseUrl}
          invalid={Boolean(error)}
          error={error || undefined}
          directDownload={{
            checked: directDownload,
            onChange: (next) => setCdn({ enabled, baseUrl, directDownload: next }, true),
          }}
          onToggle={(next) =>
            setCdn({ enabled: next, baseUrl: next ? baseUrl || defaultPrefix : baseUrl, directDownload }, true)
          }
          onSelectPreset={(prefix) => setCdn({ enabled: true, baseUrl: prefix, directDownload }, true)}
          onChangeUrl={(value) => setCdn({ enabled, baseUrl: value, directDownload }, false)}
        />
      </div>
    </Block>
  );
}

/** 快捷模式：导入源 + 预设模板 + CDN 加速 */
export function QuickMode() {
  const nodeCount = useEditorStore((s) => s.nodes.length);
  const sourceCount = useEditorStore((s) => (s.config.sources ?? []).filter((src) => src.content.trim()).length);
  return (
    <div className="flex flex-col gap-6">
      <Block
        title="订阅源"
        hint={
          nodeCount > 0
            ? `已解析 ${nodeCount} 个节点`
            : sourceCount
              ? `${sourceCount} 个待导入`
              : '订阅链接、YAML 或节点'
        }
      >
        <SourcesList />
      </Block>
      <Block title="分流模板" hint="可随时切换">
        <TemplatesSection />
      </Block>
      <CdnBlock />
    </div>
  );
}

export function ConfigCard({ loading, onUploadTemplate }: { loading: boolean; onUploadTemplate: () => void }) {
  const hasSources = useEditorStore(
    (s) => s.nodes.length > 0 || (s.config.sources ?? []).some((src) => src.content.trim()),
  );
  const importing = useEditorStore((s) => Object.values(s.sourceStatus).some((status) => status.importing));
  const importer = useSourceImport();
  const preview = usePreview();
  const generate = async () => {
    const { config, nodes } = useEditorStore.getState();
    const pending = (config.sources ?? []).filter(
      (source) => !source.useProxyProviders && source.content.trim() && !isSourceParsed(source),
    );
    if (!nodes.length && pending.length) {
      importer.mutate(pending.map((source) => source.id));
      return;
    }
    const result = await preview.refetch();
    if (result.error || result.data?.error) toast.error(result.error?.message ?? result.data?.error);
    else if (pending.length) toast.info('已根据现有节点生成配置，修改过的导入源请单独导入');
    else toast.success('配置已生成');
  };
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const busy = importer.isPending || preview.isFetching;

  return (
    <section className="flex min-h-full min-w-0 flex-col">
      <div className="flex items-center justify-between gap-3 px-5 pt-5 pb-4 max-md:px-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h2 className="text-13 font-medium">快捷配置</h2>
          <p className="truncate text-12 text-fg-3">添加订阅源、选择模板，然后生成配置</p>
        </div>
        <Button
          variant="outline"
          size="sm"
          className="shrink-0 bg-raised"
          disabled={loading}
          onClick={() => setAdvancedOpen(true)}
        >
          <HugeiconsIcon aria-hidden="true" icon={Settings2} className="size-3.5" />
          高级模式
        </Button>
      </div>

      <div className="flex-1 px-5 pb-6 max-md:px-3">
        {loading ? (
          <LoadingBlock label="正在载入草稿…" className="min-h-64" />
        ) : (
          <div className="rise-in">
            <QuickMode />
          </div>
        )}
      </div>

      <div className="sticky bottom-0 z-10 flex flex-wrap items-center gap-2 border-t border-line-subtle bg-surface/90 px-5 py-3 backdrop-blur max-md:px-3">
        <Button
          variant="primary"
          size="sm"
          onClick={() => void generate()}
          disabled={loading || importing || preview.isFetching || !hasSources}
          aria-busy={busy || undefined}
        >
          {busy ? (
            <HugeiconsIcon aria-hidden="true" icon={Loader2} className="animate-spin motion-reduce:animate-none" />
          ) : (
            <HugeiconsIcon aria-hidden="true" icon={Zap} />
          )}
          {importer.isPending ? '导入中…' : preview.isFetching ? '生成中…' : '生成配置'}
        </Button>
        <Button variant="outline" size="sm" className="bg-transparent" disabled={loading} onClick={onUploadTemplate}>
          <HugeiconsIcon aria-hidden="true" icon={Upload} />
          上传模板
        </Button>
        {!hasSources && !loading && <span className="text-12 text-fg-3">先添加订阅源</span>}
      </div>

      <Drawer
        open={advancedOpen}
        onClose={() => setAdvancedOpen(false)}
        keepMounted
        size={896}
        title="高级模式"
        description="节点、链式代理、分流规则及基础配置，修改实时同步到预览。"
        icon={
          <span className="flex size-8 shrink-0 items-center justify-center rounded-control bg-accent-soft text-accent-text">
            <HugeiconsIcon icon={Settings2} className="size-4" strokeWidth={1.75} aria-hidden="true" />
          </span>
        }
        bodyClassName="flex min-h-0 flex-1 flex-col"
        footer={
          <>
            <span className="mr-auto text-12 text-fg-3">支持 Ctrl+Z 撤销</span>
            <Button variant="primary" onClick={() => setAdvancedOpen(false)}>
              完成
            </Button>
          </>
        }
      >
        {!loading && <AdvancedMode />}
      </Drawer>
    </section>
  );
}
