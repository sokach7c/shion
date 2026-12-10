import {
  Alert02Icon as Alert,
  CheckIcon as Check,
  ArrowRight01Icon as Chevron,
  CopyIcon as Copy,
  EyeIcon as Eye,
  ViewOffSlashIcon as EyeOff,
  TerminalIcon as Terminal,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { type ReactNode, useEffect, useState } from 'react';
import { LoadingBlock } from '@/components/feedback/loading';
import { Notice } from '@/components/feedback/notice';
import { IconWell } from '@/components/panels/settings';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { useRetained } from '@/hooks/use-dialog-content';
import { cn } from '@/lib/utils';
import { useLiveClients } from '@/services/clients/queries';
import { copyText } from '@/utils/clipboard';

export type InstallationCommandState = {
  id: string;
  name: string;
  status: 'loading' | 'ready' | 'error';
  command: string;
  error: string;
};

const requirements = ['Linux amd64 / arm64', 'systemd', 'root 权限', 'curl'];
const logCommand = 'journalctl -u shion-agent.service -f';

/** 把命令中的接入凭据替换为圆点，复制时仍使用完整命令。 */
function maskToken(command: string) {
  return command.replace(
    /(--token\s+)('[^']*'|"[^"]*"|\S+)/,
    (_, flag: string, token: string) => `${flag}${'•'.repeat(Math.min(24, Math.max(8, token.length)))}`,
  );
}

function InlineCode({ children, copy }: { children: string; copy?: boolean }) {
  return (
    <span className="inline-flex max-w-full items-center gap-1 rounded-xs bg-inset px-1.5 py-px align-middle font-mono text-11 text-fg shadow-[inset_0_0_0_1px_var(--line-subtle)]">
      <span className="truncate">{children}</span>
      {copy && (
        <button
          type="button"
          aria-label={`复制 ${children}`}
          onClick={() => void copyText(children, '命令')}
          className="grid size-4 shrink-0 place-items-center rounded-xs text-fg-3 hover:text-fg"
        >
          <HugeiconsIcon icon={Copy} className="size-3" strokeWidth={1.75} aria-hidden="true" />
        </button>
      )}
    </span>
  );
}

function Step({ index, title, children }: { index: number; title: string; children: ReactNode }) {
  return (
    <li className="grid grid-cols-[1.25rem_minmax(0,1fr)] gap-x-2.5">
      <span className="grid size-5 place-items-center rounded-full bg-inset font-mono text-11 text-fg-2 shadow-[inset_0_0_0_1px_var(--line)]">
        {index}
      </span>
      <div className="min-w-0 pt-px">
        <p className="text-13 font-medium text-fg">{title}</p>
        <p className="mt-0.5 text-12 leading-relaxed text-fg-3">{children}</p>
      </div>
    </li>
  );
}

/** 首次接入状态：从客户端列表快照读取，列表刷新后自动更新。 */
function ConnectionStatus({ id }: { id: string }) {
  const client = useLiveClients(false).find((row) => row.id === id);
  if (!client) return null;
  const waiting = client.status === 'pending';
  return (
    <div
      role="status"
      aria-live="polite"
      className={cn(
        'flex items-center gap-2.5 rounded-control px-3 py-2 text-12',
        waiting
          ? 'bg-inset text-fg-2 shadow-[inset_0_0_0_1px_var(--line-subtle)]'
          : 'bg-teal/10 text-teal shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--data-teal)_25%,transparent)]',
      )}
    >
      <span
        aria-hidden="true"
        className={cn('size-2 shrink-0 rounded-full', waiting ? 'live-dot bg-amber' : 'bg-teal')}
      />
      {waiting ? (
        <span>等待 Agent 首次接入…执行命令后，接入成功会在此处与客户端列表中显示。</span>
      ) : (
        <span>
          Agent 已接入{client.agentVersion ? `（${client.agentVersion}）` : ''}。重新执行命令可覆盖安装并重启服务。
        </span>
      )}
    </div>
  );
}

/**
 * 安装 Agent：环境要求、命令（凭据默认隐藏，复制为完整命令）、凭据安全提示、执行步骤、
 * 常见问题与首次接入状态。
 */
export function InstallationCommandDialog({
  state: current,
  onClose,
  onRetry,
}: {
  state: InstallationCommandState | null;
  onClose: () => void;
  onRetry: () => void;
}) {
  // 关闭退场时保留最后一次的命令与说明，避免弹窗内容清空后闪成空框
  const state = useRetained(current);
  const [reveal, setReveal] = useState(false);
  const [copied, setCopied] = useState(false);
  const ready = state?.status === 'ready' && Boolean(state.command);
  // 每次打开（或切换客户端）重置显示状态
  const key = state ? `${state.id}:${state.status}` : '';
  const [shownKey, setShownKey] = useState(key);
  if (key !== shownKey) {
    setShownKey(key);
    if (key) {
      setReveal(false);
      setCopied(false);
    }
  }
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const copy = async () => {
    if (state?.status !== 'ready') return;
    const success = await copyText(state.command, '安装命令');
    setCopied(success);
  };

  return (
    <Dialog
      open={current !== null}
      onClose={onClose}
      title="安装 Agent"
      description={state ? `${state.name} · 在目标服务器上以 root 用户执行下方命令` : undefined}
      icon={<IconWell icon={Terminal} />}
      width={640}
      bodyClassName="pb-5"
      footer={
        <>
          <span className="mr-auto hidden text-12 text-fg-3 sm:inline">命令只在此处显示，不进入列表或审计记录。</span>
          <Button variant="ghost" onClick={onClose}>
            关闭
          </Button>
          {state?.status === 'error' ? (
            <Button variant="primary" onClick={onRetry}>
              重新生成
            </Button>
          ) : (
            <Button variant="primary" disabled={!ready} onClick={() => void copy()}>
              <HugeiconsIcon aria-hidden="true" icon={copied ? Check : Copy} />
              {copied ? '已复制' : '复制命令'}
            </Button>
          )}
        </>
      }
    >
      {state && (
        <div className="flex flex-col gap-4">
          <ul aria-label="环境要求" className="flex flex-wrap gap-1.5">
            {requirements.map((item) => (
              <li
                key={item}
                className="inline-flex h-6 items-center rounded-xs px-2 text-11 text-fg-2 shadow-[inset_0_0_0_1px_var(--line)]"
              >
                {item}
              </li>
            ))}
          </ul>

          {state.status === 'loading' && (
            <LoadingBlock
              label="正在生成安装命令…"
              className="min-h-24 rounded-card bg-inset shadow-[inset_0_0_0_1px_var(--line-subtle)]"
            />
          )}
          {state.status === 'error' && (
            <Notice tone="error" title="生成安装命令失败">
              {state.error}
            </Notice>
          )}
          {ready && (
            <div className="relative overflow-hidden rounded-card bg-inset shadow-[inset_0_0_0_1px_var(--line)]">
              <div className="flex items-center justify-between gap-2 border-b border-line-subtle px-3 py-1.5">
                <span className="truncate text-11 text-fg-3">
                  {reveal ? 'bash · root' : '凭据已隐藏，复制仍为完整命令'}
                </span>
                <div className="flex items-center gap-0.5">
                  <Button
                    size="xs"
                    variant="ghost"
                    aria-pressed={reveal}
                    onClick={() => setReveal((v) => !v)}
                    className="text-fg-3"
                  >
                    <HugeiconsIcon aria-hidden="true" icon={reveal ? EyeOff : Eye} />
                    {reveal ? '隐藏凭据' : '显示凭据'}
                  </Button>
                  <Button size="xs" variant="ghost" onClick={() => void copy()} className="text-fg-3">
                    <HugeiconsIcon aria-hidden="true" icon={copied ? Check : Copy} />
                    {copied ? '已复制' : '复制'}
                  </Button>
                </div>
              </div>
              <pre
                className={cn(
                  'max-h-40 overflow-auto px-3 py-2.5 font-mono text-12 leading-6 break-all whitespace-pre-wrap text-fg',
                  reveal ? 'select-all' : 'select-none',
                )}
              >
                <span aria-hidden="true" className="mr-2 text-fg-4 select-none">
                  #
                </span>
                {reveal ? state.command : maskToken(state.command)}
              </pre>
            </div>
          )}

          {state.status !== 'error' && (
            <div className="flex items-start gap-2.5 rounded-control bg-amber/10 px-3 py-2.5 text-12 leading-relaxed text-fg-2 shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--data-amber)_25%,transparent)]">
              <HugeiconsIcon
                icon={Alert}
                className="mt-0.5 size-3.5 shrink-0 text-amber"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <p>
                命令中的 <InlineCode>--token</InlineCode>{' '}
                是该客户端的接入凭据，持有者可以冒充此客户端接入主控。请勿发到群聊、工单或公开仓库；复制时会包含完整凭据。
              </p>
            </div>
          )}

          <section aria-labelledby="install-steps" className="flex flex-col gap-2.5">
            <h3 id="install-steps" className="text-12 font-medium text-fg-2">
              执行后会发生什么
            </h3>
            <ol className="flex flex-col gap-3">
              <Step index={1} title="下载并校验安装包">
                从主控获取已验证的发布清单与临时下载地址（30 分钟有效），下载对应架构的 Agent 并校验文件完整性。
              </Step>
              <Step index={2} title="写入配置并注册服务">
                安装到 <InlineCode>/usr/local/bin/shion-agent</InlineCode>，配置写入{' '}
                <InlineCode>/etc/shion-agent/config.yml</InlineCode>，注册并启动 systemd 服务
                shion-agent；启动失败会恢复原安装文件。
              </Step>
              <Step index={3} title="接入主控">
                Agent 按客户端的连接模式接入主控，首次上报后显示系统信息与监控数据。
              </Step>
            </ol>
          </section>

          <ConnectionStatus id={state.id} />

          <details className="group rounded-control shadow-[inset_0_0_0_1px_var(--line-subtle)] [&_summary::-webkit-details-marker]:hidden">
            <summary className="flex cursor-pointer items-center justify-between px-3 py-2 text-12 font-medium text-fg-2 select-none hover:text-fg">
              常见问题
              <HugeiconsIcon
                icon={Chevron}
                className="size-3.5 text-fg-3 transition-transform group-open:rotate-90"
                strokeWidth={1.75}
                aria-hidden="true"
              />
            </summary>
            <ul className="flex flex-col gap-2 border-t border-line-subtle px-3 py-2.5 text-12 leading-relaxed text-fg-3">
              <li>
                提示「请以 root 用户执行」：先执行 <InlineCode copy>sudo -i</InlineCode> 切换到 root，或把命令中的{' '}
                <InlineCode>bash</InlineCode> 改为 <InlineCode>sudo bash</InlineCode>。
              </li>
              <li>
                提示「缺少必要依赖」：Debian / Ubuntu 执行 <InlineCode copy>apt install -y curl</InlineCode>
                ，RHEL 系使用 dnf / yum 安装 curl。
              </li>
              <li>提示发布清单或下载失败：确认系统设置中的 S3 发布源已配置，并已发布签名安装包。</li>
              <li>
                长时间没有接入：查看服务日志 <InlineCode copy>{logCommand}</InlineCode>，并确认服务器能访问主控地址。
              </li>
              <li>重复执行同一命令会覆盖安装并重启 Agent；卸载命令在客户端卡片菜单的「复制卸载命令」中。</li>
            </ul>
          </details>
        </div>
      )}
    </Dialog>
  );
}
