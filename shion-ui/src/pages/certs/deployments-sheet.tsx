import {
  FileSecurityIcon as FileKey2,
  PlusIcon as Plus,
  RefreshCwIcon as RefreshCw,
  Rocket01Icon as Rocket,
  ServerIcon as Server,
  TerminalIcon as Terminal,
  TrashIcon as Trash,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon, type IconSvgElement } from '@hugeicons/react';
import { useId, useState } from 'react';
import { StatusDot } from '@/components/display/cells';
import { addTileClass, EmptyState } from '@/components/feedback/notice';
import { Disclosure } from '@/components/form/compose';
import { SelectMenu } from '@/components/form/controls';
import { CodeTextarea, NumberInput, TextInput } from '@/components/form/fields';
import { EditorSheet, IconWell, SettingsCard, SwitchRow } from '@/components/panels/settings';
import { Button, IconButton } from '@/components/ui/button';
import { SegmentFilter } from '@/components/ui/segmented';
import { cn } from '@/lib/utils';
import type { Cert, CertDeployment, ReloadMode } from '@/services/certs/model';
import { certActions } from '@/services/certs/queries';
import { isReporting } from '@/services/clients/display';
import { useLiveClients } from '@/services/clients/queries';
import { errorMessage } from '@/utils/errors';
import { relativeTime } from '@/utils/format';

const MAX_DEPLOYMENTS = 20;

const defaultPaths = (certId: string) => ({
  cert_path: `/etc/shion-agent/certs/${certId}/fullchain.pem`,
  private_key_path: `/etc/shion-agent/certs/${certId}/privkey.pem`,
});

/** 部署目标的校验：返回首个问题，目标从 1 开始编号。 */
function deploymentsError(items: CertDeployment[]) {
  for (const [index, item] of items.entries()) {
    const at = items.length > 1 ? `目标 ${index + 1}：` : '';
    if (!item.client_id) return `${at}请选择要部署的服务器。`;
    if (!item.cert_path.trim().startsWith('/') || !item.private_key_path.trim().startsWith('/'))
      return `${at}证书与私钥路径需为绝对路径。`;
    if (item.cert_path.trim() === item.private_key_path.trim()) return `${at}证书与私钥不能写入同一个文件。`;
    const timeout = item.command_timeout === undefined ? 60 : item.command_timeout;
    if (timeout === null || !Number.isInteger(timeout) || timeout < 1 || timeout > 300)
      return `${at}命令超时需为 1–300 的整数秒。`;
  }
  return null;
}

/** 部署流程示意：写入文件 → 重载 Xray → Shell 命令，以及失败时的处理。 */
function DeployFlow() {
  const steps: { icon: IconSvgElement; title: string; hint: string }[] = [
    { icon: FileKey2, title: '写入证书与私钥', hint: '原子替换，失败回滚' },
    { icon: RefreshCw, title: '重载 Xray', hint: '可选，失败回滚' },
    { icon: Terminal, title: 'Shell 命令', hint: '可选，失败保留新证书' },
  ];
  return (
    <ol className="grid shrink-0 grid-cols-3 divide-x divide-line-subtle overflow-hidden rounded-card bg-raised shadow-[inset_0_0_0_1px_var(--line)] max-sm:grid-cols-1 max-sm:divide-x-0 max-sm:divide-y">
      {steps.map((step, index) => (
        <li key={step.title} className="flex min-w-0 items-center gap-2.5 px-3.5 py-3">
          <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-inset text-11 font-medium text-fg-2 tnum shadow-[inset_0_0_0_1px_var(--line)]">
            {index + 1}
          </span>
          <span className="flex min-w-0 flex-col">
            <span className="flex items-center gap-1.5 truncate text-12 font-medium text-fg">
              <HugeiconsIcon icon={step.icon} className="size-3.5 shrink-0 text-fg-3" strokeWidth={1.75} aria-hidden />
              {step.title}
            </span>
            <span className="truncate text-11 text-fg-3">{step.hint}</span>
          </span>
        </li>
      ))}
    </ol>
  );
}

/** Path input with a short fixed-width label in front. */
function PathField({
  label,
  value,
  onChange,
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
}) {
  const id = useId();
  return (
    <div className="grid grid-cols-[3.5rem_minmax(0,1fr)] items-center gap-2">
      <label htmlFor={id} className="text-12 text-fg-3">
        {label}
      </label>
      <TextInput
        id={id}
        mono
        value={value}
        placeholder={placeholder}
        aria-invalid={value.trim().startsWith('/') ? undefined : true}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  );
}

