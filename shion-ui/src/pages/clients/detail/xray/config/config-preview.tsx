import {
  CopyIcon as Copy,
  GitCompareArrowsIcon as GitCompareArrows,
  TriangleAlertIcon as TriangleAlert,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { type ReactNode, useRef, useState } from 'react';
import { EmptyState } from '@/components/feedback/notice';
import { Button } from '@/components/ui/button';
import { SegmentFilter } from '@/components/ui/segmented';
import { cn } from '@/lib/utils';
import { SummaryLabel } from '@/pages/clients/detail/summary';
import { collapseDiff, diffLines } from '@/services/xray/diff';
import { generateConfig } from '@/services/xray/generate';
import { useXrayConfig } from '@/services/xray/queries';
import { useXrayDraft, useXrayRendered, useXraySnapshot } from '@/services/xray/store';
import { copyText } from '@/utils/clipboard';
import { formatBytes } from '@/utils/format';

/** 配置预览与发布确认共用：生成待发布的 config.json、只读代码视图与差异视图。 */

/**
 * 待发布的 config.json：有本地草稿时在浏览器中按草稿生成，否则使用服务端渲染的最新版本；
 * `snapshot` 为最新发布目标的配置文本，用于比较差异（不代表实际运行快照）。
 */
export function useGeneratedConfig(serverId: string) {
  const config = useXrayConfig(serverId);
  const dirty = !!useXrayDraft(serverId);
  const rendered = useXrayRendered(serverId);
  const generated =
    !dirty && rendered
      ? { json: JSON.parse(rendered), text: rendered, warnings: [] as string[] }
      : generateConfig(config);
  const snapshot = useXraySnapshot(serverId, generated.text);
  return { generated, snapshot, dirty };
}

const tokenPattern = /("(?:\\.|[^"\\])*")(\s*:)?|\b(true|false|null)\b|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g;

/** 轻量 JSON 高亮：键、字符串、数字与字面量分色。 */
function highlight(line: string) {
  const parts: ReactNode[] = [];
  let last = 0;
  for (const match of line.matchAll(tokenPattern)) {
    const index = match.index ?? 0;
    if (index > last) parts.push(line.slice(last, index));
    const [token, string, colon, literal, number] = match;
    if (string && colon) {
      parts.push(
        <span key={index} className="text-sky">
          {string}
        </span>,
        colon,
      );
    } else if (string) {
      parts.push(
        <span key={index} className="text-teal">
          {string}
        </span>,
      );
    } else if (literal) {
      parts.push(
        <span key={index} className="text-violet">
          {literal}
        </span>,
      );
    } else if (number) {
      parts.push(
        <span key={index} className="text-amber">
          {number}
        </span>,
      );
    } else parts.push(token);
    last = index + token.length;
  }
  if (last < line.length) parts.push(line.slice(last));
  return parts;
}

const LINE_HEIGHT = 20;

type OutlineItem = { key: string; label: string; line: number; depth: 0 | 1; count?: number };

/** 结构目录：顶层字段，以及入站 / 出站下按 tag 的条目（依赖 2 空格缩进的生成格式）。 */
function outlineOf(lines: string[]): OutlineItem[] {
  const items: OutlineItem[] = [];
  let section = '';
  lines.forEach((line, index) => {
    const top = /^ {2}"([^"]+)":/.exec(line);
    if (top) {
      section = top[1];
      items.push({ key: `top-${section}`, label: section, line: index + 1, depth: 0 });
      return;
    }
    if (section === 'inbounds' || section === 'outbounds') {
      const tag = /^ {6}"tag": "([^"]*)"/.exec(line);
      if (tag) items.push({ key: `${section}-${index}`, label: tag[1], line: index + 1, depth: 1 });
    }
  });
  for (const item of items) {
    if (item.depth === 0 && (item.label === 'inbounds' || item.label === 'outbounds'))
      item.count = items.filter((entry) => entry.key.startsWith(`${item.label}-`)).length;
  }
  return items;
}

/** 带结构目录与行号的只读 config.json；`className` 覆盖滚动区高度（默认 44rem）。 */
export function CodeViewer({ lines, className }: { lines: string[]; className?: string }) {
  const preRef = useRef<HTMLPreElement>(null);
  const [focusLine, setFocusLine] = useState<number | null>(null);
  const outline = outlineOf(lines);

  function jump(line: number) {
    preRef.current?.scrollTo({ top: Math.max(0, (line - 2) * LINE_HEIGHT), behavior: 'smooth' });
    setFocusLine(line);
    window.setTimeout(() => setFocusLine((current) => (current === line ? null : current)), 1600);
  }

  return (
    <figure className="grid overflow-hidden rounded-card bg-raised shadow-[inset_0_0_0_1px_var(--line-subtle)] md:grid-cols-[13rem_minmax(0,1fr)]">
      <figcaption className="sr-only">config.json 内容</figcaption>
      <nav
        aria-label="配置结构"
        className={cn(
          'hidden max-h-[44rem] flex-col gap-2 overflow-y-auto border-r border-line p-3 md:flex',
          className,
        )}
      >
        <SummaryLabel>结构</SummaryLabel>
        <ul className="flex flex-col">
          {outline.map((item) => (
            <li key={item.key}>
              <button
                type="button"
                onClick={() => jump(item.line)}
                className={cn(
                  'flex h-7 w-full items-center gap-2 rounded-control pr-1.5 text-left font-mono text-12 outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-[var(--focus)]',
                  item.depth === 0 ? 'pl-1.5 text-fg' : 'pl-5 text-fg-3',
                )}
              >
                <span className="min-w-0 flex-1 truncate">{item.label}</span>
                {item.count !== undefined && <span className="text-fg-3 tabular-nums">{item.count}</span>}
                <span className="text-10 text-fg-4 tabular-nums">{item.line}</span>
              </button>
            </li>
          ))}
        </ul>
      </nav>
      <pre
        ref={preRef}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: 可滚动代码区需键盘可达
        tabIndex={0}
        className={cn(
          'max-h-[44rem] overflow-auto py-3 font-mono text-12 leading-5 outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)] focus-visible:ring-inset',
          className,
        )}
      >
        <code>
          {lines
            .map((text, index) => ({ number: index + 1, text }))
            .map((line) => (
              <span
                key={line.number}
                className={cn('flex transition-colors duration-500', focusLine === line.number && 'bg-accent-soft')}
              >
                <span aria-hidden className="w-12 shrink-0 pr-4 text-right text-fg-4 tabular-nums select-none">
                  {line.number}
                </span>
                <span className="pr-4 whitespace-pre">{highlight(line.text)}</span>
              </span>
            ))}
        </code>
      </pre>
    </figure>
  );
}

