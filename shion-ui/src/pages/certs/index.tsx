import {
  ChevronDownIcon as ChevronDown,
  CloudIcon as Cloud,
  KeyRoundIcon as KeyRound,
  PlusIcon as Plus,
  Search01Icon as Search,
  ShieldCheckIcon as ShieldCheck,
  Upload01Icon as Upload,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useEffect, useRef, useState } from 'react';
import { StatusDot } from '@/components/display/cells';
import { LoadingBlock } from '@/components/feedback/loading';
import { EmptyState, Notice } from '@/components/feedback/notice';
import { type DataColumn, useDataView } from '@/components/table/hooks/use-data-view';
import { useDetailPanel } from '@/components/table/hooks/use-detail-panel';
import { DataViewToolbar } from '@/components/table/management-table';
import { Button } from '@/components/ui/button';
import { MenuContent, MenuGroup, MenuOptionItem, MenuRoot, MenuSeparator, MenuTrigger } from '@/components/ui/menu';
import { toast } from '@/components/ui/toast';
import { useDocumentTitle } from '@/hooks/use-document-title';
import { PageContainer } from '@/layout/components/page-container';
import { AcmeSheet } from '@/pages/certs/acme-sheet';
import type { CertActions } from '@/pages/certs/cert-actions';
import { CertCard, sourceMeta } from '@/pages/certs/cert-card';
import { CertPanel } from '@/pages/certs/cert-panel';
import { DeploymentsSheet } from '@/pages/certs/deployments-sheet';
import { DnsCredentialsDialog } from '@/pages/certs/dns-credentials-dialog';
import { DnsDialog } from '@/pages/certs/dns-dialog';
import { SelfSignedSheet } from '@/pages/certs/self-signed-sheet';
import { UploadSheet } from '@/pages/certs/upload-sheet';
import { type Cert, type CertHealth, type DnsProvider, healthMeta, healthOf } from '@/services/certs/model';
import { certActions, useCertificates } from '@/services/certs/queries';
import { useLiveClients } from '@/services/clients/queries';
import { confirmDialog } from '@/stores/confirmation';
import { isEditableTarget } from '@/utils/dom';
import { errorMessage } from '@/utils/errors';

type CertColumn = 'name' | 'health' | 'source' | 'expires_at' | 'updated_at';
type Sheet =
  | { type: 'local'; cert?: Cert }
  | { type: 'acme'; cert?: Cert }
  | { type: 'upload'; cert?: Cert }
  | { type: 'deployments'; cert: Cert }
  | { type: 'dns'; provider?: DnsProvider; back?: boolean };

const healthEntries = Object.entries(healthMeta) as [CertHealth, (typeof healthMeta)[CertHealth]][];
const healthOrder: CertHealth[] = ['error', 'expired', 'expiring', 'issuing', 'pending', 'valid'];
const sourceEntries = Object.entries(sourceMeta) as [Cert['source'], (typeof sourceMeta)[Cert['source']]][];

/** Filters and sort keys for the card wall; cards render themselves, so cells stay empty. */
const certColumns: DataColumn<Cert, CertColumn>[] = [
  { id: 'name', label: '名称', sortValue: (cert) => cert.name, cell: () => null },
  {
    id: 'health',
    label: '状态',
    sortValue: (cert) => healthOrder.indexOf(healthOf(cert)),
    facet: {
      value: (cert) => healthOf(cert),
      options: healthEntries.map(([value, meta]) => ({
        value,
        label: meta.label,
        render: <StatusDot tint={meta.tint} label={meta.label} hollow={meta.hollow} />,
      })),
    },
    cell: () => null,
  },
  {
    id: 'source',
    label: '来源',
    facet: {
      value: (cert) => cert.source,
      options: sourceEntries.map(([value, meta]) => ({ value, label: meta.label })),
    },
    cell: () => null,
  },
  {
    id: 'expires_at',
    label: '到期时间',
    sortValue: (cert) => (cert.expires_at ? Date.parse(cert.expires_at) : null),
    cell: () => null,
  },
  {
    id: 'updated_at',
    label: '最近更新',
    sortValue: (cert) => Date.parse(cert.updated_at),
    defaultDir: 'desc',
    cell: () => null,
  },
];

