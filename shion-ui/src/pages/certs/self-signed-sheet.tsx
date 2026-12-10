import { ShieldCheckIcon as ShieldCheck } from '@hugeicons/core-free-icons';
import { useMutation } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { createLocalCertificateApi, updateLocalCertificateApi } from '@/apis/certificates';
import { NumberInput, TextInput, TokenInput } from '@/components/form/fields';
import { EditorSheet, Row, SettingsCard, SwitchRow } from '@/components/panels/settings';
import { queryClient } from '@/lib/query-client';
import type { Cert } from '@/services/certs/model';
import { queryKeys } from '@/services/query-keys';
import { errorMessage } from '@/utils/errors';

export function SelfSignedSheet({
  cert,
  onClose,
  onSaved,
}: {
  cert?: Cert;
  onClose: () => void;
  onSaved?: (id: string) => void;
}) {
  const id = useId();
  const [name, setName] = useState(cert?.name ?? '');
  const [domains, setDomains] = useState(cert?.domains ?? []);
  const [ips, setIps] = useState(cert?.ip_addresses ?? []);
  const [days, setDays] = useState<number | null>(cert?.validity_days ?? 365);
  const [before, setBefore] = useState<number | null>(cert?.renew_before_days ?? 30);
  const [auto, setAuto] = useState(cert?.auto_renew ?? false);
  const [issue, setIssue] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const { mutate: persist, isPending: busy } = useMutation({
    mutationFn: async (body: Parameters<typeof updateLocalCertificateApi>[1]) => {
      if (!cert) return createLocalCertificateApi({ ...body, issue_now: issue });
      await updateLocalCertificateApi(cert.id, body);
      return { id: cert.id };
    },
    onSuccess: async (result) => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.certificates.all });
      onSaved?.(result.id);
      onClose();
    },
    onError: (reason) => setError(errorMessage(reason, '保存失败')),
  });
  function save() {
    if (busy) return;
    if (
      !name.trim() ||
      domains.length + ips.length < 1 ||
      domains.length + ips.length > 100 ||
      days === null ||
      before === null ||
      !Number.isInteger(days) ||
      days < 7 ||
      days > 3650 ||
      !Number.isInteger(before) ||
      before < 1 ||
      before > 60 ||
      before >= days
    ) {
      setError('请填写名称、1–100 个地址、7–3650 天有效期，以及小于有效期的 1–60 天续期阈值。');
      return;
    }
    setError(null);
    persist({
      name: name.trim(),
      domains,
      ip_addresses: ips,
      validity_days: days,
      renew_before_days: before,
      auto_renew: auto,
    });
  }
  return (
    <EditorSheet
      open
      title={cert ? '编辑本地自签名证书' : '本地自签名证书'}
      description="由主控离线生成 RSA-2048 证书，无需 DNS 凭据。"
      icon={ShieldCheck}
      onOpenChange={(open) => !open && !busy && onClose()}
      onSubmit={save}
      submitLabel={busy ? '保存中…' : cert ? '保存' : issue ? '创建并签发' : '创建'}
      error={error}
    >
      <SettingsCard
        title="证书信息"
        description="证书不具备公共信任，需在客户端显式信任。重新签发生成新证书和私钥，可能需要更新客户端信任。"
      >
        <Row label="名称" htmlFor={`${id}-name`}>
          <TextInput id={`${id}-name`} value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
        </Row>
        <Row label="域名或主机名" stacked>
          <TokenInput
            label="添加 DNS 名称"
            value={domains}
            onChange={setDomains}
            placeholder="*.example.com, localhost"
          />
        </Row>
        <Row label="IP 地址" stacked>
          <TokenInput label="添加 IP 地址" value={ips} onChange={setIps} placeholder="192.168.1.10, ::1" />
        </Row>
        <Row label="有效期（天）" htmlFor={`${id}-days`}>
          <NumberInput
            id={`${id}-days`}
            value={days}
            onChange={(v) => {
              setDays(v);
              if (v !== null && before !== null) setBefore(Math.max(1, Math.min(before, v - 1)));
            }}
          />
        </Row>
        <SwitchRow
          label="自动续期"
          hint="开启后按阈值重新签发；需自行处理客户端信任更新。"
          checked={auto}
          onCheckedChange={setAuto}
        />
        <Row label="提前续期（天）" htmlFor={`${id}-before`}>
          <NumberInput id={`${id}-before`} value={before} onChange={setBefore} />
        </Row>
        {!cert && <SwitchRow label="创建后立即签发" checked={issue} onCheckedChange={setIssue} />}
        {cert && <p className="px-4 py-3 text-12 text-amber">参数保存后，需重新签发才会影响当前证书。</p>}
      </SettingsCard>
    </EditorSheet>
  );
}
