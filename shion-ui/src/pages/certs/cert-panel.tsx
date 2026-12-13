import {
  ChevronLeftIcon as ChevronLeft,
  ChevronRightIcon as ChevronRight,
  AlertCircleIcon as CircleAlert,
  Clock01Icon as Clock,
  Download01Icon as Download,
  FlaskConicalIcon as FlaskConical,
  KeyRoundIcon as KeyRound,
  PencilIcon as Pencil,
  RefreshCwIcon as RefreshCw,
  RocketIcon as Rocket,
  ServerIcon as Server,
  ShieldCheckIcon as ShieldCheck,
  TerminalIcon as Terminal,
  Upload01Icon as Upload,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { getCertificateHistoryApi, reconcileCertificateApi, retryCertificateCommandApi } from '@/apis/certificates';
import { Dash, StatusDot, Tag } from '@/components/display/cells';
import { LoadingText } from '@/components/feedback/loading';
import { EmptyState } from '@/components/feedback/notice';
import {
  DetailField,
  DetailFields,
  DetailHeader,
  DetailMark,
  DetailPanel,
  DetailSection,
} from '@/components/panels/detail-panel';
import { Button, IconButton } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { toast } from '@/components/ui/toast';
import { tintClasses } from '@/constants/tint';
import { queryClient } from '@/lib/query-client';
import { cn } from '@/lib/utils';
import type { CertActions } from '@/pages/certs/cert-actions';
import {
  type Cert,
  type CertDeployment,
  type CertEvent,
  daysLeft,
  deploymentLabel,
  formatDate,
  healthMeta,
  healthOf,
  leftLabel,
  leftTint,
  lifetimeDays,
  lifetimeRatio,
  renewAt,
} from '@/services/certs/model';
import { certActions, downloadCertificate, useCertificates } from '@/services/certs/queries';
import { isReporting } from '@/services/clients/display';
import { useLiveClients } from '@/services/clients/queries';
import { queryKeys } from '@/services/query-keys';
import { confirmDialog } from '@/stores/confirmation';
import { initialsOf } from '@/utils/avatar';
import { errorMessage } from '@/utils/errors';
import { formatDateTime, relativeTime } from '@/utils/format';
import { tintOf } from '@/utils/tint';

const eventTone: Record<CertEvent['tone'], string> = {
  ok: 'bg-teal',
  warn: 'bg-amber',
  error: 'bg-rose',
  info: 'bg-fg-4',
};

/** 有效期：剩余天数 + 生命周期进度条，标出自动续期时间点。 */
function Validity({ cert }: { cert: Cert }) {
  const left = daysLeft(cert);
  const ratio = lifetimeRatio(cert);
  const total = lifetimeDays(cert);
  const renew = renewAt(cert);
  const tint = leftTint(left);
  const renewRatio =
    renew && cert.issued_at && cert.expires_at
      ? (Date.parse(renew) - Date.parse(cert.issued_at)) / (Date.parse(cert.expires_at) - Date.parse(cert.issued_at))
      : null;
  if (left === null)
    return (
      <EmptyState
        size="sm"
        icon={ShieldCheck}
        className="mx-6 mb-5 py-5 max-sm:mx-4"
        description={cert.operation ? '正在签发证书…' : '尚未签发，签发成功后显示有效期。'}
      />
    );
  return (
    <div className="mx-6 mb-5 flex flex-col gap-3 rounded-card bg-inset/50 p-4 shadow-[inset_0_0_0_1px_var(--line-subtle)] max-sm:mx-4">
      <div className="flex items-end justify-between gap-3">
        <div className="flex flex-col gap-0.5">
          <span className="text-12 text-fg-3">有效期</span>
          <span className={cn('text-20 leading-7 font-medium tracking-tight tnum', left < 0 && 'text-rose')}>
            {leftLabel(left)}
          </span>
        </div>
        <span className="text-right text-12 text-fg-3 tnum">
          {total !== null && `共 ${total} 天`}
          <br />
          {cert.issuer}
        </span>
      </div>
      <div
        className="relative h-1.5 rounded-full bg-track"
        role="img"
        aria-label={`已使用 ${Math.round((ratio ?? 0) * 100)}% 有效期`}
      >
        <span
          className={cn('absolute inset-y-0 left-0 rounded-full', tint ? tintClasses[tint].fill : 'bg-fg-3')}
          style={{ width: `${(ratio ?? 0) * 100}%` }}
        />
        {renewRatio !== null && renewRatio > 0 && renewRatio < 1 && (
          <span
            aria-hidden
            className="absolute -top-1 h-3.5 w-0.5 rounded-full bg-fg/60"
            style={{ left: `${renewRatio * 100}%` }}
            title="自动续期"
          />
        )}
      </div>
      <div className="flex items-center justify-between gap-3 text-12 text-fg-3 tnum">
        <span>签发 {formatDate(cert.issued_at)}</span>
        {renew && (
          <span className="text-fg-2">
            {Date.parse(renew) > Date.now() ? `${formatDate(renew)} 自动续期` : '已进入续期窗口'}
          </span>
        )}
        <span>到期 {formatDate(cert.expires_at)}</span>
      </div>
    </div>
  );
}

function DeploymentRow({
  cert,
  deployment,
  onDeploy,
}: {
  cert: Cert;
  deployment: CertDeployment;
  onDeploy: () => void;
}) {
  const clients = useLiveClients(false);
  const server = deployment.type === 'agent' ? clients.find((item) => item.id === deployment.client_id) : undefined;
  const { mutate: runExecution, isPending: pending } = useMutation({
    mutationFn: async ({ executionId, retry }: { executionId: string; retry: boolean }) => {
      if (retry) await retryCertificateCommandApi(cert.id, executionId);
      else await reconcileCertificateApi(cert.id, executionId);
      await queryClient.invalidateQueries({ queryKey: queryKeys.certificates.all });
    },
    onSuccess: (_, { retry }) => toast.success(retry ? '命令重试已受理' : '回执已核对'),
  });
  async function executionAction(retry = false) {
    const execution = deployment.execution;
    if (!execution || pending) return;
    if (
      retry &&
      !(await confirmDialog({
        title: '重试部署后命令？',
        description: '将再次执行当前证书版本和目标配置的命令，文件不重新部署。',
        confirmText: '执行命令',
        variant: 'warning',
      }))
    )
      return;
    runExecution({ executionId: execution.id, retry });
  }
  const offline = deployment.type === 'agent' && (!server?.enabled || !isReporting(server));
  const status =
    deployment.last_status === 'pending'
      ? { tint: 'sky' as const, label: '部署中', pulse: true }
      : deployment.last_status === 'success'
        ? { tint: 'teal' as const, label: '已部署' }
        : deployment.last_status === 'error'
          ? { tint: 'rose' as const, label: '失败' }
          : { tint: null, label: '未部署', hollow: true };
  const label = deploymentLabel(deployment, server?.name);
  const execution = deployment.execution;
  return (
    <li className="grid grid-cols-[14px_minmax(0,1fr)] gap-x-2.5 gap-y-1 px-3.5 py-3">
      <span className="flex h-5 items-center">
        <HugeiconsIcon
          icon={deployment.type === 'agent' ? Server : Terminal}
          className={cn('size-3.5', deployment.type === 'agent' ? 'text-sky' : 'text-violet')}
          aria-hidden
        />
      </span>
      <div className="flex min-w-0 items-center gap-2.5">
        <span className="min-w-0 flex-1 truncate text-13 leading-5 font-medium">{label}</span>
        <StatusDot tint={status.tint} label={status.label} pulse={status.pulse} hollow={status.hollow} />
        <Button
          variant="outline"
          size="xs"
          disabled={cert.operation !== null || !cert.expires_at}
          aria-label={`部署到 ${label}`}
          onClick={onDeploy}
        >
          <HugeiconsIcon aria-hidden="true" icon={Rocket} />
          部署
        </Button>
      </div>

      <p
        className="col-start-2 truncate font-mono text-11 leading-4 text-fg-3"
        title={`${deployment.cert_path} · ${deployment.private_key_path}`}
      >
        {deployment.cert_path}
      </p>

      {execution && (
        <div className="col-start-2 flex min-w-0 flex-wrap items-center gap-1">
          <StageChip label="文件" status={execution.file_status} />
          <StageChip label="重载" status={execution.reload_status} />
          <StageChip label="命令" status={execution.command_status} />
          {execution.exit_code != null && (
            <span className="text-11 text-fg-3 tnum">
              退出码 {execution.exit_code} · {execution.duration_ms ?? 0} ms
            </span>
          )}
          <span className="ml-auto flex items-center gap-1">
            {execution.file_status === 'success' && ['failed', 'timeout'].includes(execution.command_status) && (
              <Button
                size="xs"
                variant="ghost"
                disabled={pending || cert.operation !== null}
                onClick={() => void executionAction(true)}
              >
                重试命令
              </Button>
            )}
            {execution.status === 'unknown' && (
              <Button size="xs" variant="ghost" disabled={pending} onClick={() => void executionAction()}>
                核对回执
              </Button>
            )}
          </span>
        </div>
      )}

      <p className="col-start-2 text-12 leading-4 text-fg-3">
        {deployment.last_error ? (
          <span className="text-rose">{deployment.last_error}</span>
        ) : deployment.last_deployed_at ? (
          `${relativeTime(deployment.last_deployed_at)}部署`
        ) : (
          '从未部署'
        )}
        {deployment.type === 'agent' && (deployment.reload === 'xray' ? ' · 部署后重载 Xray' : ' · 不重载服务')}
        {deployment.next_retry_at && <span> · 下次重试 {formatDateTime(deployment.next_retry_at)}</span>}
        {offline && !deployment.last_error && <span className="text-amber"> · 探针当前离线</span>}
      </p>
    </li>
  );
}

const stageTone: Record<string, string> = {
  success: 'bg-teal/12 text-teal',
  failed: 'bg-rose/12 text-rose',
  timeout: 'bg-rose/12 text-rose',
  rolled_back: 'bg-amber/12 text-amber',
  partial: 'bg-amber/12 text-amber',
  unknown: 'bg-amber/12 text-amber',
  running: 'bg-sky/12 text-sky',
};

/** One execution stage (file / reload / command) as a compact chip. */
function StageChip({ label, status }: { label: string; status: string }) {
  return (
    <span
      className={cn(
        'inline-flex h-5 items-center gap-1 rounded-xs px-1.5 text-11',
        stageTone[status] ?? 'bg-inset text-fg-3 shadow-[inset_0_0_0_1px_var(--line-subtle)]',
      )}
    >
      <span className="text-fg-3">{label}</span>
      {stageLabel(status)}
    </span>
  );
}

export function CertPanel({
  cert,
  index,
  total,
  actions,
  onPrev,
  onNext,
  onClose,
}: {
  cert: Cert;
  index: number;
  total: number;
  actions: CertActions;
  onPrev: () => void;
  onNext: () => void;
  onClose: () => void;
}) {
  const { providers, events: allEvents } = useCertificates().data;
  const provider = providers.find((item) => item.id === cert.dns_provider_id);
  const deploy = certActions.deploy;
  const requestDeploy = (targets?: string[]) =>
    void deploy(cert.id, targets)
      .then(() => toast.success('部署任务已受理'))
      .catch((error) => toast.error(errorMessage(error, '部署失败')));
  const events = allEvents.filter((event) => event.certId === cert.id).slice(0, 8);
  const health = healthOf(cert);
  const meta = healthMeta[health];
  const busy = cert.operation !== null;
  const issuing = cert.operation === 'issue' || cert.operation === 'renew';

  return (
    <DetailPanel
      label={`${cert.name} 证书详情`}
      index={index}
      total={total}
      onPrev={onPrev}
      onNext={onNext}
      onClose={onClose}
      footer={
        <>
          <Button
            variant="outline"
            size="sm"
            disabled={!cert.issued_at}
            onClick={() => void downloadCertificate(cert.id)}
          >
            <HugeiconsIcon aria-hidden="true" icon={Download} />
            下载
          </Button>
          {cert.source !== 'manual' && (
            <Button variant="outline" size="sm" onClick={() => actions.onEdit(cert)}>
              <HugeiconsIcon aria-hidden="true" icon={Pencil} />
              编辑
            </Button>
          )}
          {cert.source !== 'manual' ? (
            <Button variant="primary" size="sm" disabled={busy} onClick={() => actions.onIssue(cert)}>
              <HugeiconsIcon
                aria-hidden="true"
                icon={RefreshCw}
                className={cn(issuing && 'animate-spin motion-reduce:animate-none')}
              />
              {issuing ? '签发中' : cert.issued_at && !cert.needs_reissue ? '立即续期' : '立即签发'}
            </Button>
          ) : (
            <Button variant="primary" size="sm" disabled={busy} onClick={() => actions.onReplace(cert)}>
              <HugeiconsIcon aria-hidden="true" icon={Upload} />
              替换证书
            </Button>
          )}
        </>
      }
    >
      <DetailHeader
        mark={<DetailMark initials={initialsOf(cert.name)} tint={tintOf(cert.domains[0] ?? cert.name)} />}
        title={cert.name}
        subtitle={
          <>
            {cert.source !== 'manual' ? (
              <HugeiconsIcon icon={ShieldCheck} className="size-3.5 text-teal" aria-hidden />
            ) : (
              <HugeiconsIcon icon={KeyRound} className="size-3.5" aria-hidden />
            )}
            <span className="truncate">
              {cert.source === 'acme'
                ? "Let's Encrypt · DNS-01"
                : cert.source === 'self_signed'
                  ? '本地自签名'
                  : '手动上传'}
            </span>
          </>
        }
        badges={
          <>
            <Tag tint={meta.tint}>{meta.label}</Tag>
            {cert.version_staging && (
              <Tag tint="amber" icon={FlaskConical}>
                测试环境
              </Tag>
            )}
            {cert.needs_reissue && <Tag tint="amber">需重新签发</Tag>}
          </>
        }
      />

      <Validity cert={cert} />
      {cert.source === 'self_signed' && (
        <p className="mx-6 mb-5 flex gap-2.5 rounded-card bg-amber/10 px-3.5 py-3 text-12 text-pretty text-fg-2 max-sm:mx-4">
          <HugeiconsIcon icon={CircleAlert} className="mt-px size-3.5 shrink-0 text-amber" aria-hidden />
          <span>
            本地自签名，有效期 {cert.validity_days} 天。客户端需显式信任；重新签发会生成新私钥，可能需要更新信任。
          </span>
        </p>
      )}

      {cert.error && (
        <div
          role="alert"
          className="mx-6 mb-5 flex gap-2.5 rounded-card bg-rose/10 px-3.5 py-3 text-12 text-pretty text-rose ring-1 ring-inset ring-rose/20 max-sm:mx-4"
        >
          <HugeiconsIcon icon={CircleAlert} className="mt-px size-3.5 shrink-0" aria-hidden />
          <span>
            <span className="font-medium">最近一次{cert.issued_at ? '续期' : '签发'}失败 · </span>
            {cert.error}
          </span>
        </div>
      )}

      <DetailFields>
        <DetailField label="域名 / IP">
          <span className="flex min-w-0 flex-wrap gap-1 py-1.5">
            {[...cert.domains, ...(cert.ip_addresses ?? [])].map((domain) => (
              <Tag key={domain} mono title={domain}>
                {domain}
              </Tag>
            ))}
          </span>
        </DetailField>
        {cert.source !== 'manual' && (
          <>
            {cert.source === 'acme' && (
              <>
                <DetailField label="DNS 服务商">
                  {provider ? (
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="truncate">{provider.name}</span>
                      {!provider.token_configured && <Tag tint="rose">未配置 Token</Tag>}
                    </span>
                  ) : (
                    <span className="text-rose">未选择</span>
                  )}
                </DetailField>
                <DetailField label="联系邮箱">
                  {cert.email ? <span className="truncate">{cert.email}</span> : <Dash />}
                </DetailField>
                <DetailField label="传播等待">
                  <span className="tnum">{cert.propagation_seconds} 秒</span>
                </DetailField>
              </>
            )}
            <DetailField label="自动续期">
              <span className="flex items-center gap-2.5">
                <Switch
                  size="sm"
                  aria-label="自动续期"
                  checked={cert.auto_renew}
                  onChange={(value) => actions.onAutoRenew(cert, value)}
                />
                <span className="text-12 text-fg-3">
                  {cert.auto_renew ? `到期前 ${cert.renew_before_days} 天` : '已关闭'}
                </span>
              </span>
            </DetailField>
          </>
        )}
        <DetailField label="最近尝试">
          {cert.last_attempt_at ? <span>{relativeTime(cert.last_attempt_at)}</span> : <Dash />}
        </DetailField>
      </DetailFields>

      <DetailSection
        title="部署目标"
        count={cert.deployments.length}
        action={
          <span className="flex items-center gap-1">
            {cert.deployments.length > 0 && (
              <Button
                variant="ghost"
                size="xs"
                className="text-fg-3"
                disabled={busy || !cert.expires_at}
                onClick={() => requestDeploy()}
              >
                <HugeiconsIcon
                  aria-hidden="true"
                  icon={Rocket}
                  className={cn(cert.operation === 'deploy' && 'animate-pulse motion-reduce:animate-none')}
                />
                全部部署
              </Button>
            )}
            <Button variant="ghost" size="xs" className="text-fg-3" onClick={() => actions.onDeployments(cert)}>
              管理
            </Button>
          </span>
        }
      >
        {cert.deployments.length ? (
          <>
            <ul className="flex flex-col overflow-hidden rounded-card bg-raised shadow-[inset_0_0_0_1px_var(--line)] [&>li+li]:border-t [&>li+li]:border-line-subtle">
              {cert.deployments.map((deployment) => (
                <DeploymentRow
                  key={deployment.id}
                  cert={cert}
                  deployment={deployment}
                  onDeploy={() => requestDeploy([deployment.id])}
                />
              ))}
            </ul>
            <p className="text-12 text-fg-3">
              {cert.auto_deploy ? '续期成功后自动部署到全部目标。' : '自动部署已关闭，续期后需手动部署。'}
            </p>
          </>
        ) : (
          <p className="text-12 text-fg-3">未配置部署目标。添加探针服务器后，可一键写入证书并重载服务。</p>
        )}
      </DetailSection>

      <DeploymentHistory key={cert.id} certId={cert.id} />
      <DetailSection title="动态" count={events.length || undefined}>
        {events.length ? (
          <ol className="flex flex-col">
            {events.map((event, eventIndex) => (
              <li key={event.id} className="relative flex gap-3 pb-3 last:pb-0">
                {eventIndex < events.length - 1 && (
                  <span aria-hidden className="absolute top-3 bottom-0 left-[3px] w-px bg-line-subtle" />
                )}
                <span
                  aria-hidden
                  className={cn('relative mt-1.5 size-[7px] shrink-0 rounded-full', eventTone[event.tone])}
                />
                <div className="min-w-0 flex-1">
                  <p className="flex items-baseline justify-between gap-3 text-13">
                    <span className="truncate">{event.title}</span>
                    <time className="shrink-0 text-12 text-fg-3 tnum" dateTime={new Date(event.at).toISOString()}>
                      {relativeTime(new Date(event.at).toISOString())}
                    </time>
                  </p>
                  {event.detail && <p className="mt-0.5 text-12 text-pretty text-fg-3">{event.detail}</p>}
                </div>
              </li>
            ))}
          </ol>
        ) : (
          <EmptyState size="sm" icon={Clock} description="暂无动态。" />
        )}
      </DetailSection>
    </DetailPanel>
  );
}

function stageLabel(status: string) {
  return (
    (
      {
        pending: '等待',
        running: '执行中',
        success: '成功',
        failed: '失败',
        partial: '部分成功',
        unknown: '待确认',
        skipped: '跳过',
        rolled_back: '已回滚',
        timeout: '超时',
      } as Record<string, string>
    )[status] ?? status
  );
}

function DeploymentHistory({ certId }: { certId: string }) {
  const [offset, setOffset] = useState(0);
  const clients = useLiveClients(false);
  const query = useQuery({
    queryKey: queryKeys.certificates.executions(certId, offset),
    queryFn: ({ signal }) => getCertificateHistoryApi(certId, offset, signal),
    refetchInterval: 5000,
  });
  const page = Math.floor(offset / 20) + 1;
  return (
    <DetailSection
      title="部署执行记录"
      action={
        (offset > 0 || query.data?.has_more) && (
          <span className="flex items-center gap-1 text-12 text-fg-3">
            <IconButton
              size="xs"
              label="上一页"
              disabled={offset === 0}
              onClick={() => setOffset((v) => Math.max(0, v - 20))}
            >
              <HugeiconsIcon aria-hidden="true" icon={ChevronLeft} strokeWidth={1.75} />
            </IconButton>
            <span className="tnum">第 {page} 页</span>
            <IconButton
              size="xs"
              label="下一页"
              disabled={!query.data?.has_more}
              onClick={() => setOffset((v) => v + 20)}
            >
              <HugeiconsIcon aria-hidden="true" icon={ChevronRight} strokeWidth={1.75} />
            </IconButton>
          </span>
        )
      }
    >
      {query.isPending && <LoadingText>正在加载记录…</LoadingText>}
      {query.isError && (
        <p role="alert" className="flex items-center gap-2 text-12 text-rose">
          记录加载失败
          <Button size="xs" variant="outline" onClick={() => void query.refetch()}>
            重试
          </Button>
        </p>
      )}
      {query.data && !query.data.items.length && <EmptyState size="sm" icon={Terminal} description="暂无执行记录。" />}
      {query.data && query.data.items.length > 0 && (
        <ul className="flex flex-col overflow-hidden rounded-card bg-raised shadow-[inset_0_0_0_1px_var(--line)] [&>li+li]:border-t [&>li+li]:border-line-subtle">
          {query.data.items.map((row) => {
            const client = clients.find((item) => item.id === row.client_id);
            return (
              <li key={row.id} className="flex flex-col gap-1.5 px-3.5 py-2.5">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="min-w-0 flex-1 truncate text-13 font-medium" title={row.client_id}>
                    {client?.name ?? `客户端 ${row.client_id}`}
                  </span>
                  <StageChip label="结果" status={row.status} />
                  <time className="shrink-0 text-11 text-fg-3 tnum" title={formatDateTime(row.updated_at)}>
                    {relativeTime(row.updated_at)}
                  </time>
                </div>
                <div className="flex flex-wrap items-center gap-1">
                  <StageChip label="文件" status={row.file_status} />
                  <StageChip label="重载" status={row.reload_status} />
                  <StageChip label="命令" status={row.command_status} />
                  {row.error_code && <span className="text-11 text-amber">{row.error_code}</span>}
                </div>
                <p className="truncate font-mono text-11 text-fg-4" title={`证书版本 ${row.version_id}`}>
                  版本 {row.version_id}
                </p>
              </li>
            );
          })}
        </ul>
      )}
    </DetailSection>
  );
}
