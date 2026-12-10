import {
  CopyIcon as Copy,
  Download01Icon as Download,
  EllipsisIcon as Ellipsis,
  SourceCodeIcon as FileJson2,
  GitCompareArrowsIcon as GitCompareArrows,
  RotateCcwIcon as RotateCcw,
  TriangleAlertIcon as TriangleAlert,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { validateXrayVersionApi } from '@/apis/xray';
import { EmptyState } from '@/components/feedback/notice';
import { Button } from '@/components/ui/button';
import { MenuContent, MenuGroup, MenuItem, MenuRoot, MenuTrigger } from '@/components/ui/menu';
import { SegmentFilter } from '@/components/ui/segmented';
import { toast } from '@/components/ui/toast';
import { CodeViewer, DiffViewer, useGeneratedConfig } from '@/pages/clients/detail/xray/config/config-preview';
import { VersionHistory } from '@/pages/clients/detail/xray/config/version-history';
import { SyncStatus, toolButtonClass } from '@/pages/clients/detail/xray/shared';
import type { Client as Server } from '@/services/clients/model';
import { diffLines } from '@/services/xray/diff';
import { useXrayStatus } from '@/services/xray/queries';
import { useXrayStore, useXraySync } from '@/services/xray/store';
import { confirmDialog } from '@/stores/confirmation';
import { copyText } from '@/utils/clipboard';
import { downloadBlob } from '@/utils/download';
import { formatBytes } from '@/utils/format';

type View = 'current' | 'diff';

/** 配置预览：同步状态与操作工具栏 · 检查提示 · 带结构目录的 config.json / 与最新发布目标的差异。 */
export function ConfigView({ server }: { server: Server }) {
  const { generated, snapshot } = useGeneratedConfig(server.id);
  const { pending } = useXrayStatus(server);
  const reset = useXrayStore((store) => store.reset);
  const [historyOpen, setHistoryOpen] = useState(false);
  const revision = useXraySync(server.id).desired;
  const validation = useMutation({
    mutationFn: (version: number) => validateXrayVersionApi(server.id, version),
    onSuccess: (result, version) => {
      if (result.ok) toast.success(`版本 #${version} 已通过 Agent 构建校验`);
      else toast.error(result.error);
    },
  });
  const validating = validation.isPending;
  function validateRemote() {
    if (validating || !revision) return;
    validation.mutate(revision);
  }
  const [view, setView] = useState<View>(() => (pending > 0 && snapshot ? 'diff' : 'current'));
  const lines = generated.text.split('\n');
  const size = new Blob([generated.text]).size;
  const changes = snapshot ? diffLines(snapshot, generated.text).filter((line) => line.kind !== 'same').length : null;

  function download() {
    downloadBlob(
      new Blob([generated.text], { type: 'application/json' }),
      `${server.hostname || server.id}-xray-config.json`,
    );
  }

  async function confirmReset() {
    const ok = await confirmDialog({
      title: '重置 Xray 配置？',
      description:
        '将删除全部入站、自定义出站与路由规则，保留 direct / block 出站，并默认阻断 BitTorrent 与 geoip:private。保存后需发布才会生效。',
      confirmText: '重置配置',
      variant: 'destructive',
    });
    if (!ok) return;
    if (!(await reset(server.id))) return;
    toast.success('已重置为默认配置');
  }

  return (
    <section aria-label="配置预览" className="flex flex-col gap-3">
      <VersionHistory id={server.id} open={historyOpen} onOpenChange={setHistoryOpen} />
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3 rounded-card bg-raised px-4 py-2.5 shadow-[inset_0_0_0_1px_var(--line-subtle)]">
        <div className="min-w-0 flex-1">
          <SyncStatus server={server} />
        </div>
        <SegmentFilter
          label="查看方式"
          value={view}
          onChange={setView}
          options={[
            { value: 'current', label: '当前配置' },
            { value: 'diff', label: '待发布差异', count: changes ?? undefined },
          ]}
        />
        <div className="flex items-center gap-1.5">
          <Button
            variant="outline"
            size="sm"
            className={toolButtonClass}
            onClick={() => copyText(generated.text, ' Xray 配置')}
          >
            <HugeiconsIcon aria-hidden="true" icon={Copy} className="size-3.5" />
            复制
          </Button>
          <Button variant="outline" size="sm" className={toolButtonClass} onClick={download}>
            <HugeiconsIcon aria-hidden="true" icon={Download} className="size-3.5" />
            下载
          </Button>
          <MenuRoot>
            <MenuTrigger
              render={
                <Button
                  variant="outline"
                  size="icon-sm"
                  aria-label="更多配置操作"
                  className="size-7 bg-raised text-fg-2"
                />
              }
            >
              <HugeiconsIcon aria-hidden="true" icon={Ellipsis} className="size-3.5" />
            </MenuTrigger>
            <MenuContent align="end" className="min-w-40">
              <MenuGroup>
                <MenuItem disabled={!revision || validating} onClick={validateRemote}>
                  Agent 配置校验
                </MenuItem>
                <MenuItem onClick={() => setHistoryOpen(true)}>历史版本</MenuItem>
                <MenuItem variant="destructive" onClick={() => void confirmReset()}>
                  <HugeiconsIcon aria-hidden="true" icon={RotateCcw} />
                  重置为默认配置
                </MenuItem>
              </MenuGroup>
            </MenuContent>
          </MenuRoot>
        </div>
      </div>

      {generated.warnings.length > 0 && (
        <ul
          aria-label="配置检查"
          className="flex flex-col gap-1 rounded-control bg-amber/10 px-3 py-2.5 shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--data-amber)_22%,transparent)]"
        >
          {generated.warnings.map((warning) => (
            <li key={warning} className="flex items-start gap-2 text-12 leading-5 text-fg">
              <HugeiconsIcon icon={TriangleAlert} className="mt-0.5 size-3.5 shrink-0 text-amber" aria-hidden />
              {warning}
            </li>
          ))}
        </ul>
      )}

      <p className="flex items-center gap-2 text-12 text-fg-3">
        <HugeiconsIcon icon={FileJson2} className="size-3.5" aria-hidden />
        <span className="font-mono">config.json</span>· {lines.length} 行 · {formatBytes(size)}
        {view === 'diff' && snapshot && <span>· 左列为最新发布目标行号，右列为当前草稿行号；发布目标不代表已运行</span>}
      </p>

      {view === 'current' ? (
        <CodeViewer lines={lines} />
      ) : snapshot ? (
        <DiffViewer before={snapshot} after={generated.text} />
      ) : (
        <EmptyState
          icon={GitCompareArrows}
          title="尚无发布目标可供比较"
          description="首次发布后，可在这里比较草稿与发布目标的差异；实际运行状态以 Agent 回执为准。"
        />
      )}
    </section>
  );
}
