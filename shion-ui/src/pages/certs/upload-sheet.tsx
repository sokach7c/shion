import { FileSecurityIcon as FileKey2, Upload01Icon as Upload } from '@hugeicons/core-free-icons';
import { useId, useState } from 'react';
import { CodeTextarea, TextInput, TokenInput } from '@/components/form/fields';
import { EditorSheet, Row, SettingsCard } from '@/components/panels/settings';
import { type Cert, domainsError, type ManualPayload, pemError } from '@/services/certs/model';
import { certActions } from '@/services/certs/queries';
import { errorMessage } from '@/utils/errors';

function PemField({
  id,
  label,
  value,
  onChange,
  placeholder,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
}) {
  return (
    <div className="flex flex-col gap-1.5 px-4 py-3">
      <label htmlFor={id} className="text-13 font-medium">
        {label}
      </label>
      <CodeTextarea
        id={id}
        spellCheck={false}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
      />
    </div>
  );
}

/** 上传已有证书，或为手动证书替换证书文件。 */
export function UploadSheet({
  cert,
  onClose,
  onSaved,
}: {
  cert?: Cert;
  onClose: () => void;
  onSaved?: (id: string) => void;
}) {
  const { uploadManual, replaceMaterial } = certActions;
  const id = useId();
  const [draft, setDraft] = useState<ManualPayload>({
    name: cert?.name ?? '',
    domains: cert?.domains ?? [],
    fullchain: '',
    privateKey: '',
  });
  const [error, setError] = useState<string | null>(null);
  const set = <K extends keyof ManualPayload>(key: K, value: ManualPayload[K]) => {
    setDraft((current) => ({ ...current, [key]: value }));
    setError(null);
  };

  async function submit() {
    try {
      const issue =
        (!cert && !draft.name.trim() ? '请填写证书名称。' : null) ??
        (!cert ? domainsError(draft.domains) : null) ??
        pemError(draft.fullchain, draft.privateKey);
      if (issue) return setError(issue);
      if (cert) {
        await replaceMaterial(cert.id, draft);
        onSaved?.(cert.id);
      } else onSaved?.(await uploadManual({ ...draft, name: draft.name.trim() }));
      onClose();
    } catch (error) {
      setError(errorMessage(error, '保存失败'));
    }
  }

  return (
    <EditorSheet
      open
      onOpenChange={(open) => !open && onClose()}
      title={cert ? `替换证书 · ${cert.name}` : '上传已有证书'}
      description={cert ? '替换后需重新部署到目标才会生效。' : '粘贴 PEM 格式的证书链与私钥；手动证书不会自动续期。'}
      icon={Upload}
      error={error}
      submitLabel={cert ? '替换证书' : '上传证书'}
      onSubmit={submit}
    >
      {!cert && (
        <SettingsCard title="证书信息">
          <Row label="名称" htmlFor={`${id}-name`}>
            <TextInput
              id={`${id}-name`}
              value={draft.name}
              maxLength={120}
              placeholder="例如：自有 CA 证书"
              onChange={(e) => set('name', e.target.value)}
              autoFocus
            />
          </Row>
          <Row label="域名" hint="证书覆盖的域名，用于列表展示与到期提醒。" stacked>
            <TokenInput
              label="添加域名"
              value={draft.domains}
              onChange={(value) =>
                set(
                  'domains',
                  value.map((item) => item.toLowerCase()),
                )
              }
              placeholder="example.com"
            />
          </Row>
        </SettingsCard>
      )}
      <SettingsCard title="证书文件" icon={FileKey2} description="私钥仅保存在主控，部署时通过加密通道下发。">
        <PemField
          id={`${id}-chain`}
          label="证书链（fullchain.pem）"
          value={draft.fullchain}
          onChange={(value) => set('fullchain', value)}
          placeholder={'-----BEGIN CERTIFICATE-----\n…\n-----END CERTIFICATE-----'}
        />
        <PemField
          id={`${id}-key`}
          label="私钥（privkey.pem）"
          value={draft.privateKey}
          onChange={(value) => set('privateKey', value)}
          placeholder={'-----BEGIN PRIVATE KEY-----\n…\n-----END PRIVATE KEY-----'}
        />
      </SettingsCard>
    </EditorSheet>
  );
}
