import {
  Alert02Icon as Alert,
  LinkSquare02Icon as ExternalLink,
  GlobeIcon,
  Link01Icon as Link,
  LockIcon as Lock,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Fragment, type ReactNode, useId, useState } from 'react';
import { type AccessStatus, getAccessSettingsApi, saveAccessSettingsApi } from '@/apis/system-settings';
import { Pill } from '@/components/display/pill';
import { ConfirmPopover } from '@/components/feedback/confirm-popover';
import { IconInput } from '@/components/form/compose';
import { SelectMenu } from '@/components/form/controls';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';
import {
  SettingsGroup,
  SettingsQueryState,
  SettingsRow,
  SettingsSection,
  SettingsStatus,
  type SettingsTone,
} from '@/pages/settings/settings-section';
import type { Cert } from '@/services/certs/model';
import { certificatesQuery } from '@/services/certs/queries';
import { queryKeys } from '@/services/query-keys';
import { formatDate } from '@/utils/format';

const section = {
  id: 'access',
  icon: GlobeIcon,
  title: '公共地址与 HTTPS',
  description: '主控与订阅的对外访问地址、协议和证书；应用后会验证监听再切换。',
};
const statusView: Record<
  AccessStatus['status'],
  {
    tone: SettingsTone;
    label: string;
  }
> = {
  applied: {
    tone: 'ok',
    label: '已生效',
  },
  pending: {
    tone: 'busy',
    label: '切换中',
  },
  failed: {
    tone: 'error',
    label: '切换失败',
  },
  unknown: {
    tone: 'warn',
    label: '待核对',
  },
};
function changeScheme(value: string, enabled: boolean) {
  try {
    const url = new URL(value || window.location.origin);
    const protocol = enabled ? 'https:' : 'http:';
    if (url.protocol === protocol) return url.origin;
    const explicitPort = url.port;
    url.protocol = protocol;
    if (explicitPort) {
      url.port = explicitPort;
    }
    return url.origin;
  } catch {
    return value;
  }
}
function AccessStatusBadge({ value }: { value: AccessStatus }) {
  const view = statusView[value.status];
  return <SettingsStatus tone={view.tone}>{view.label}</SettingsStatus>;
}
function hostOf(value: string) {
  try {
    return new URL(value).hostname;
  } catch {
    return '';
  }
}

/** 证书域名（含通配符一级子域）或 IP 是否覆盖主机名；仅用于提示，最终以后端校验为准。 */
function certCovers(cert: Cert, host: string) {
  if (!host) return true;
  return [...cert.domains, ...(cert.ip_addresses ?? [])].some((name) => {
    if (name === host) return true;
    if (!name.startsWith('*.')) return false;
    const suffix = name.slice(1);
    return host.endsWith(suffix) && !host.slice(0, -suffix.length).includes('.');
  });
}

/** 证书选择下方的一行摘要：覆盖域名、到期时间与续签状态。 */
function CertMeta({ cert }: { cert: Cert | undefined }) {
  if (!cert) return null;
  const daysLeft = cert.expires_at ? Math.ceil((Date.parse(cert.expires_at) - Date.now()) / 86_400_000) : null;
  return (
    <p className="text-12 break-words text-fg-3">
      <span className="font-mono text-fg-2">{[...cert.domains, ...(cert.ip_addresses ?? [])].join(', ')}</span>
      {cert.expires_at && (
        <span className={cn('tnum', daysLeft !== null && daysLeft <= 14 && 'text-amber')}>
          {` · ${formatDate(cert.expires_at)} 到期`}
          {daysLeft !== null && `（剩 ${daysLeft} 天）`}
        </span>
      )}
      {cert.auto_renew && ' · 自动续签'}
    </p>
  );
}

function FieldCaption({ htmlFor, children }: { htmlFor?: string; children: string }) {
  return (
    <label htmlFor={htmlFor} className="mb-1 block text-12 text-fg-3">
      {children}
    </label>
  );
}