function DeploymentTarget({
  cert,
  item,
  index,
  servers,
  onChange,
  onRemove,
}: {
  cert: Cert;
  item: CertDeployment;
  index: number;
  servers: ReturnType<typeof useLiveClients>;
  onChange: (patch: Partial<CertDeployment>) => void;
  onRemove: () => void;
}) {
  const server = servers.find((candidate) => candidate.id === item.client_id);
  const defaults = defaultPaths(cert.id);
  const customPaths = item.cert_path !== defaults.cert_path || item.private_key_path !== defaults.private_key_path;
  const hasCommand = Boolean(item.command?.trim());
  const commandState = item.clear_command
    ? '保存后清除'
    : hasCommand
      ? item.command_configured
        ? '将替换已有命令'
        : '已填写'
      : item.command_configured
        ? '已配置'
        : '未配置';
  const offline = server && (!server.enabled || !isReporting(server));
  const status =
    item.last_status === 'success'
      ? { tint: 'teal' as const, label: '已部署' }
      : item.last_status === 'error'
        ? { tint: 'rose' as const, label: '上次失败' }
        : item.last_status === 'pending'
          ? { tint: 'sky' as const, label: '部署中' }
          : null;

  return (
    <section
      aria-label={`部署目标 ${index + 1}`}
      className="flex shrink-0 flex-col overflow-hidden rounded-card bg-raised shadow-[inset_0_0_0_1px_var(--line)]"
    >
      <header className="flex items-center gap-3 px-4 pt-3.5 pb-3">
        <IconWell icon={Server} size="sm" />
        <div className="min-w-0 flex-1">
          <SelectMenu
            value={item.client_id}
            ariaLabel={`目标 ${index + 1} 的服务器`}
            placeholder={item.client_id ? '已删除的服务器' : '选择服务器'}
            options={servers.map((candidate) => ({
              value: candidate.id,
              label: (
                <span className="flex min-w-0 items-center gap-2">
                  <span
                    aria-hidden
                    className={cn(
                      'size-1.5 shrink-0 rounded-full',
                      candidate.enabled && isReporting(candidate) ? 'bg-teal' : 'bg-fg-4',
                    )}
                  />
                  <span className="truncate">{candidate.name}</span>
                </span>
              ),
            }))}
            onChange={(client_id) => onChange({ client_id })}
          />
        </div>
        <IconButton label={`移除目标 ${index + 1}`} title="移除目标" className="hover:text-rose" onClick={onRemove}>
          <HugeiconsIcon aria-hidden="true" icon={Trash} strokeWidth={1.5} />
        </IconButton>
      </header>
      {(status || offline) && (
        <p className="-mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 px-4 pb-3 pl-14 text-12 text-fg-3">
          {status && (
            <StatusDot
              tint={status.tint}
              label={status.label}
              detail={item.last_deployed_at ? relativeTime(item.last_deployed_at) : undefined}
            />
          )}
          {offline && <span className="text-amber">探针当前离线，部署会在重新接入后失败或待核对</span>}
        </p>
      )}

      <div className="flex flex-col border-t border-line-subtle [&>*+*]:border-t [&>*+*]:border-line-subtle">
        <div className="flex flex-col gap-2 px-4 py-3">
          <div className="flex min-h-6 items-center justify-between gap-3">
            <span className="text-13 font-medium text-fg">文件路径</span>
            {customPaths && (
              <Button variant="ghost" size="xs" className="text-fg-3" onClick={() => onChange(defaults)}>
                恢复默认
              </Button>
            )}
          </div>
          <PathField
            label="证书链"
            value={item.cert_path}
            placeholder={defaults.cert_path}
            onChange={(cert_path) => onChange({ cert_path })}
          />
          <PathField
            label="私钥"
            value={item.private_key_path}
            placeholder={defaults.private_key_path}
            onChange={(private_key_path) => onChange({ private_key_path })}
          />
          <p className="text-12 text-fg-3">
            绝对路径，须位于 Agent 配置 <code>certificate_paths</code> 允许的目录内（默认含
            /etc/shion-agent/certs、/etc/ssl、/etc/nginx 等）；目录不存在时由 Agent 创建，私钥以 0600 权限写入。
          </p>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 px-4 py-3">
          <div className="min-w-0">
            <p className="text-13 font-medium text-fg">写入后</p>
            <p className="mt-0.5 text-12 text-fg-3">
              {item.reload === 'xray' ? 'Xray 正在运行时重载以加载新证书。' : '只写入文件，不重载任何服务。'}
            </p>
          </div>
          <SegmentFilter<ReloadMode>
            label="写入后的操作"
            value={item.reload}
            onChange={(reload) => onChange({ reload })}
            options={[
              { value: 'none', label: '不重载' },
              { value: 'xray', label: '重载 Xray' },
            ]}
          />
        </div>

        <div className="px-4 py-3">
          <Disclosure
            title="部署后 Shell 命令"
            summary={commandState}
            defaultOpen={hasCommand || item.command_configured}
          >
            <CodeTextarea
              aria-label={`目标 ${index + 1} 的部署后 Shell 命令`}
              value={item.command ?? ''}
              maxLength={16384}
              rows={3}
              disabled={item.clear_command}
              placeholder={
                item.clear_command
                  ? '保存后将清除已有命令'
                  : item.command_configured
                    ? '已保存命令（不回显）；留空保留，输入新命令替换'
                    : '例如 systemctl reload nginx'
              }
              onChange={(event) => onChange({ command: event.target.value, clear_command: false })}
            />
            <p className="text-12 text-fg-3">
              Agent 配置 <code>tools_enabled: false</code> 时会拒绝带命令的部署（command_disabled）。
            </p>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-12 text-fg-3">
              <span>超时</span>
              <NumberInput
                aria-label={`目标 ${index + 1} 的命令超时（秒）`}
                value={item.command_timeout === undefined ? 60 : item.command_timeout}
                onChange={(command_timeout) => onChange({ command_timeout })}
                className="h-7 w-16 text-center"
              />
              <span>秒（1–300），以 /bin/sh 在 Agent 上执行，输出不保存。</span>
              {item.command_configured && (
                <Button
                  variant="ghost"
                  size="xs"
                  className={cn('ml-auto', item.clear_command ? 'text-fg-2' : 'text-rose')}
                  onClick={() => onChange({ clear_command: !item.clear_command, command: '' })}
                >
                  {item.clear_command ? '撤销清除' : '清除已有命令'}
                </Button>
              )}
            </div>
          </Disclosure>
        </div>
      </div>
    </section>
  );
}

