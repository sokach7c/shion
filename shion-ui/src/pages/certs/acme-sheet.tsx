import { ShieldCheckIcon as ShieldCheck } from '@hugeicons/core-free-icons';
import { useId, useState } from 'react';
import { SelectMenu } from '@/components/form/controls';
import { NumberInput, TextInput, TokenInput } from '@/components/form/fields';
import { EditorSheet, Row, SettingsCard, SwitchRow } from '@/components/panels/settings';
import { type AcmePayload, type Cert, domainsError, emailPattern } from '@/services/certs/model';
import { certActions, useCertificates } from '@/services/certs/queries';
import { errorMessage } from '@/utils/errors';

/** ACME 证书：新建或编辑。编辑域名 / 环境后需重新签发。 */
type AcmeDraft = Omit<AcmePayload, 'propagation_seconds' | 'renew_before_days'> & {
  propagation_seconds: number | null;
  renew_before_days: number | null;
};

export function AcmeSheet({
  cert,
  onClose,
  onSaved,
}: {
  cert?: Cert;
  onClose: () => void;
  onSaved?: (id: string) => void;
}) {
  const { providers } = useCertificates().data;
  const { createAcme, update } = certActions;
  const id = useId();
  const [draft, setDraft] = useState<AcmeDraft>(() => ({
    name: cert?.name ?? '',
    domains: cert?.domains ?? [],
    email: cert?.email ?? '',
    dns_provider_id: cert?.dns_provider_id ?? providers[0]?.id ?? null,
    staging: cert?.staging ?? false,
    auto_renew: cert?.auto_renew ?? true,
    propagation_seconds: cert?.propagation_seconds ?? 60,
    renew_before_days: cert?.renew_before_days ?? 30,
  }));
  const [agreed, setAgreed] = useState(Boolean(cert));
  const [issueNow, setIssueNow] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const set = <K extends keyof AcmeDraft>(key: K, value: AcmeDraft[K]) => {
    setDraft((current) => ({ ...current, [key]: value }));
    setError(null);
  };
  const domainsChanged = cert && (draft.domains.join() !== cert.domains.join() || draft.staging !== cert.staging);

  async function submit() {
    try {
      if (draft.propagation_seconds === null || draft.renew_before_days === null) {
        setError('请填写传播等待与续期阈值');
        return;
      }
      const name = draft.name.trim();
      const issue =
        (!name || name.length > 120 ? '请填写证书名称（1–120 字）。' : null) ??
        domainsError(draft.domains) ??
        (!emailPattern.test(draft.email.trim()) ? '请填写有效的联系邮箱，用于接收到期提醒。' : null) ??
        (!draft.dns_provider_id ? '请选择 DNS 服务商，用于 DNS-01 校验。' : null) ??
        (!Number.isInteger(draft.propagation_seconds) ||
        draft.propagation_seconds < 30 ||
        draft.propagation_seconds > 600
          ? 'DNS 传播等待需为 30–600 秒的整数。'
          : null) ??
        (!Number.isInteger(draft.renew_before_days) || draft.renew_before_days < 1 || draft.renew_before_days > 60
          ? '提前续期天数需为 1–60 的整数。'
          : null) ??
        (!agreed ? "请先同意 Let's Encrypt 订阅协议。" : null);
      if (issue) return setError(issue);
      const payload = {
        ...draft,
        propagation_seconds: draft.propagation_seconds,
        renew_before_days: draft.renew_before_days,
        name,
        email: draft.email.trim(),
      };
      if (cert) {
        await update(cert.id, payload, '已更新证书配置');
        onSaved?.(cert.id);
      } else onSaved?.(await createAcme(payload, issueNow));
      onClose();
    } catch (error) {
      setError(errorMessage(error, '保存失败'));
    }
  }

  return (
    <EditorSheet
      open
      onOpenChange={(open) => !open && onClose()}
      title={cert ? `编辑 · ${cert.name}` : "申请 Let's Encrypt 证书"}
      description="通过 DNS-01 校验签发，支持通配符域名；签发与续期由主控执行。"
      icon={ShieldCheck}
      error={error}
      submitLabel={cert ? '保存' : issueNow ? '创建并签发' : '创建证书'}
      onSubmit={submit}
    >
      <SettingsCard title="证书信息" description="域名写在同一张证书中，最多 100 个。">
        <Row label="名称" htmlFor={`${id}-name`}>
          <TextInput
            id={`${id}-name`}
            value={draft.name}
            maxLength={120}
            placeholder="例如：香港节点通配符"
            onChange={(e) => set('name', e.target.value)}
            autoFocus
          />
        </Row>
        <Row label="域名" hint="回车或逗号分隔；通配符需同时添加根域名才会覆盖根域。" stacked>
          <TokenInput
            label="添加域名"
            value={draft.domains}
            onChange={(value) =>
              set(
                'domains',
                value.map((item) => item.toLowerCase()),
              )
            }
            placeholder="*.example.com, example.com"
          />
        </Row>
        {domainsChanged && (
          <p className="bg-amber/10 px-4 py-2.5 text-12 text-pretty text-amber">
            域名或签发环境已变更，保存后需重新签发才会生效。
          </p>
        )}
        <Row label="联系邮箱" hint="ACME 账户邮箱，接收到期提醒。" htmlFor={`${id}-email`}>
          <TextInput
            id={`${id}-email`}
            type="email"
            value={draft.email}
            placeholder="ops@example.com"
            onChange={(e) => set('email', e.target.value)}
          />
        </Row>
      </SettingsCard>

      <SettingsCard title="DNS 校验" description="创建 _acme-challenge TXT 记录并等待传播。">
        <Row label="DNS 服务商" htmlFor={`${id}-dns`}>
          {providers.length ? (
            <SelectMenu
              id={`${id}-dns`}
              value={draft.dns_provider_id ?? ''}
              onChange={(value) => set('dns_provider_id', value || null)}
              options={providers.map((provider) => ({
                value: provider.id,
                label: `${provider.name} · ${provider.type}${provider.token_configured ? '' : '（未配置凭据）'}`,
              }))}
            />
          ) : (
            <p className="text-12 text-fg-3">还没有 DNS 服务商，请先在「DNS 服务商」中添加。</p>
          )}
        </Row>
        <Row label="传播等待" hint="30–600 秒；DNS 生效较慢时调大。" htmlFor={`${id}-wait`}>
          <div className="flex items-center gap-2">
            <NumberInput
              id={`${id}-wait`}
              value={draft.propagation_seconds}
              onChange={(value) => set('propagation_seconds', value)}
              className="w-24"
            />
            <span className="text-12 text-fg-3">秒</span>
          </div>
        </Row>
        <SwitchRow
          label="测试环境（Staging）"
          hint="签发不受信任的测试证书，用于验证配置，不占用正式额度。"
          checked={draft.staging}
          onCheckedChange={(value) => set('staging', value)}
        />
      </SettingsCard>

      <SettingsCard title="续期">
        <SwitchRow
          label="自动续期"
          hint="到期前自动重新签发；配合自动部署可无人值守。"
          checked={draft.auto_renew}
          onCheckedChange={(value) => set('auto_renew', value)}
        />
        {draft.auto_renew && (
          <Row label="提前续期" hint="到期前多少天开始续期，1–60 天。" htmlFor={`${id}-before`}>
            <div className="flex items-center gap-2">
              <NumberInput
                id={`${id}-before`}
                value={draft.renew_before_days}
                onChange={(value) => set('renew_before_days', value)}
                className="w-24"
              />
              <span className="text-12 text-fg-3">天</span>
            </div>
          </Row>
        )}
        {!cert && <SwitchRow label="创建后立即签发" checked={issueNow} onCheckedChange={setIssueNow} />}
        {!cert && (
          <SwitchRow
            label="同意订阅协议"
            hint="Let's Encrypt Subscriber Agreement，签发前必须同意。"
            checked={agreed}
            onCheckedChange={(value) => {
              setAgreed(value);
              setError(null);
            }}
          />
        )}
      </SettingsCard>
    </EditorSheet>
  );
}
