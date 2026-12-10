import {
  CopyIcon as Copy,
  FileTextIcon as FileText,
  FolderOpenIcon as FolderOpen,
  RefreshCwIcon as RefreshCw,
  SearchRemoveIcon as SearchRemove,
  TextWrapIcon as TextWrap,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  deleteClientLogFileApi,
  listClientLogFilesApi,
  readClientLogApi,
  type ClientLogService as Service,
} from '@/apis/clients';
import { ConfirmPopover } from '@/components/feedback/confirm-popover';
import { EmptyState } from '@/components/feedback/notice';
import { IconWell } from '@/components/panels/settings';
import { TableSearch } from '@/components/table/table-toolbar';
import { Button, IconButton } from '@/components/ui/button';
import {
  DialogCloseButton,
  DialogDescription,
  DialogOverlay,
  DialogTitle,
  dialogSurfaceClass,
} from '@/components/ui/dialog';
import { Segmented } from '@/components/ui/segmented';
import { toast } from '@/components/ui/toast';
import { cn } from '@/lib/utils';
import { queryKeys } from '@/services/query-keys';
import { copyText } from '@/utils/clipboard';
import { formatBytes } from '@/utils/format';

const services: Service[] = ['agent', 'xray-error', 'xray-access'];
const serviceLabels: Record<Service, string> = {
  agent: 'Agent',
  'xray-error': 'Xray 运行',
  'xray-access': 'Xray 访问',
};

/** 按日志级别着色：错误玫红、警告琥珀、调试弱化，其余为正文色。 */
function lineTone(line: string) {
  if (/\b(error|fatal|panic|ERRO|ERR)\b/i.test(line)) return 'text-rose';
  if (/\b(warn|warning|WARN)\b/i.test(line)) return 'text-amber';
  if (/\b(debug|DEBU|DBG)\b/i.test(line)) return 'text-fg-3';
  return 'text-fg-2';
}

/**
 * 客户端日志（大窗口弹窗）：顶部为来源切换与工具（筛选、换行、自动刷新、复制、文件），
 * 中间为带行号的日志正文，可展开右侧文件面板清理受管日志；底部为读取说明与行数。
 */
