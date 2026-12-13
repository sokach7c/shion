import { useQuery } from '@tanstack/react-query';
import { useId } from 'react';
import type { FakeSiteAccess } from '@/apis/fake-sites';
import { LoadingBlock } from '@/components/feedback/loading';
import { Notice } from '@/components/feedback/notice';
import { FormField, SelectMenu } from '@/components/form/controls';
import { NumberInput, TextInput } from '@/components/form/fields';
import { Button, ButtonLink } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { certificatesQuery } from '@/services/certs/queries';

export function WebsiteHttpsFields({
  value,
  onChange,
  disabled,
  enabled,
}: {
  value: FakeSiteAccess;
  onChange: (value: FakeSiteAccess) => void;
  disabled: boolean;
  enabled: boolean;
}) {
  const id = useId();
  const query = useQuery({ ...certificatesQuery, enabled });
  const certs = query.data?.certs ?? [];
  const selected = certs.find((cert) => cert.id === value.certificate_id);
  const patch = (next: Partial<FakeSiteAccess>) => onChange({ ...value, ...next });
  return (
    <section className="flex flex-col gap-3 border-t border-line pt-4">
      <FormField
        label="访问域名"
        htmlFor={`${id}-domain`}
        required
        description="将域名解析到此客户端的公网地址；不包含协议、端口或路径。"
      >
        <TextInput
          id={`${id}-domain`}
          value={value.domain ?? ''}
          placeholder="www.example.com"
          disabled={disabled}
          onChange={(event) => patch({ domain: event.target.value })}
        />
      </FormField>
      <div className="grid gap-3 sm:grid-cols-[1fr_7rem]">
        <FormField label="HTTPS 监听地址" htmlFor={`${id}-address`}>
          <TextInput
            id={`${id}-address`}
            value={value.https_address ?? '0.0.0.0'}
            disabled={disabled}
            mono
            onChange={(event) => patch({ https_address: event.target.value })}
          />
        </FormField>
        <FormField label="HTTPS 端口" htmlFor={`${id}-port`}>
          <NumberInput
            id={`${id}-port`}
            value={value.https_port === undefined ? 443 : value.https_port}
            disabled={disabled}
            onChange={(https_port) => patch({ https_port })}
          />
        </FormField>
      </div>
      <FormField label="TLS 证书" htmlFor={`${id}-certificate`} required>
        {query.isPending ? (
          <LoadingBlock label="正在加载证书…" />
        ) : query.isError ? (
          <Notice tone="error">
            证书加载失败。
            <Button variant="ghost" size="sm" onClick={() => void query.refetch()}>
              重试
            </Button>
          </Notice>
        ) : (
          <SelectMenu
            id={`${id}-certificate`}
            value={value.certificate_id ?? ''}
            disabled={disabled}
            onChange={(certificate_id) => patch({ certificate_id })}
            options={certs.map((cert) => ({
              value: cert.id,
              label: `${cert.name} · ${cert.domains.join('、')}`,
              disabled: !cert.expires_at || cert.status === 'expired',
            }))}
            placeholder={certs.length ? '选择覆盖访问域名的证书' : '暂无证书'}
          />
        )}
        <ButtonLink to="/certs" variant="ghost" size="xs" target="_blank" rel="noopener noreferrer">
          前往证书管理
        </ButtonLink>
      </FormField>
      {selected && (
        <p className="text-12 text-fg-3">
          覆盖：{selected.domains.join('、')}。部署时校验域名与有效期，并安装固定版本。
        </p>
      )}
      {selected && (selected.source === 'self_signed' || selected.version_staging) && (
        <Notice tone="warn">此证书通常不受浏览器信任，启用 HTTPS 不代表公网可信。</Notice>
      )}
      <div className="flex items-center justify-between gap-3">
        <label htmlFor={`${id}-auto`} className="text-13 text-fg">
          证书更新后自动安装并应用
        </label>
        <Switch
          id={`${id}-auto`}
          checked={Boolean(value.auto_update)}
          disabled={disabled}
          onChange={(auto_update) => patch({ auto_update })}
        />
      </div>
      <p className="text-12 text-fg-3">更新失败保留旧配置，已停止的网站不会自动启动。公网访问还需放行端口。</p>
    </section>
  );
}
