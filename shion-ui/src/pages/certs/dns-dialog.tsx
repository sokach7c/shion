import {
  ExternalLinkIcon as ExternalLink,
  EyeIcon as Eye,
  EyeOffIcon as EyeOff,
  KeyRoundIcon as KeyRound,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useMutation } from '@tanstack/react-query';
import { type FormEvent, useId, useState } from 'react';
import { Tag } from '@/components/display/cells';
import {
  ComposeCard,
  ComposeForm,
  ComposeHeader,
  ComposeSection,
  ComposeTitle,
  SubmitKbd,
} from '@/components/form/compose';
import { FormDialogFooter, SelectMenu } from '@/components/form/controls';
import { FormDialogBody, FormDialogContent } from '@/components/form/form-dialog';
import { Button, IconButton } from '@/components/ui/button';
import { DialogRoot } from '@/components/ui/dialog';
import { IconInput } from '@/components/ui/input';
import { toast } from '@/components/ui/toast';
import type { DnsPayload, DnsProvider } from '@/services/certs/model';
import { certActions } from '@/services/certs/queries';
import { errorMessage } from '@/utils/errors';

const CLOUDFLARE_TOKENS_URL = 'https://dash.cloudflare.com/profile/api-tokens';

const DNS_PROVIDER_OPTIONS = [
  { value: 'cloudflare', label: 'Cloudflare' },
  { value: 'alidns', label: '阿里云 DNS' },
  { value: 'tencentcloud', label: '腾讯云 DNS' },
  { value: 'dnspod', label: 'DNSPod（旧版）' },
] as const;

const DNS_PROVIDER_FIELDS: Record<(typeof DNS_PROVIDER_OPTIONS)[number]['value'], { key: string; label: string }[]> = {
  cloudflare: [{ key: 'token', label: 'API Token' }],
  alidns: [
    { key: 'access_key_id', label: 'AccessKey ID' },
    { key: 'access_key_secret', label: 'AccessKey Secret' },
  ],
  tencentcloud: [
    { key: 'secret_id', label: 'SecretId' },
    { key: 'secret_key', label: 'SecretKey' },
  ],
  dnspod: [
    { key: 'api_id', label: 'API ID' },
    { key: 'api_token', label: 'API Token' },
  ],
};