export function ServerLogs({ id, name, onClose }: { id: string; name?: string; onClose: () => void }) {
  const [service, setService] = useState<Service>('agent');
  const [live, setLive] = useState(false);
  const [wrap, setWrap] = useState(true);
  const [filter, setFilter] = useState('');
  const [showFiles, setShowFiles] = useState(false);
  const cache = useQueryClient();
  const scrollRef = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);

  const query = useQuery({
    queryKey: queryKeys.clients.logs(id, service),
    queryFn: ({ signal }) => readClientLogApi(id, service, 500, signal),
    refetchInterval: live ? 5000 : false,
    gcTime: 0,
  });
  const files = useQuery({
    queryKey: queryKeys.clients.logFiles(id),
    queryFn: ({ signal }) => listClientLogFilesApi(id, signal),
    enabled: showFiles,
    gcTime: 0,
  });

  // 日志正文不在主控留存：关闭时取消请求并丢弃缓存
  useEffect(
    () => () => {
      void cache.cancelQueries({ queryKey: queryKeys.clients.logs(id) });
      cache.removeQueries({ queryKey: queryKeys.clients.logs(id) });
      cache.removeQueries({ queryKey: queryKeys.clients.logFiles(id) });
    },
    [cache, id],
  );

  const allRows = (query.data?.logs ?? '')
    .replace(/\n$/, '')
    .split('\n')
    .map((text, index) => ({ no: index + 1, text }));
  const needle = filter.trim().toLowerCase();
  const lines = query.data?.logs
    ? {
        total: allRows.length,
        rows: needle ? allRows.filter((row) => row.text.toLowerCase().includes(needle)) : allRows,
      }
    : { total: 0, rows: [] as typeof allRows };

  // 停在底部时，新内容到达后保持跟随末尾
  useLayoutEffect(() => {
    const node = scrollRef.current;
    if (node && pinned.current && lines.rows.length) node.scrollTop = node.scrollHeight;
  }, [lines]);

  function switchService(next: Service) {
    void cache.cancelQueries({ queryKey: queryKeys.clients.logs(id, service) });
    cache.removeQueries({ queryKey: queryKeys.clients.logs(id, service) });
    pinned.current = true;
    setService(next);
  }

  const { mutate: clear, isPending: busy } = useMutation({
    mutationFn: async (file: string) => {
      await deleteClientLogFileApi(id, file);
      await Promise.all([query.refetch(), files.refetch()]);
    },
    onSuccess: () => toast.success('日志已清理'),
  });

  const updatedAt = query.dataUpdatedAt
    ? new Date(query.dataUpdatedAt).toLocaleTimeString('zh-CN', { hour12: false })
    : null;

  return (
    <DialogOverlay
      open
      onClose={onClose}
      className={cn(dialogSurfaceClass, 'h-[min(880px,calc(100vh-48px))] max-h-none')}
      style={{ width: 'min(1280px, calc(100vw - 32px))' }}
    >
      <header className="flex items-start gap-3 px-5 pt-4 pb-3">
        <IconWell icon={FileText} />
        <div className="min-w-0 flex-1">
          <DialogTitle className="truncate text-16 font-medium text-fg">
            客户端日志{name && <span className="font-normal text-fg-3"> · {name}</span>}
          </DialogTitle>
          <DialogDescription className="mt-0.5 text-13 text-fg-3">
            最近 500 行，最多读取 1 MiB；日志只从 Agent 实时读取，不保存在主控。
          </DialogDescription>
        </div>
        <DialogCloseButton />
      </header>

      <div className="flex flex-wrap items-center gap-2 px-5 pb-3">
        <Segmented
          label="日志来源"
          value={service}
          onChange={switchService}
          options={services}
          renderOption={(key) => serviceLabels[key]}
        />
        <TableSearch
          value={filter}
          onChange={setFilter}
          label="筛选日志"
          placeholder="筛选包含的文字…"
          clearLabel="清除筛选"
        />
        <span className="flex-1" />
        <Button
          variant="outline"
          size="sm"
          aria-pressed={live}
          className={cn('gap-1.5', live && 'bg-selected')}
          onClick={() => setLive(!live)}
        >
          <span aria-hidden="true" className={cn('size-1.5 rounded-full', live ? 'live-dot' : 'bg-fg-4')} />
          {live ? '自动刷新中' : '自动刷新'}
        </Button>
        <IconButton label="刷新" title="刷新" disabled={query.isFetching} onClick={() => void query.refetch()}>
          <HugeiconsIcon
            aria-hidden="true"
            icon={RefreshCw}
            strokeWidth={1.5}
            className={cn(query.isFetching && 'animate-spin motion-reduce:animate-none')}
          />
        </IconButton>
        <IconButton
          label={wrap ? '取消自动换行' : '自动换行'}
          title="自动换行"
          aria-pressed={wrap}
          className={cn(wrap && 'bg-selected text-fg')}
          onClick={() => setWrap(!wrap)}
        >
          <HugeiconsIcon aria-hidden="true" icon={TextWrap} strokeWidth={1.5} />
        </IconButton>
        <IconButton
          label="复制当前显示的日志"
          title="复制"
          disabled={!lines.rows.length}
          onClick={() => void copyText(lines.rows.map((row) => row.text).join('\n'), '日志')}
        >
          <HugeiconsIcon aria-hidden="true" icon={Copy} strokeWidth={1.5} />
        </IconButton>
        <Button
          variant="outline"
          size="sm"
          aria-pressed={showFiles}
          aria-controls="client-log-files"
          className={cn('gap-1.5', showFiles && 'bg-selected')}
          onClick={() => setShowFiles(!showFiles)}
        >
          <HugeiconsIcon aria-hidden="true" icon={FolderOpen} strokeWidth={1.5} />
          日志文件
        </Button>
      </div>

      <div
        className={cn(
          'grid min-h-0 flex-1 border-t border-line-subtle',
          showFiles && 'md:grid-cols-[minmax(0,1fr)_18rem]',
        )}
      >
        <div
          ref={scrollRef}
          onScroll={(event) => {
            const node = event.currentTarget;
            pinned.current = node.scrollHeight - node.scrollTop - node.clientHeight < 24;
          }}
          className={cn(
            'min-h-0 overflow-auto bg-inset/50 py-2 font-mono text-12 leading-5',
            showFiles && 'max-md:hidden',
          )}
          role="log"
          aria-live={live ? 'polite' : 'off'}
          aria-label={`${serviceLabels[service]}日志`}
        >
          {query.isPending ? (
            <p role="status" className="px-5 py-6 font-sans text-13 text-fg-3">
              正在读取日志…
            </p>
          ) : query.error ? (
            <div role="alert" className="flex items-center gap-2 px-5 py-6 font-sans text-13 text-rose">
              {query.error.message}
              <Button size="xs" variant="outline" onClick={() => void query.refetch()}>
                重试
              </Button>
            </div>
          ) : !lines.total ? (
            <EmptyState framed={false} size="sm" icon={FileText} description="暂无日志。" className="font-sans" />
          ) : !lines.rows.length ? (
            <EmptyState
              framed={false}
              size="sm"
              icon={SearchRemove}
              description={`没有包含「${filter.trim()}」的行。`}
              className="font-sans"
            />
          ) : (
            <ol className={cn('min-w-full', !wrap && 'w-max')}>
              {lines.rows.map((row) => (
                <li key={row.no} className="flex gap-4 px-5 hover:bg-hover">
                  <span aria-hidden="true" className="w-9 shrink-0 text-right text-fg-4 tnum select-none">
                    {row.no}
                  </span>
                  <span
                    className={cn(
                      'min-w-0 flex-1',
                      wrap ? 'break-all whitespace-pre-wrap' : 'whitespace-pre',
                      lineTone(row.text),
                    )}
                  >
                    {row.text || ' '}
                  </span>
                </li>
              ))}
            </ol>
          )}
        </div>

        {showFiles && (
          <aside
            id="client-log-files"
            aria-label="日志文件"
            className="flex min-h-0 flex-col border-line-subtle md:border-l"
          >
            <div className="flex items-center justify-between gap-2 px-4 pt-3 pb-2">
              <span className="text-13 font-medium text-fg">日志文件</span>
              <IconButton
                size="xs"
                label="刷新文件列表"
                disabled={files.isFetching}
                onClick={() => void files.refetch()}
              >
                <HugeiconsIcon aria-hidden="true" icon={RefreshCw} strokeWidth={1.5} />
              </IconButton>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
              {files.isPending ? (
                <p role="status" className="px-2 py-3 text-12 text-fg-3">
                  正在读取文件列表…
                </p>
              ) : files.error ? (
                <div role="alert" className="flex items-center gap-2 px-2 py-3 text-12 text-rose">
                  文件列表加载失败
                  <Button size="xs" variant="outline" onClick={() => void files.refetch()}>
                    重试
                  </Button>
                </div>
              ) : !files.data.files.length ? (
                <p className="px-2 py-3 text-12 text-fg-3">没有受管日志文件。</p>
              ) : (
                <ul className="flex flex-col gap-px">
                  {files.data.files.map((file) => (
                    <li key={file.name} className="flex items-center gap-2 rounded-control px-2 py-1.5 hover:bg-hover">
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-mono text-12 text-fg" title={file.name}>
                          {file.name}
                        </span>
                        <span className="text-11 text-fg-3 tnum">
                          {formatBytes(file.size)}
                          {file.active && ' · 当前文件'}
                        </span>
                      </span>
                      <ConfirmPopover
                        align="end"
                        variant="destructive"
                        title={`${file.active ? '清空' : '删除'} ${file.name}？`}
                        description={
                          file.active ? '当前日志文件将被清空，此操作不可恢复。' : '轮转备份将被删除，此操作不可恢复。'
                        }
                        confirmText={file.active ? '清空' : '删除'}
                        onConfirm={() => clear(file.name)}
                        trigger={
                          <Button variant="ghost" size="xs" disabled={busy}>
                            {file.active ? '清空' : '删除'}
                          </Button>
                        }
                      />
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <p className="border-t border-line-subtle px-4 py-2 text-11 text-pretty text-fg-3">
              清空当前文件或删除轮转备份，操作进入审计，不可恢复。
            </p>
          </aside>
        )}
      </div>

      <footer className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-line-subtle bg-inset/60 px-5 py-2 text-12 text-fg-3">
        <span className="min-w-0 truncate">
          {query.data?.message}
          {query.data?.truncated && <span className="text-amber"> · 仅展示末尾日志，内容可能已截断</span>}
        </span>
        <span className="ml-auto shrink-0 tnum">
          {filter.trim() ? `${lines.rows.length} / ${lines.total} 行` : `${lines.total} 行`}
          {updatedAt && ` · 更新于 ${updatedAt}`}
        </span>
      </footer>
    </DialogOverlay>
  );
}