export function DeploymentsSheet({ cert, onClose }: { cert: Cert; onClose: () => void }) {
  const servers = useLiveClients(false);
  const [items, setItems] = useState<CertDeployment[]>(cert.deployments);
  const [auto, setAuto] = useState(cert.auto_deploy);
  const [error, setError] = useState<string | null>(null);
  const change = (id: string, patch: Partial<CertDeployment>) => {
    setItems((current) => current.map((item) => (item.id === id ? { ...item, ...patch } : item)));
    setError(null);
  };
  const add = () => {
    // Default to a server that has no target yet, so adding several targets in a row spreads them out.
    const used = new Set(items.map((item) => item.client_id));
    const next = servers.find((server) => !used.has(server.id)) ?? servers[0];
    setItems((current) => [
      ...current,
      {
        id: crypto.randomUUID(),
        type: 'agent',
        client_id: next?.id ?? '',
        reload: 'none',
        command: '',
        command_timeout: 60,
        ...defaultPaths(cert.id),
        last_status: null,
        last_error: null,
        last_deployed_at: null,
      },
    ]);
    setError(null);
  };

  async function save() {
    const issue = deploymentsError(items);
    if (issue) return setError(issue);
    try {
      await certActions.saveDeployments(cert.id, items, auto);
      onClose();
    } catch (reason) {
      setError(errorMessage(reason, '保存失败'));
    }
  }

  const removed = cert.deployments.filter((original) => !items.some((item) => item.id === original.id)).length;

  return (
    <EditorSheet
      open
      icon={Rocket}
      title="部署目标"
      description={`${cert.name} · 通过 Agent 写入证书文件，按需重载 Xray 并执行命令。`}
      onOpenChange={(open) => !open && onClose()}
      error={error}
      submitLabel="保存部署目标"
      onSubmit={save}
    >
      <DeployFlow />

      <SettingsCard title="自动部署" icon={Rocket}>
        <SwitchRow
          label="续期后自动部署"
          hint={
            cert.source === 'manual'
              ? '手动上传的证书不会自动续期；替换文件后需手动部署。'
              : '签发或续期成功后，自动部署到下方全部目标。'
          }
          checked={auto}
          onCheckedChange={(value) => {
            setAuto(value);
            setError(null);
          }}
        />
      </SettingsCard>

      <div className="flex items-end justify-between gap-3 px-1">
        <div className="min-w-0">
          <h3 className="text-13 font-medium text-fg">
            目标服务器
            <span className="ml-1.5 text-12 font-normal text-fg-3 tnum">
              {items.length}/{MAX_DEPLOYMENTS}
            </span>
          </h3>
          <p className="mt-0.5 text-12 text-fg-3">
            {removed > 0
              ? `将移除 ${removed} 个目标；已写入远端的证书文件不会被删除。`
              : '同一台服务器可添加多个目标，写入不同路径。'}
          </p>
        </div>
      </div>

      {items.length === 0 ? (
        <EmptyState
          size="sm"
          icon={Server}
          title="还没有部署目标"
          description={
            servers.length
              ? '添加探针所在的服务器，证书签发或续期后即可一键部署。'
              : '还没有接入的服务器，请先在节点管理中接入 Agent。'
          }
        />
      ) : (
        items.map((item, index) => (
          <DeploymentTarget
            key={item.id}
            cert={cert}
            item={item}
            index={index}
            servers={servers}
            onChange={(patch) => change(item.id, patch)}
            onRemove={() => {
              setItems((current) => current.filter((x) => x.id !== item.id));
              setError(null);
            }}
          />
        ))
      )}

      <button
        type="button"
        disabled={items.length >= MAX_DEPLOYMENTS || servers.length === 0}
        onClick={add}
        className={cn(
          addTileClass,
          'flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-card text-13 outline-none disabled:pointer-events-none disabled:opacity-45',
        )}
      >
        <HugeiconsIcon aria-hidden="true" icon={Plus} className="size-4" strokeWidth={1.75} />
        {items.length >= MAX_DEPLOYMENTS ? `最多 ${MAX_DEPLOYMENTS} 个目标` : '添加部署目标'}
      </button>
    </EditorSheet>
  );
}
