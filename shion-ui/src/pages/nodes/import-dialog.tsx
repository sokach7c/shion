import {
  CircleCheckIcon as CircleCheck,
  ClipboardPasteIcon as ClipboardPaste,
  CopyXIcon as CopyX,
  Link02Icon as Link2,
  LoaderCircleIcon as LoaderCircle,
  RssIcon as Rss,
  ScanSearchIcon as ScanSearch,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useMutation } from '@tanstack/react-query';
import { useId, useRef, useState } from 'react';
import type { ClashNode } from '@/apis/clash';
import { importExternalNodeSourceApi, parseExternalNodesApi } from '@/apis/external-nodes';
import { Pill } from '@/components/display/pill';
import {
  ComposeCard,
  ComposeForm,
  ComposeHeader,
  ComposeSection,
  IconInput,
  Sentence,
  SubmitKbd,
} from '@/components/form/compose';
import { FormDialogFooter, SuggestInput } from '@/components/form/controls';
import { FormDialogBody, FormDialogContent } from '@/components/form/form-dialog';
import { Button } from '@/components/ui/button';
import { DialogRoot } from '@/components/ui/dialog';
import { SegmentFilter } from '@/components/ui/segmented';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';
import { endpointKey, typeLabel } from '@/services/nodes/model';
import { nodeActions, useExternalNodes } from '@/services/nodes/queries';
import { errorMessage } from '@/utils/errors';

type Mode = 'url' | 'text';
type Preview = {
  keys: string[];
  nodes: ClashNode[];
  links: (string | null)[];
  failed: number;
  skipped: number;
  errors: string[];
};

const MAX_NODES = 10_000;