/**
 * 证书管理：页头 → 通用筛选工具栏（搜索 / 筛选 / 排序）→ 证书样式卡片墙。
 * Cloudflare 凭据在页头「Cloudflare 凭据」弹窗中管理；点击卡片打开右侧详情。
 */
export default function CertsPage() {
  useDocumentTitle('证书管理');
  const {
    query,
    data: { certs, providers },
  } = useCertificates(3000);
  useLiveClients();
  const failed = (error: unknown) => toast.error(errorMessage(error, '操作失败'));
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [credentialsOpen, setCredentialsOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  const onAutoRenew: CertActions['onAutoRenew'] = (cert, value) =>
    void certActions.update(cert.id, { auto_renew: value }, value ? '已开启自动续期' : '已关闭自动续期').catch(failed);

  const view = useDataView({
    rows: certs,
    columns: certColumns,
    storageKey: 'shion.certs.columns',
    searchText: (cert) =>
      `${cert.name} ${cert.domains.join(' ')} ${(cert.ip_addresses ?? []).join(' ')} ${sourceMeta[cert.source].label} ${cert.issuer ?? ''}`,
    defaultSort: { key: 'expires_at', dir: 'asc' },
  });
  const visible = view.rows;
  const panel = useDetailPanel(visible, (cert) => cert.id);

  // 「/」聚焦搜索
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key !== '/' || event.metaKey || event.ctrlKey || isEditableTarget(event.target)) return;
      if (document.querySelector('[role="dialog"][data-open], [role="menu"]')) return;
      event.preventDefault();
      searchRef.current?.focus();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const issue = async (cert: Cert) => {
    try {
      await certActions.issue(cert.id);
      toast.success('签发/续期任务已受理', {
        description:
          cert.source === 'self_signed'
            ? '后台将离线生成证书，结果请查看证书状态与动态。'
            : '后台将执行 DNS 校验，结果请查看证书状态与动态。',
      });
    } catch (error) {
      failed(error);
    }
  };
  const deploy = (cert: Cert) =>
    void certActions
      .deploy(cert.id)
      .then(() => toast.success('部署任务已受理', { description: '请查看各目标的执行结果。' }))
      .catch(failed);

  const removeMany = async (targets: Cert[]) => {
    const list = targets.filter((cert) => cert.operation === null);
    if (!list.length) return;
    const single = list.length === 1;
    const deployed = list.reduce((sum, cert) => sum + cert.deployments.length, 0);
    const ok = await confirmDialog({
      title: single ? `删除证书「${list[0].name}」？` : `删除 ${list.length} 张证书？`,
      description: deployed
        ? `已部署到目标上的证书文件不会被删除，但之后不会再续期或更新（${deployed} 个目标）。`
        : '删除后无法恢复。',
      confirmText: '删除',
      variant: 'destructive',
    });
    if (!ok) return;
    if (panel.selectedId && list.some((cert) => cert.id === panel.selectedId)) panel.close();
    for (const cert of list) await certActions.remove(cert.id);
    toast.success(single ? `已删除 ${list[0].name}` : `已删除 ${list.length} 张证书`);
  };

  const actions: CertActions = {
    onIssue: (cert) => void issue(cert),
    onEdit: (cert) => setSheet({ type: cert.source === 'self_signed' ? 'local' : 'acme', cert }),
    onReplace: (cert) => setSheet({ type: 'upload', cert }),
    onDeployments: (cert) => setSheet({ type: 'deployments', cert }),
    onDeploy: deploy,
    onDelete: (cert) => void removeMany([cert]).catch(failed),
    onAutoRenew,
  };

  const removeProvider = async (provider: DnsProvider) => {
    const used = certs.filter((cert) => cert.dns_provider_id === provider.id);
    if (used.length) {
      toast.error('无法删除', {
        description: `仍有 ${used.length} 张证书使用「${provider.name}」，请先修改这些证书的 DNS 服务商。`,
      });
      return;
    }
    const ok = await confirmDialog({
      title: `删除「${provider.name}」？`,
      description: '保存的 API Token 会一并删除。',
      confirmText: '删除',
      variant: 'destructive',
    });
    if (ok) await certActions.removeProvider(provider.id);
  };

  const running = certs.filter((cert) => cert.operation !== null).length;
  const failedTargets = certs.reduce(
    (sum, cert) => sum + cert.deployments.filter((item) => item.last_status === 'error').length,
    0,
  );
  const domainCount = visible.reduce((sum, cert) => sum + cert.domains.length + (cert.ip_addresses?.length ?? 0), 0);

  const showAll = () => {
    view.clearNarrowing();
    panel.close();
  };

  return (
    <>
      <PageContainer
        crumbs={[{ label: '代理管理' }, { label: '证书管理' }]}
        actions={() => (
          <>
            <Button onClick={() => setCredentialsOpen(true)}>
              <HugeiconsIcon aria-hidden="true" icon={Cloud} strokeWidth={1.75} />
              <span className="max-sm:sr-only">Cloudflare 凭据</span>
              {providers.length > 0 && <span className="text-fg-3 tnum">{providers.length}</span>}
            </Button>
            <MenuRoot>
              <MenuTrigger render={<Button variant="primary" />}>
                <HugeiconsIcon aria-hidden="true" icon={Plus} strokeWidth={1.75} />
                <span className="max-sm:sr-only">新建证书</span>
                <HugeiconsIcon aria-hidden="true" icon={ChevronDown} strokeWidth={1.75} />
              </MenuTrigger>
              <MenuContent align="end" className="w-72 p-1.5">
                <MenuGroup>
                  <MenuOptionItem
                    onClick={() => setSheet({ type: 'acme' })}
                    icon={<HugeiconsIcon aria-hidden="true" icon={ShieldCheck} strokeWidth={1.5} />}
                    title="Let's Encrypt 证书"
                    description="DNS-01 自动签发与续期"
                  />
                  <MenuOptionItem
                    onClick={() => setSheet({ type: 'local' })}
                    icon={<HugeiconsIcon aria-hidden="true" icon={KeyRound} strokeWidth={1.5} />}
                    title="本地自签名证书"
                    description="主控离线生成，内网与 IP 可用"
                  />
                  <MenuOptionItem
                    onClick={() => setSheet({ type: 'upload' })}
                    icon={<HugeiconsIcon aria-hidden="true" icon={Upload} strokeWidth={1.5} />}
                    title="上传已有证书"
                    description="PEM 证书链与私钥"
                  />
                </MenuGroup>
                <MenuSeparator className="my-1.5" />
                <MenuOptionItem
                  onClick={() => setSheet({ type: 'dns' })}
                  icon={<HugeiconsIcon aria-hidden="true" icon={Cloud} strokeWidth={1.5} />}
                  title="添加 Cloudflare 凭据"
                  description="用于 DNS-01 校验的 API Token"
                />
              </MenuContent>
            </MenuRoot>
          </>
        )}
        title="证书管理"
        description="签发、上传与续期 TLS 证书，并部署到客户端 Agent。Let's Encrypt 使用 Cloudflare DNS-01 校验。"
        extra={
          running > 0 ? (
            <span className="inline-flex shrink-0 items-center gap-1.5 text-12 text-fg-2">
              <span aria-hidden="true" className="size-1.5 live-dot rounded-full" />
              {running} 个任务进行中
            </span>
          ) : (
            <span className="text-12 text-fg-3">续期与部署结果实时刷新</span>
          )
        }
        bodyClassName="pb-8"
        scrollRef={scrollRef}
      >
        <DataViewToolbar
          view={view}
          searchRef={searchRef}
          searchLabel="搜索证书"
          searchPlaceholder="搜索名称、域名或颁发者…"
          grouping={false}
          fields={false}
        />
        <div className="flex flex-col gap-4 px-6 max-md:px-3">
          {query.error && (
            <Notice
              tone="error"
              action={
                <Button size="xs" variant="outline" onClick={() => void query.refetch()}>
                  重试
                </Button>
              }
            >
              证书加载失败：{query.error.message}
            </Notice>
          )}
          {failedTargets > 0 && (
            <Notice tone="error">{failedTargets} 个部署目标执行失败，打开对应证书查看原因并重试。</Notice>
          )}

          {query.isPending && !certs.length ? (
            <LoadingBlock label="正在加载证书…" className="min-h-64" />
          ) : certs.length === 0 ? (
            <EmptyState
              icon={ShieldCheck}
              title="还没有证书"
              description="申请 Let's Encrypt 证书、生成本地自签名证书或上传已有证书，再部署到客户端 Agent。"
              action={
                <Button variant="primary" onClick={() => setSheet({ type: 'acme' })}>
                  <HugeiconsIcon aria-hidden="true" icon={ShieldCheck} strokeWidth={1.5} />
                  申请证书
                </Button>
              }
            />
          ) : visible.length === 0 ? (
            <EmptyState
              icon={Search}
              title="没有匹配的证书"
              description={
                view.query.trim()
                  ? `没有名称、域名或颁发者包含「${view.query.trim()}」的证书。`
                  : '当前筛选条件下没有证书。'
              }
              action={<Button onClick={showAll}>清除筛选</Button>}
            />
          ) : (
            <>
              <div
                key={`${JSON.stringify(view.filters)}-${view.sort.key}-${view.sort.dir}`}
                className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4"
              >
                {visible.map((cert, index) => (
                  <CertCard
                    key={cert.id}
                    cert={cert}
                    index={index}
                    selected={panel.selectedId === cert.id}
                    actions={actions}
                    onOpen={() => panel.open(cert.id)}
                  />
                ))}
              </div>
              <p className="text-12 text-fg-3 tnum">
                <span className="text-fg">{visible.length}</span> 张证书 · {domainCount} 个域名 / IP
                {view.narrowed && <> · 共 {certs.length} 张</>}
              </p>
            </>
          )}
        </div>
      </PageContainer>

      {panel.selected && (
        <CertPanel
          key={panel.selected.id}
          cert={panel.selected}
          index={panel.index}
          total={panel.total}
          actions={actions}
          onPrev={() => panel.move(-1)}
          onNext={() => panel.move(1)}
          onClose={panel.close}
        />
      )}
      {sheet?.type === 'local' && <SelfSignedSheet cert={sheet.cert} onClose={() => setSheet(null)} />}
      {sheet?.type === 'acme' && (
        <AcmeSheet
          cert={sheet.cert}
          onClose={() => setSheet(null)}
          onSaved={(id) => {
            if (!sheet.cert) {
              view.clearNarrowing();
              panel.open(id);
            }
          }}
        />
      )}
      {sheet?.type === 'upload' && (
        <UploadSheet
          cert={sheet.cert}
          onClose={() => setSheet(null)}
          onSaved={(id) => {
            toast.success(sheet.cert ? '证书已替换' : '证书已上传', {
              description: sheet.cert ? '请重新部署到目标。' : undefined,
            });
            if (!sheet.cert) {
              view.clearNarrowing();
              panel.open(id);
            }
          }}
        />
      )}
      {sheet?.type === 'deployments' && <DeploymentsSheet cert={sheet.cert} onClose={() => setSheet(null)} />}
      {sheet?.type === 'dns' && (
        <DnsDialog
          provider={sheet.provider}
          onClose={() => {
            if (sheet.back) setCredentialsOpen(true);
            setSheet(null);
          }}
        />
      )}
      <DnsCredentialsDialog
        open={credentialsOpen}
        providers={providers}
        certs={certs}
        onClose={() => setCredentialsOpen(false)}
        onAdd={() => {
          setCredentialsOpen(false);
          setSheet({ type: 'dns', back: true });
        }}
        onEdit={(provider) => {
          setCredentialsOpen(false);
          setSheet({ type: 'dns', provider, back: true });
        }}
        onDelete={(provider) => void removeProvider(provider).catch(failed)}
      />
    </>
  );
}