function Callout({ tone, children }: { tone: 'warn'; children: ReactNode }) {
  return (
    <div
      role="note"
      className={cn(
        'flex items-start gap-2 rounded-control px-3 py-2.5 text-12 text-pretty',
        tone === 'warn' && 'bg-amber/10 text-amber',
      )}
    >
      <HugeiconsIcon icon={Alert} className="mt-0.5 size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
      <div className="min-w-0">{children}</div>
    </div>
  );
}

function AccessForm({ value, certs }: { value: AccessStatus; certs: Cert[] }) {
  const id = useId();
  const client = useQueryClient();
  const [url, setUrl] = useState(value.public_url);
  const [subEnabled, setSubEnabled] = useState(value.subscription_enabled);
  const [subUrl, setSubUrl] = useState(value.subscription_url);
  const [subCert, setSubCert] = useState(value.subscription_certificate_id ?? '');
  const [https, setHttps] = useState(value.https_enabled);
  const [selected, setSelected] = useState(value.certificate_id ?? '');
  const mutation = useMutation({
    mutationFn: saveAccessSettingsApi,
    meta: {
      inlineError: true,
    },
    onSuccess: (data) => client.setQueryData(queryKeys.access, data),
  });
  const choices = certs.filter(
    (cert) => !cert.version_staging && cert.issued_at && cert.expires_at && Date.parse(cert.expires_at) > Date.now(),
  );
  const pending = value.status === 'pending' || mutation.isPending;
  const target = value.target_url || window.location.origin;
  const targetPage = `${target}${window.location.pathname}`;
  const dirty =
    subEnabled !== value.subscription_enabled ||
    subUrl !== value.subscription_url ||
    subCert !== (value.subscription_certificate_id ?? '') ||
    url !== value.public_url ||
    https !== value.https_enabled ||
    selected !== (value.certificate_id ?? '');
  const schemeChanged = https !== value.https_enabled;
  const missingSubUrl = subEnabled && !subUrl.trim();
  const missingCert = https && (!selected || (subEnabled && !subCert));
  const chosenSub = choices.find((cert) => cert.id === subCert);
  const certName = (certId: string | null) =>
    certId ? (certs.find((cert) => cert.id === certId)?.name ?? '证书已删除') : '未绑定证书';
  const chosen = choices.find((cert) => cert.id === selected);
  const host = hostOf(url);
  const covered = chosen ? certCovers(chosen, host) : true;
  // 两张证书互相覆盖（或同一张）时，可从订阅域名的证书读出主控域名；后端保存时同样会拒绝。
  const subHost = subEnabled ? hostOf(subUrl) : '';
  const certOverlap =
    https &&
    Boolean(host && subHost && host !== subHost) &&
    Boolean((chosenSub && certCovers(chosenSub, host)) || (chosen && certCovers(chosen, subHost)));
  const certOptions = [
    { value: '', label: '不绑定证书' },
    ...choices.map((cert) => ({ value: cert.id, label: `${cert.name} · ${cert.domains.join(', ')}` })),
  ];
  const consoleUrl = url && value.route_prefix ? `${url.replace(/\/+$/, '')}/${value.route_prefix}/` : '';
  const risks = [
    ...(value.route_prefix && value.public_url && !value.https_enabled
      ? [
          '已启用路由后缀但未开启 HTTPS：后缀会以明文出现在请求路径中，伪装随之失效。若已由前置代理或 CDN 提供 HTTPS 可忽略。',
        ]
      : []),
    ...value.warnings,
  ];
  const protocol = (enabled: boolean) => (enabled ? 'HTTPS' : 'HTTP');
  const onOff = (enabled: boolean) => (enabled ? '开启' : '关闭');
  const changes = [
    { label: '协议', from: protocol(value.https_enabled), to: protocol(https) },
    { label: '主控地址', from: value.public_url || '未设置', to: url || '未设置' },
    { label: '主控证书', from: certName(value.certificate_id), to: certName(selected || null) },
    { label: '独立订阅域名', from: onOff(value.subscription_enabled), to: onOff(subEnabled) },
    { label: '订阅地址', from: value.subscription_url || '未设置', to: subUrl || '未设置' },
    {
      label: '订阅证书',
      from: certName(value.subscription_certificate_id),
      to: certName(subCert || null),
    },
  ].filter((change) => change.from !== change.to);
  async function apply() {
    try {
      await mutation.mutateAsync({
        public_url: url,
        subscription_enabled: subEnabled,
        subscription_url: subUrl,
        subscription_certificate_id: subCert || null,
        https_enabled: https,
        certificate_id: selected || null,
        revision: value.revision,
      });
    } catch {
      // Keep the draft and display the request error; never replay an uncertain request.
    }
  }
  function reset() {
    setUrl(value.public_url);
    setSubEnabled(value.subscription_enabled);
    setSubUrl(value.subscription_url);
    setSubCert(value.subscription_certificate_id ?? '');
    setHttps(value.https_enabled);
    setSelected(value.certificate_id ?? '');
  }
  const footerText = mutation.error ? (
    <span className="text-rose">{mutation.error.message}。若请求已发出，请先核对当前状态，不要重复应用。</span>
  ) : missingSubUrl ? (
    '开启独立订阅域名需要填写订阅地址。'
  ) : missingCert ? (
    '启用 HTTPS 需要为已启用的地址选择证书。'
  ) : certOverlap ? (
    '订阅域证书与主控证书互相覆盖，请为两个域名分别选择独立证书。'
  ) : dirty ? (
    '有未应用的修改，应用后才会切换监听。'
  ) : (
    '与最后确认的配置一致。'
  );
  return (
    <SettingsSection
      {...section}
      status={<AccessStatusBadge value={value} />}
      footer={
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 bg-inset/60 px-5 py-3 shadow-[inset_0_1px_0_var(--line-subtle)]">
          <p className="min-w-0 flex-1 text-12 break-words text-fg-3" aria-live="polite">
            {footerText}
          </p>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <Button
              variant="ghost"
              disabled={mutation.isPending}
              onClick={() =>
                void client.invalidateQueries({
                  queryKey: queryKeys.access,
                })
              }
            >
              核对状态
            </Button>
            <Button variant="ghost" disabled={!dirty || pending} onClick={reset}>
              还原
            </Button>
            <ConfirmPopover
              title="应用访问设置？"
              description="应用后将验证监听和证书。需要重建监听时连接会短暂中断，失败时尝试恢复原配置。"
              trigger={
                <Button
                  variant="primary"
                  disabled={pending || missingSubUrl || missingCert || certOverlap}
                  aria-busy={pending}
                >
                  {pending ? '切换中…' : '应用访问设置'}
                </Button>
              }
              onConfirm={apply}
            />
          </div>
        </div>
      }
    >
      <SettingsGroup>
        <SettingsRow
          icon={Lock}
          titleId={`${id}-https`}
          title={
            <>
              HTTPS
              {schemeChanged && <Pill tone="accent">应用后切换为 {https ? 'HTTPS' : 'HTTP'}</Pill>}
            </>
          }
          description={`端口 ${value.port} 同一时间只提供一种协议，主控与订阅域名同时切换；切换后原连接断开，需要重新登录。`}
          trailing={
            <Switch
              aria-labelledby={`${id}-https`}
              checked={https}
              disabled={pending}
              onChange={(enabled) => {
                setHttps(enabled);
                setUrl(changeScheme(url, enabled));
                if (subUrl) setSubUrl(changeScheme(subUrl, enabled));
              }}
            />
          }
        />
      </SettingsGroup>

      <SettingsGroup>
        <SettingsRow
          icon={GlobeIcon}
          title="主控域名"
          description={
            consoleUrl ? (
              <>
                控制台入口：<span className="font-mono break-all text-fg-2">{consoleUrl}</span>
              </>
            ) : (
              '管理后台与 Agent 使用的地址；填写实际公网协议、域名和映射端口。'
            )
          }
        >
          <div className={cn('grid gap-3 sm:pl-10', https && 'sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]')}>
            <div className="min-w-0">
              <FieldCaption htmlFor={`${id}-url`}>公共地址</FieldCaption>
              <IconInput
                id={`${id}-url`}
                icon={GlobeIcon}
                type="url"
                value={url}
                disabled={pending}
                placeholder={https ? 'https://panel.example.com' : 'http://panel.example.com'}
                spellCheck={false}
                onChange={(event) => setUrl(event.target.value)}
                inputClassName="font-mono text-12"
              />
            </div>
            {https && (
              <div className="flex min-w-0 flex-col gap-1.5">
                <div>
                  <FieldCaption htmlFor={`${id}-cert`}>证书</FieldCaption>
                  <SelectMenu
                    id={`${id}-cert`}
                    ariaLabel="主控证书"
                    value={selected}
                    onChange={setSelected}
                    disabled={pending}
                    options={certOptions}
                    placeholder="请选择证书"
                  />
                </div>
                <CertMeta cert={chosen} />
                {chosen && host && !covered && (
                  <p className="text-12 text-amber">证书未覆盖 {host}，应用时会校验失败。</p>
                )}
              </div>
            )}
          </div>
          {!subEnabled && (
            <p className="text-12 text-fg-3 sm:pl-10">未开启独立订阅域名，订阅短链与免密门户也使用此地址。</p>
          )}
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup>
        <SettingsRow
          icon={Link}
          titleId={`${id}-sub-enabled`}
          title="独立订阅域名"
          description={
            subEnabled
              ? '订阅短链与免密门户只在此域名提供，主控域名不再响应。建议使用不同主域并经 CDN 或反向代理接入，证书须单独签发。'
              : '开启后订阅短链与免密门户改由独立域名提供，避免向订阅用户暴露主控域名。'
          }
          trailing={
            <Switch
              aria-labelledby={`${id}-sub-enabled`}
              checked={subEnabled}
              disabled={pending}
              onChange={setSubEnabled}
            />
          }
        >
          {subEnabled && (
            <div className={cn('grid gap-3 sm:pl-10', https && 'sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]')}>
              <div className="min-w-0">
                <FieldCaption htmlFor={`${id}-sub-url`}>订阅地址</FieldCaption>
                <IconInput
                  id={`${id}-sub-url`}
                  icon={GlobeIcon}
                  type="url"
                  value={subUrl}
                  disabled={pending}
                  placeholder={https ? 'https://sub.example.net' : 'http://sub.example.net'}
                  spellCheck={false}
                  onChange={(event) => setSubUrl(event.target.value)}
                  inputClassName="font-mono text-12"
                />
              </div>
              {https && (
                <div className="flex min-w-0 flex-col gap-1.5">
                  <div>
                    <FieldCaption htmlFor={`${id}-sub-cert`}>证书</FieldCaption>
                    <SelectMenu
                      id={`${id}-sub-cert`}
                      ariaLabel="订阅域证书"
                      value={subCert}
                      onChange={setSubCert}
                      disabled={pending}
                      options={certOptions}
                      placeholder="请选择证书"
                    />
                  </div>
                  <CertMeta cert={chosenSub} />
                  {subHost && chosenSub && !certCovers(chosenSub, subHost) && (
                    <p className="text-12 text-amber">证书未覆盖 {subHost}，应用时会校验失败。</p>
                  )}
                  {certOverlap && (
                    <p className="text-12 text-rose">
                      与主控证书互相覆盖（或为同一张），会从证书暴露主控域名，无法保存。
                    </p>
                  )}
                </div>
              )}
            </div>
          )}
        </SettingsRow>
      </SettingsGroup>

      {https && choices.length === 0 && <Callout tone="warn">暂无可用证书，请先在证书管理中申请或导入。</Callout>}

      {risks.length > 0 && (
        <Callout tone="warn">
          <ul className="flex flex-col gap-0.5">
            {risks.map((risk) => (
              <li key={risk}>{risk}</li>
            ))}
          </ul>
        </Callout>
      )}

      {dirty && (
        <div className="overflow-hidden rounded-control shadow-[inset_0_0_0_1px_var(--line-subtle)]">
          <p className="bg-accent-soft/40 px-3.5 py-2 text-12 font-medium text-accent-text">待应用的变更</p>
          {changes.length > 0 && (
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 px-3.5 py-2.5 text-12">
              {changes.map((change) => (
                <Fragment key={change.label}>
                  <dt className="text-fg-3">{change.label}</dt>
                  <dd className="min-w-0 break-all text-fg-2">
                    <span className="text-fg-3 line-through decoration-fg-4">{change.from}</span>
                    <span className="mx-1.5 text-fg-4">→</span>
                    <span className="text-fg">{change.to}</span>
                  </dd>
                </Fragment>
              ))}
            </dl>
          )}
          <ul className="flex list-disc flex-col gap-0.5 px-3.5 pt-0.5 pb-3 pl-7 text-12 text-fg-3 marker:text-fg-4">
            <li>应用时会验证监听与证书；需要重建监听时，页面和 Agent 连接会短暂断开。</li>
            {schemeChanged && <li>切换协议后需要重新登录。</li>}
            {url !== value.public_url && <li>已有 Agent 的主控地址不会自动迁移，请单独更新。</li>}
          </ul>
        </div>
      )}

      {(value.status !== 'applied' || value.operation_id || value.error) && (
        <div
          role="status"
          className="flex flex-col gap-2 rounded-control bg-inset/60 px-3.5 py-3 text-12 text-fg-3 shadow-[inset_0_0_0_1px_var(--line-subtle)]"
        >
          {value.status === 'pending' && (
            <p>请求已受理，正在切换监听。若当前连接断开，请到新地址登录并核对应用状态。</p>
          )}
          {value.status === 'applied' && value.operation_id && <p>已通过本机监听验证；公网访问请使用实际地址核对。</p>}
          {value.error && <p className="text-rose">{value.error}</p>}
          {value.operation_id && (
            <p>
              操作编号：<span className="font-mono">{value.operation_id}</span>
            </p>
          )}
          {value.status !== 'applied' && (
            <div className="flex flex-wrap gap-x-4 gap-y-1.5">
              <a
                className="inline-flex items-center gap-1 text-accent-text underline-offset-2 hover:underline"
                href={targetPage}
                target="_blank"
                rel="noreferrer"
              >
                前往新地址：{target}
                <HugeiconsIcon icon={ExternalLink} className="size-3" strokeWidth={1.75} aria-hidden="true" />
              </a>
              <a
                className="inline-flex items-center gap-1 text-accent-text underline-offset-2 hover:underline"
                href={window.location.href}
                target="_blank"
                rel="noreferrer"
              >
                在原地址核对恢复状态
                <HugeiconsIcon icon={ExternalLink} className="size-3" strokeWidth={1.75} aria-hidden="true" />
              </a>
            </div>
          )}
        </div>
      )}
    </SettingsSection>
  );
}
export function AccessSection() {
  const query = useQuery({
    queryKey: queryKeys.access,
    queryFn: ({ signal }) => getAccessSettingsApi(signal),
    refetchInterval: (query) => {
      const value = query.state.data;
      return value?.status === 'pending' && (!value.target_url || value.target_url === window.location.origin)
        ? 3000
        : false;
    },
    refetchOnWindowFocus: false,
  });
  const certificates = useQuery(certificatesQuery);
  if (!query.data || !certificates.data)
    return (
      <SettingsSection {...section}>
        <SettingsQueryState
          pending={query.isPending || certificates.isPending}
          error={query.error ?? certificates.error}
          retrying={query.isFetching || certificates.isFetching}
          onRetry={() => {
            void query.refetch();
            void certificates.refetch();
          }}
        />
      </SettingsSection>
    );
  return (
    <>
      {query.error && (
        <p role="alert" className="text-12 text-amber">
          当前地址暂时无法核对状态，请使用下方地址入口重新登录核对。
        </p>
      )}
      <AccessForm
        key={`${query.data.revision}:${query.data.status}`}
        value={query.data}
        certs={certificates.data.certs}
      />
    </>
  );
}