/** 最新发布目标（左列行号）与当前草稿（右列行号）的逐行差异，未改动的长段折叠。 */
export function DiffViewer({ before, after, className }: { before: string; after: string; className?: string }) {
  const rows = collapseDiff(diffLines(before, after));
  if (before === after) {
    return (
      <EmptyState
        icon={GitCompareArrows}
        title="与最新发布目标一致"
        description="当前草稿与最新发布目标相同，是否生效请查看 Agent 确认状态。"
      />
    );
  }
  return (
    <figure>
      <figcaption className="sr-only">配置差异：新增行以 + 标记，删除行以 − 标记</figcaption>
      <pre
        // biome-ignore lint/a11y/noNoninteractiveTabindex: 可滚动代码区需键盘可达
        tabIndex={0}
        className={cn(
          'max-h-[44rem] overflow-auto rounded-card bg-raised py-2 font-mono text-12 leading-5 shadow-[inset_0_0_0_1px_var(--line-subtle)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]',
          className,
        )}
      >
        <code>
          {rows.map((row) =>
            row.kind === 'gap' ? (
              <span key={row.key} className="flex bg-inset/50 py-0.5 text-11 text-fg-3">
                <span className="w-24 shrink-0" />⋯ {row.hidden} 行未改动
              </span>
            ) : (
              <span
                key={`${row.kind}:${row.oldNo ?? ''}:${row.newNo ?? ''}`}
                className={cn('flex', row.kind === 'add' && 'bg-teal/10', row.kind === 'remove' && 'bg-rose/10')}
              >
                <span aria-hidden className="w-10 shrink-0 pr-2 text-right text-fg-4 tabular-nums select-none">
                  {row.oldNo ?? ''}
                </span>
                <span aria-hidden className="w-10 shrink-0 pr-2 text-right text-fg-4 tabular-nums select-none">
                  {row.newNo ?? ''}
                </span>
                <span
                  className={cn(
                    'w-4 shrink-0 select-none',
                    row.kind === 'add' ? 'text-teal' : row.kind === 'remove' ? 'text-rose' : 'text-transparent',
                  )}
                >
                  {row.kind === 'add' ? '+' : row.kind === 'remove' ? '−' : ' '}
                  <span className="sr-only">{row.kind === 'add' ? '新增' : row.kind === 'remove' ? '删除' : ''}</span>
                </span>
                <span className="pr-4 whitespace-pre">{row.text}</span>
              </span>
            ),
          )}
        </code>
      </pre>
    </figure>
  );
}

type PreviewView = 'config' | 'diff';

/**
 * 发布确认中的新配置预览：已有发布目标时优先展示差异，可切换到完整 config.json（带结构目录）；
 * 生成时的检查提示放在代码上方，发布前即可看到。
 */
export function PublishPreview({ id }: { id: string }) {
  const { generated, snapshot, dirty } = useGeneratedConfig(id);
  const [view, setView] = useState<PreviewView>(snapshot ? 'diff' : 'config');
  const lines = generated.text.split('\n');
  const changes = snapshot ? diffLines(snapshot, generated.text).filter((line) => line.kind !== 'same').length : null;
  const size = new Blob([generated.text]).size;
  return (
    <section aria-label="新配置预览" className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h3 className="text-13 font-medium text-fg">新配置预览</h3>
        <span className="text-12 text-fg-3 tnum">
          <span className="font-mono">config.json</span> · {lines.length} 行 · {formatBytes(size)}
        </span>
        <span className="ml-auto flex items-center gap-1.5">
          <SegmentFilter
            label="预览方式"
            value={view}
            onChange={setView}
            options={[
              { value: 'config', label: '新配置' },
              { value: 'diff', label: '与发布目标差异', count: changes ?? undefined },
            ]}
          />
          <Button variant="outline" size="xs" onClick={() => copyText(generated.text, ' Xray 配置')}>
            <HugeiconsIcon aria-hidden="true" icon={Copy} />
            复制
          </Button>
        </span>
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
      {view === 'config' ? (
        <CodeViewer lines={lines} className="max-h-[22rem]" />
      ) : snapshot ? (
        <DiffViewer before={snapshot} after={generated.text} className="max-h-[22rem]" />
      ) : (
        <EmptyState
          size="sm"
          icon={GitCompareArrows}
          title="尚无发布目标可供比较"
          description="这是首次发布，可在「新配置」中查看完整内容。"
        />
      )}
      <p className="text-11 text-fg-3">
        {dirty
          ? '预览由当前草稿在浏览器中生成；确认后保存为新版本并由服务端渲染下发，左列行号为发布目标、右列为新配置。'
          : '预览为服务端已保存的最新版本；实际是否生效以 Agent 回执为准。'}
      </p>
    </section>
  );
}