/** DNS credentials for DNS-01: create or edit in a centered dialog. */
export function DnsDialog({ provider, onClose }: { provider?: DnsProvider; onClose: () => void }) {
  const id = useId();
  const editing = Boolean(provider);
  const [name, setName] = useState(provider?.name ?? '');
  const [type, setType] = useState<(typeof DNS_PROVIDER_OPTIONS)[number]['value']>(provider?.type ?? 'cloudflare');
  const [fields, setFields] = useState<Record<string, string>>({});
  const [reveal, setReveal] = useState(false);
  const [touched, setTouched] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { mutate: saveProvider, isPending: busy } = useMutation({
    mutationFn: (payload: DnsPayload) => certActions.saveProvider(provider?.id ?? null, payload),
    onSuccess: () => {
      toast.success(editing ? 'DNS 凭据已保存' : 'DNS 凭据已添加');
      onClose();
    },
    onError: (reason) => setError(errorMessage(reason, '保存失败')),
  });
  const required = DNS_PROVIDER_FIELDS[type];
  const filled = required.every((item) => (fields[item.key] ?? '').trim());
  const problem = !name.trim()
    ? '请填写名称。'
    : !editing && !filled
      ? '请完整填写该 DNS 厂商所需凭据。'
      : editing && required.some((item) => (fields[item.key] ?? '').trim()) && !filled
        ? '更换凭据时请填写全部字段。'
        : null;

  function submit(event: FormEvent) {
    event.preventDefault();
    setTouched(true);
    if (busy || problem) return;
    setError(null);
    const payload: DnsPayload = { name: name.trim(), type };
    for (const item of required) {
      const value = (fields[item.key] ?? '').trim();
      if (!value) continue;
      if (item.key === 'token') payload.token = value;
      else if (item.key === 'access_key_id') payload.access_key_id = value;
      else if (item.key === 'access_key_secret') payload.access_key_secret = value;
      else if (item.key === 'secret_id') payload.secret_id = value;
      else if (item.key === 'secret_key') payload.secret_key = value;
      else if (item.key === 'api_id') payload.api_id = value;
      else if (item.key === 'api_token') payload.api_token = value;
    }
    saveProvider(payload);
  }

  return (
    <DialogRoot open onOpenChange={(open) => !open && !busy && onClose()}>
      <FormDialogContent className="sm:max-w-[520px]">
        <ComposeForm onSubmit={(event) => void submit(event)}>
          <FormDialogBody>
            <ComposeHeader
              title={editing ? '编辑 DNS 凭据' : '添加 DNS 凭据'}
              description="用于 Let's Encrypt DNS-01 校验时临时写入 TXT 记录。密钥加密保存，不会回显。"
            />
            <ComposeCard>
              <ComposeTitle
                aria-label="名称"
                placeholder="名称，例如：主账号 Cloudflare"
                maxLength={64}
                value={name}
                onChange={(event) => setName(event.target.value)}
                aria-invalid={(touched && !name.trim()) || undefined}
              />
            </ComposeCard>
            <ComposeSection label="DNS 厂商">
              <SelectMenu
                id={`${id}-type`}
                value={type}
                disabled={editing}
                onChange={(value) => {
                  setType(value as (typeof DNS_PROVIDER_OPTIONS)[number]['value']);
                  setFields({});
                }}
                options={DNS_PROVIDER_OPTIONS.map((item) => ({ value: item.value, label: item.label }))}
              />
            </ComposeSection>
            {required.map((item) => (
              <ComposeSection
                key={item.key}
                label={item.label}
                aside={
                  editing && provider?.token_configured ? (
                    <span className="inline-flex items-center gap-1 text-12 text-fg-3">
                      <span aria-hidden="true" className="size-1.5 rounded-full bg-teal" />
                      已配置{provider.token_hint ? ` · 末四位 ${provider.token_hint}` : ''}
                    </span>
                  ) : undefined
                }
              >
                <IconInput
                  id={`${id}-${item.key}`}
                  icon={KeyRound}
                  type={reveal ? 'text' : 'password'}
                  autoComplete="new-password"
                  spellCheck={false}
                  aria-label={item.label}
                  placeholder={editing ? `留空保留当前 ${item.label}` : `粘贴 ${item.label}`}
                  value={fields[item.key] ?? ''}
                  onChange={(event) => setFields((current) => ({ ...current, [item.key]: event.target.value }))}
                  aria-invalid={(touched && !editing && !(fields[item.key] ?? '').trim()) || undefined}
                  className="font-mono text-12"
                  trailing={
                    <IconButton
                      size="xs"
                      label={reveal ? '隐藏凭据' : '显示凭据'}
                      aria-pressed={reveal}
                      onClick={() => setReveal((value) => !value)}
                    >
                      <HugeiconsIcon aria-hidden="true" icon={reveal ? EyeOff : Eye} strokeWidth={1.75} />
                    </IconButton>
                  }
                />
              </ComposeSection>
            ))}
            {type === 'cloudflare' ? (
              <div className="flex flex-col gap-2 rounded-control bg-inset/60 px-3.5 py-3 text-12 text-fg-3 shadow-[inset_0_0_0_1px_var(--line-subtle)]">
                <p className="font-medium text-fg-2">Cloudflare 所需权限</p>
                <ul className="flex flex-col gap-1">
                  <li className="flex items-center gap-2">
                    <Tag mono>Zone · DNS · Edit</Tag>写入与清理校验 TXT 记录
                  </li>
                  <li className="flex items-center gap-2">
                    <Tag mono>Zone · Zone · Read</Tag>按域名查找所属区域
                  </li>
                </ul>
                <a
                  href={CLOUDFLARE_TOKENS_URL}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 self-start text-accent-text underline-offset-2 hover:underline"
                >
                  在 Cloudflare 创建 Token
                  <HugeiconsIcon aria-hidden="true" icon={ExternalLink} className="size-3" strokeWidth={1.75} />
                </a>
              </div>
            ) : (
              <div className="rounded-control bg-inset/60 px-3.5 py-3 text-12 text-fg-3 shadow-[inset_0_0_0_1px_var(--line-subtle)]">
                {type === 'dnspod'
                  ? 'DNSPod 旧版使用控制台 API ID + API Token；腾讯云 DNS 请选「腾讯云 DNS」。'
                  : type === 'tencentcloud'
                    ? '使用腾讯云 API 密钥（SecretId / SecretKey），对应 dnspod.tencentcloudapi.com。'
                    : '使用阿里云 AccessKey，需具备对应域名的 DNS 解析权限。'}
              </div>
            )}
          </FormDialogBody>
          <FormDialogFooter
            error={error ?? (touched ? problem : null)}
            message={editing ? '仅修改名称时凭据保持不变。' : '支持 Cloudflare、阿里云、腾讯云与 DNSPod。'}
          >
            <Button variant="ghost" disabled={busy} onClick={onClose}>
              取消
            </Button>
            <Button type="submit" variant="primary" disabled={busy} aria-busy={busy}>
              {busy ? '保存中…' : editing ? '保存' : '添加'}
              <SubmitKbd />
            </Button>
          </FormDialogFooter>
        </ComposeForm>
      </FormDialogContent>
    </DialogRoot>
  );
}