/** 每行都是分享链接且全部解析成功时，按顺序保留原始链接；其他格式无法可靠对应。 */
function originalLinks(text: string, nodes: ClashNode[], failed: number) {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const aligned =
    failed === 0 && lines.length === nodes.length && lines.every((line) => /^[a-z][a-z0-9+.-]*:\/\//i.test(line));
  return nodes.map((_, index) => (aligned ? lines[index] : null));
}

function validEndpoint(node: ClashNode) {
  return (
    typeof node.server === 'string' &&
    node.server.trim() !== '' &&
    Number.isInteger(node.port) &&
    (node.port ?? 0) >= 1 &&
    (node.port ?? 0) <= 65535
  );
}

/** 导入外部入站（居中表单弹窗）：订阅 URL 由后端拉取解析，链接 / Base64 / YAML 由后端解析；预览后可逐条取消。 */
export function ImportDialog(props: { onClose: () => void; onImported: (count: number, source: string) => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <DialogRoot open onOpenChange={(open) => !open && !busy && props.onClose()}>
      <FormDialogContent className="sm:max-w-160">
        <ImportForm {...props} onBusyChange={setBusy} />
      </FormDialogContent>
    </DialogRoot>
  );
}

function ImportForm({
  onBusyChange,
  onClose,
  onImported,
}: {
  onBusyChange: (busy: boolean) => void;
  onClose: () => void;
  onImported: (count: number, source: string) => void;
}) {
  const existing = useExternalNodes().nodes;
  const importNodes = nodeActions.importNodes;
  const id = useId();
  const generation = useRef(0);
  const nextPreviewKey = useRef(0);
  const [mode, setMode] = useState<Mode>('url');
  const [source, setSource] = useState('');
  const [content, setContent] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [excluded, setExcluded] = useState<number[]>([]);
  const [error, setError] = useState<string | null>(null);

  const parse = useMutation({
    mutationFn: async ({ text, mode, revision }: { text: string; mode: Mode; revision: number }) => {
      if (mode === 'url') {
        let url: URL;
        try {
          url = new URL(text);
        } catch {
          throw new Error('请输入有效的 HTTP(S) 订阅 URL。');
        }
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password)
          throw new Error('订阅地址必须是不含用户名和密码的 HTTP(S) URL。');
        return { result: (await importExternalNodeSourceApi(url.href)).parseResult, text: '', revision };
      }
      return { result: await parseExternalNodesApi(text), text, revision };
    },
    onSuccess: ({ result, text, revision }) => {
      if (revision !== generation.current) return;
      const nodes = result.nodes.filter(validEndpoint);
      if (!nodes.length) {
        setError(result.errors[0] ? `未解析出可导入的节点：${result.errors[0]}` : '未解析出可导入的节点，请检查内容。');
        return;
      }
      if (nodes.length > MAX_NODES) {
        setError(`单次最多导入 ${MAX_NODES.toLocaleString()} 个节点，请拆分后导入。`);
        return;
      }
      const links = text ? originalLinks(text, result.nodes, result.totalFailed) : nodes.map(() => null);
      setPreview({
        keys: nodes.map(() => `${id}-${++nextPreviewKey.current}`),
        nodes,
        links: result.nodes.flatMap((node, index) => (validEndpoint(node) ? [links[index] ?? null] : [])),
        failed: result.totalFailed,
        skipped: result.nodes.length - nodes.length,
        errors: result.errors.slice(0, 3),
      });
      // 与已有节点地址端口相同的默认不导入
      const known = new Set(existing.map((node) => endpointKey(node.config)));
      setExcluded(nodes.flatMap((node, index) => (known.has(endpointKey(node)) ? [index] : [])));
    },
    onError: (reason, variables) => {
      if (variables.revision === generation.current) setError(errorMessage(reason, '解析失败，请稍后重试。'));
    },
  });

  const { mutate: save, isPending: saving } = useMutation({
    mutationFn: ({ name, items }: { name: string; items: Parameters<typeof importNodes>[1] }) =>
      importNodes(name, items),
    onMutate: () => onBusyChange(true),
    onSuccess: (ids, { name }) => {
      onImported(ids.length, name);
      onClose();
    },
    onError: (reason) => setError(errorMessage(reason, '导入失败，请稍后重试')),
    onSettled: () => onBusyChange(false),
  });

  const reset = () => {
    generation.current += 1;
    setPreview(null);
    setExcluded([]);
    setError(null);
  };
  const known = new Set(existing.map((node) => endpointKey(node.config)));
  const excludedSet = new Set(excluded);
  const selected = preview
    ? preview.nodes.map((node, index) => ({ node, index })).filter(({ index }) => !excludedSet.has(index))
    : [];
  const duplicates = preview ? preview.nodes.filter((node) => known.has(endpointKey(node))).length : 0;

  function runParse() {
    if (parse.isPending || saving) return;
    if (!content.trim()) return setError(mode === 'url' ? '请输入订阅 URL。' : '请粘贴分享链接或订阅内容。');
    if (mode === 'url' && !source.trim()) return setError('请填写订阅名称，导入的节点将按此名称分组。');
    if (new TextEncoder().encode(content).length > 10 * 1024 * 1024) return setError('输入内容超过 10 MiB 限制。');
    reset();
    parse.mutate({ text: content.trim(), mode, revision: generation.current });
  }

  function submit() {
    if (saving || parse.isPending) return;
    if (!preview) return runParse();
    if (!selected.length) return setError('没有选中的节点。');
    const name = source.trim() || '未分组';
    if (name.length > 120) return setError('分组名称最多 120 字。');
    setError(null);
    save({
      name,
      items: selected.map(({ node, index }) => ({ config: node, original_link: preview.links[index] ?? null })),
    });
  }

  async function paste() {
    try {
      const value = await navigator.clipboard.readText();
      setContent((current) => (current ? `${current.trimEnd()}\n${value}` : value));
      reset();
    } catch {
      setError('无法读取剪贴板，请直接粘贴到输入框。');
    }
  }

  const footer = saving
    ? '正在保存节点…'
    : parse.isPending
      ? '正在解析…'
      : preview
        ? `将导入 ${selected.length} 个节点到「${source.trim() || '未分组'}」· 导入为快照，不自动更新、不部署到探针`
        : mode === 'url'
          ? '订阅 URL 仅用于本次获取，不会保存'
          : '解析后可逐条取消，与现有节点地址相同的默认不导入';

  return (
    <ComposeForm
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <FormDialogBody>
        <ComposeHeader
          title="导入外部入站"
          description="从订阅地址或分享链接导入节点。导入为当前快照，不会自动更新订阅，也不会部署到探针。"
        />

        <div className="flex flex-col gap-2">
          <Sentence>
            <SegmentFilter<Mode>
              value={mode}
              onChange={(value) => {
                setMode(value);
                setContent('');
                reset();
              }}
              options={[
                {
                  value: 'url',
                  label: (
                    <span className="flex items-center gap-1.5">
                      <HugeiconsIcon icon={Rss} className="size-3" aria-hidden />
                      订阅 URL
                    </span>
                  ),
                },
                {
                  value: 'text',
                  label: (
                    <span className="flex items-center gap-1.5">
                      <HugeiconsIcon icon={Link2} className="size-3" aria-hidden />
                      链接 / 订阅文本
                    </span>
                  ),
                },
              ]}
              label="导入方式"
            />
            {mode === 'text' && (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                className="ml-auto gap-1.5 text-fg-3"
                onClick={() => void paste()}
              >
                <HugeiconsIcon aria-hidden="true" icon={ClipboardPaste} className="size-3" />
                从剪贴板粘贴
              </Button>
            )}
          </Sentence>

          {mode === 'url' ? (
            <IconInput
              icon={Rss}
              type="url"
              disabled={saving}
              value={content}
              onChange={(e) => {
                setContent(e.target.value);
                reset();
              }}
              placeholder="https://example.com/api/v1/client/subscribe?token=…"
              aria-label="订阅 URL"
              spellCheck={false}
              autoFocus
              inputClassName="font-mono text-12"
            />
          ) : (
            <ComposeCard>
              <textarea
                id={`${id}-text`}
                disabled={saving}
                aria-label="分享链接 / 订阅文本"
                spellCheck={false}
                value={content}
                onChange={(e) => {
                  setContent(e.target.value);
                  reset();
                }}
                rows={6}
                placeholder={'每行一个分享链接，或粘贴 Base64 订阅、Clash YAML\nvless://…\ntrojan://…'}
                className="[field-sizing:content] max-h-60 min-h-32 w-full resize-none bg-transparent px-3 py-2.5 font-mono text-12 leading-5 text-fg outline-none placeholder:font-sans placeholder:text-fg-4"
              />
            </ComposeCard>
          )}

          <Sentence>
            <span>归入分组</span>
            <SuggestInput
              value={source}
              onChange={(next) => {
                setSource(next);
                setError(null);
              }}
              suggestions={existing.map((node) => node.source)}
              createHint={(text) => `新建分组「${text}」`}
              emptyHint={mode === 'url' ? '输入订阅名称，作为新分组' : '留空归入「未分组」'}
              maxLength={120}
              placeholder={mode === 'url' ? '订阅名称（必填）' : '未分组'}
              aria-label={mode === 'url' ? '订阅名称' : '分组名称'}
              aria-required={mode === 'url'}
              className="w-44"
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="ml-auto gap-1.5"
              disabled={parse.isPending || saving || !content.trim()}
              onClick={runParse}
            >
              {parse.isPending ? (
                <HugeiconsIcon
                  aria-hidden="true"
                  icon={LoaderCircle}
                  className="animate-spin motion-reduce:animate-none"
                />
              ) : (
                <HugeiconsIcon aria-hidden="true" icon={ScanSearch} />
              )}
              {preview ? '重新解析' : '解析预览'}
            </Button>
          </Sentence>
        </div>

        {preview && (
          <ComposeSection
            label="解析结果"
            aside={
              preview.nodes.length > 1 && (
                <div className="flex gap-1">
                  <Button type="button" variant="ghost" size="xs" className="text-fg-3" onClick={() => setExcluded([])}>
                    全选
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    className="text-fg-3"
                    onClick={() => setExcluded(preview.nodes.map((_, index) => index))}
                  >
                    全不选
                  </Button>
                </div>
              )
            }
          >
            <div className="flex flex-wrap gap-1.5" aria-live="polite">
              <Pill tone="teal">
                <span className="tnum">{selected.length}</span> / {preview.nodes.length} 已选
              </Pill>
              {duplicates > 0 && <Pill tone="amber">{duplicates} 个与现有节点重复</Pill>}
              {preview.failed > 0 && <Pill tone="rose">{preview.failed} 条解析失败</Pill>}
              {preview.skipped > 0 && <Pill>{preview.skipped} 条缺少地址或端口</Pill>}
            </div>
            <ul className="flex max-h-72 flex-col overflow-y-auto rounded-control bg-inset shadow-[inset_0_0_0_1px_var(--line)] [&>li+li]:shadow-[inset_0_1px_0_var(--line-subtle)]">
              {preview.nodes.map((node, index) => {
                const included = !excludedSet.has(index);
                const duplicate = known.has(endpointKey(node));
                return (
                  <li
                    key={preview.keys[index]}
                    className={cn('flex items-center gap-3 px-3 py-2 transition-opacity', !included && 'opacity-55')}
                  >
                    {duplicate ? (
                      <HugeiconsIcon icon={CopyX} className="size-4 shrink-0 text-amber" aria-hidden />
                    ) : (
                      <HugeiconsIcon icon={CircleCheck} className="size-4 shrink-0 text-teal" aria-hidden />
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="flex min-w-0 items-center gap-2">
                        <span className="truncate text-13 text-fg">{node.name}</span>
                        <Pill mono>{typeLabel(node.type)}</Pill>
                      </span>
                      <span className="block truncate font-mono text-11 text-fg-3">
                        {node.server}:{node.port}
                        {duplicate && <span className="font-sans text-amber"> · 已存在相同地址</span>}
                      </span>
                    </span>
                    <Switch
                      size="sm"
                      aria-label={`导入 ${node.name}`}
                      checked={included}
                      onChange={(checked) =>
                        setExcluded((current) =>
                          checked ? current.filter((item) => item !== index) : [...current, index],
                        )
                      }
                      className="data-checked:bg-accent"
                    />
                  </li>
                );
              })}
            </ul>
            {preview.errors.length > 0 && (
              <ul className="flex flex-col gap-0.5 text-12 text-rose">
                {preview.errors.map((item) => (
                  <li key={item} className="truncate" title={item}>
                    {item}
                  </li>
                ))}
              </ul>
            )}
          </ComposeSection>
        )}
      </FormDialogBody>
      <FormDialogFooter error={error} message={footer}>
        <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={onClose}>
          取消
        </Button>
        <Button type="submit" size="sm" variant="primary" disabled={parse.isPending || saving}>
          {preview ? `导入 ${selected.length} 个节点` : parse.isPending ? '解析中…' : '解析预览'}
          <SubmitKbd />
        </Button>
      </FormDialogFooter>
    </ComposeForm>
  );
}
