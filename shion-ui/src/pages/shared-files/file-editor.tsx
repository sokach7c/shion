import {
  ChevronRightIcon as ChevronRight,
  CopyIcon as Copy,
  Download01Icon as Download,
  LinkSquare02Icon as ExternalLink,
  QrCodeIcon as QrCode,
  RotateCcwIcon as RotateCcw,
  FloppyDiskIcon as Save,
  Upload01Icon as Upload,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { type KeyboardEvent, useId, useRef, useState } from 'react';
import type { SharedFileDetail, SharedFileFormat, SharedFileUpdate } from '@/apis/shared-files';
import { CodeEditor } from '@/components/code-editor';
import { StatusDot, Tag } from '@/components/display/cells';
import { Button, IconButton } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { toast } from '@/components/ui/toast';
import { LinkQrDialog } from '@/features/subscription/links';
import { cn } from '@/lib/utils';
import { basenameOf, readLocalTextFile } from '@/pages/shared-files/tree';
import { copyText } from '@/utils/clipboard';
import { downloadText } from '@/utils/download';
import { errorMessage } from '@/utils/errors';
import { formatBytes, formatDateTime, relativeTime } from '@/utils/format';
import { openExternalUrl } from '@/utils/url';

const FORMAT_LABELS: Record<SharedFileFormat, string> = {
  yaml: 'YAML',
  json: 'JSON',
  plaintext: '纯文本',
};

type FileEditorProps = {
  file: SharedFileDetail;
  saving: boolean;
  toggling: boolean;
  onDirtyChange: (dirty: boolean) => void;
  onSave: (patch: SharedFileUpdate) => Promise<void>;
  onToggleEnabled: (enabled: boolean) => void;
};

export function SharedFileEditor({ file, saving, toggling, onDirtyChange, onSave, onToggleEnabled }: FileEditorProps) {
  const visibilityId = useId();
  const importRef = useRef<HTMLInputElement>(null);
  const [content, setContent] = useState(file.content);
  const [qrOpen, setQrOpen] = useState(false);

  const dirty = content !== file.content;

  function updateContent(next: string) {
    setContent(next);
    onDirtyChange(next !== file.content);
  }

  async function handleSave() {
    if (!dirty || saving) return;
    await onSave({ content });
    onDirtyChange(false);
  }

  function handleReset() {
    setContent(file.content);
    onDirtyChange(false);
  }

  function handleFormatJson() {
    try {
      const formatted = JSON.stringify(JSON.parse(content), null, 2);
      updateContent(formatted);
    } catch {
      toast.error('当前内容不是有效的 JSON，无法格式化');
    }
  }

  async function handleImportLocal(selected: File | undefined) {
    if (!selected) return;
    try {
      const loaded = await readLocalTextFile(selected);
      updateContent(loaded.content);
      toast.info(`已载入「${selected.name}」，请点击保存生效`);
    } catch (error) {
      toast.error(errorMessage(error, '读取文件失败'));
    }
  }

  function handleDownload() {
    if (dirty || !file.enabled) {
      downloadText(content, basenameOf(file.path) || 'config.txt');
      return;
    }
    const separator = file.url.includes('?') ? '&' : '?';
    openExternalUrl(`${file.url}${separator}download=1`);
  }

  function handleKeyDown(event: KeyboardEvent) {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      void handleSave();
    }
  }

  const segments = file.path.split('/').filter(Boolean);
  const baseName = basenameOf(file.path);
  const subtitle = [file.name && file.name !== baseName ? file.name : '', file.description].filter(Boolean).join(' · ');
  const lineCount = content ? content.split('\n').length : 0;
  const byteSize = new TextEncoder().encode(content).length;

  return (
    <div onKeyDown={handleKeyDown} className="flex min-h-0 flex-1 flex-col bg-surface">
      <input
        ref={importRef}
        type="file"
        className="hidden"
        onChange={(e) => {
          void handleImportLocal(e.target.files?.[0]);
          e.target.value = '';
        }}
      />

      {/* 顶部路径面包屑与主操作栏 */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line-subtle bg-raised/60 px-4 py-2.5">
        <div className="flex min-w-0 flex-1 items-center gap-2 text-13">
          <nav aria-label="文件路径" className="flex min-w-0 items-center gap-1 overflow-hidden font-mono">
            {segments.map((seg, index) => {
              const isLast = index === segments.length - 1;
              const prefixKey = segments.slice(0, index + 1).join('/');
              return (
                <span key={prefixKey} className="flex min-w-0 items-center gap-1">
                  {index > 0 && (
                    <HugeiconsIcon
                      icon={ChevronRight}
                      aria-hidden="true"
                      className="size-3 shrink-0 text-fg-4"
                      strokeWidth={1.75}
                    />
                  )}
                  <span className={cn('truncate', isLast ? 'font-medium text-fg' : 'text-fg-3')}>{seg}</span>
                </span>
              );
            })}
          </nav>
          <Tag mono>{FORMAT_LABELS[file.format]}</Tag>
          {dirty && <Tag tint="amber">未保存</Tag>}
          {subtitle && (
            <span className="hidden min-w-0 truncate text-12 text-fg-3 xl:inline" title={subtitle}>
              {subtitle}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center gap-2 rounded-control bg-inset/70 px-2.5 py-1 text-12 text-fg-2 shadow-[inset_0_0_0_1px_var(--line-subtle)]">
            <Switch
              checked={file.enabled}
              disabled={toggling}
              onChange={onToggleEnabled}
              aria-labelledby={visibilityId}
            />
            <span id={visibilityId} className={cn('font-medium', file.enabled ? 'text-teal' : 'text-fg-3')}>
              {file.enabled ? '公开中' : '已隐藏'}
            </span>
          </div>

          <Button
            size="sm"
            variant="outline"
            disabled={saving}
            onClick={() => importRef.current?.click()}
            title="读取本地文本文件覆盖当前编辑器内容"
          >
            <HugeiconsIcon icon={Upload} aria-hidden="true" className="size-3.5 text-fg-3" strokeWidth={1.75} />
            导入覆盖
          </Button>

          <Button
            size="sm"
            variant="primary"
            disabled={!dirty || saving}
            aria-busy={saving || undefined}
            onClick={() => void handleSave()}
          >
            <HugeiconsIcon icon={Save} aria-hidden="true" className="size-3.5" strokeWidth={1.75} />
            {saving ? '保存中…' : '保存'}
          </Button>
        </div>
      </div>

      {/* 订阅域名访问地址条 */}
      <div className="flex flex-wrap items-center gap-2 border-b border-line-subtle bg-inset/40 px-4 py-2 text-12">
        {file.enabled ? (
          <StatusDot tint="teal" label="HTTP 公开" />
        ) : (
          <StatusDot tint="amber" label="已隐藏 · 返回 404" />
        )}
        <button
          type="button"
          onClick={() => void copyText(file.url, '访问链接')}
          title="点击复制订阅域名访问链接"
          className={cn(
            'min-w-0 flex-1 truncate rounded-control bg-raised px-2.5 py-1 text-left font-mono text-12 shadow-[inset_0_0_0_1px_var(--line-subtle)] transition-colors hover:bg-hover',
            file.enabled ? 'text-fg' : 'text-fg-3',
          )}
        >
          {file.url}
        </button>
        <div className="flex shrink-0 items-center gap-1">
          <IconButton size="xs" label="复制链接" title="复制链接" onClick={() => void copyText(file.url, '访问链接')}>
            <HugeiconsIcon icon={Copy} aria-hidden="true" className="size-3.5" strokeWidth={1.75} />
          </IconButton>
          <IconButton
            size="xs"
            disabled={!file.enabled}
            label="在新窗口打开"
            title={file.enabled ? '在新窗口打开' : '已隐藏的文件无法公开访问'}
            onClick={() => openExternalUrl(file.url)}
          >
            <HugeiconsIcon icon={ExternalLink} aria-hidden="true" className="size-3.5" strokeWidth={1.75} />
          </IconButton>
          <IconButton size="xs" label="下载文件" title="下载文件" onClick={handleDownload}>
            <HugeiconsIcon icon={Download} aria-hidden="true" className="size-3.5" strokeWidth={1.75} />
          </IconButton>
          <IconButton size="xs" label="查看二维码" title="查看二维码" onClick={() => setQrOpen(true)}>
            <HugeiconsIcon icon={QrCode} aria-hidden="true" className="size-3.5" strokeWidth={1.75} />
          </IconButton>
        </div>
      </div>

      {/* 在线代码编辑器主体 */}
      <div className="min-h-80 flex-1 p-3">
        <CodeEditor
          value={content}
          onChange={updateContent}
          language={file.format}
          height="100%"
          ariaLabel={`${file.path} 内容编辑器`}
          placeholder="在此输入或粘贴配置文件内容，支持 YAML、JSON、INI、规则列表等纯文本格式…"
          allowFullscreen
          fullscreenTitle={file.path}
          fullscreenActions={
            <Button size="xs" variant="primary" disabled={!dirty || saving} onClick={() => void handleSave()}>
              {saving ? '保存中…' : '保存'}
            </Button>
          }
        />
      </div>

      {/* 编辑器状态栏 */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line-subtle bg-inset/40 px-4 py-1.5 text-11 text-fg-3 tnum">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span>
            {FORMAT_LABELS[file.format]} · {lineCount} 行 · {formatBytes(byteSize)}
          </span>
          <span title={file.last_accessed_at ? formatDateTime(file.last_accessed_at) : undefined}>
            最近访问：{file.last_accessed_at ? relativeTime(file.last_accessed_at) : '暂无'}
          </span>
          <span title={formatDateTime(file.updated_at)}>更新于 {relativeTime(file.updated_at)}</span>
        </div>

        <div className="flex items-center gap-2">
          {file.format === 'json' && (
            <button type="button" onClick={handleFormatJson} className="font-medium text-fg-2 hover:text-fg">
              格式化 JSON
            </button>
          )}
          {dirty && (
            <button
              type="button"
              onClick={handleReset}
              className="inline-flex items-center gap-1 font-medium text-fg-2 hover:text-fg"
            >
              <HugeiconsIcon icon={RotateCcw} aria-hidden="true" className="size-3" strokeWidth={1.75} />
              还原修改
            </button>
          )}
        </div>
      </div>

      <LinkQrDialog
        open={qrOpen}
        onClose={() => setQrOpen(false)}
        title={file.name || baseName}
        description={file.enabled ? '扫码获取该共享配置文件的订阅域名链接。' : '当前文件已隐藏，开启公开后方可访问。'}
        url={file.url}
        formats={[]}
      />
    </div>
  );
}
