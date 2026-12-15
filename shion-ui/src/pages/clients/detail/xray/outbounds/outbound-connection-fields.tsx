import { SendIcon as Send } from '@hugeicons/core-free-icons';
import { SelectMenu } from '@/components/form/controls';
import { NumberInput, SecretInput, TextInput } from '@/components/form/fields';
import { Row, SettingsCard } from '@/components/panels/settings';
import { ClientSecurityCard, TransportCard } from '@/pages/clients/detail/xray/stream-fields';
import {
  clientSecretLabel,
  hasTransport,
  newSecret,
  SS_METHODS,
  securitiesFor,
  supportsFlow,
} from '@/services/xray/model';
import type { Flow, Network, SsMethod, XrayOutbound } from '@/services/xray/types';

export function OutboundConnectionFields({
  draft,
  onChange: set,
  fieldError = () => null,
  managed = false,
  networks,
}: {
  draft: XrayOutbound;
  onChange: (patch: Partial<XrayOutbound>) => void;
  fieldError?: (field: string) => string | null;
  managed?: boolean;
  networks?: readonly Network[];
}) {
  const { protocol } = draft;
  const proxy = protocol !== 'freedom' && protocol !== 'blackhole' && protocol !== 'wireguard';
  const flow = supportsFlow(protocol, draft.transport.network, draft.security);
  return (
    <>
      {proxy && !draft.target && (
        <SettingsCard title="上游服务器" icon={Send}>
          <Row label="地址" error={fieldError('address')}>
            <TextInput
              mono
              value={draft.address}
              onChange={(event) => set({ address: event.target.value.trim() })}
              placeholder="example.com"
              aria-label="地址"
              aria-invalid={Boolean(fieldError('address')) || undefined}
            />
          </Row>
          <Row label="端口" error={fieldError('port')}>
            <NumberInput value={draft.port} onChange={(value) => set({ port: value })} aria-label="端口" />
          </Row>
          {!managed && (
            <>
              {(protocol === 'socks' || protocol === 'http') && (
                <Row label="用户名" hint="留空表示无认证。">
                  <TextInput
                    value={draft.username}
                    onChange={(event) => set({ username: event.target.value })}
                    aria-label="用户名"
                  />
                </Row>
              )}
              {protocol === 'shadowsocks' && (
                <Row label="加密方式">
                  <SelectMenu
                    value={draft.method}
                    onChange={(value) => set({ method: value as SsMethod })}
                    options={SS_METHODS.map((value) => ({ value, label: value }))}
                    ariaLabel="加密方式"
                    className="h-8 w-full"
                  />
                </Row>
              )}
              <Row label={clientSecretLabel(protocol)} error={fieldError('secret')}>
                <SecretInput
                  label={clientSecretLabel(protocol)}
                  value={draft.secret}
                  onChange={(value) => set({ secret: value.trim() })}
                  onGenerate={
                    protocol === 'socks' || protocol === 'http' ? undefined : () => set({ secret: newSecret(protocol) })
                  }
                />
              </Row>
            </>
          )}
          {flow && (
            <Row label="流控">
              <SelectMenu
                value={draft.flow || 'none'}
                onChange={(value) =>
                  set(value === 'none' ? { flow: '' } : { flow: value as Flow, mux: { ...draft.mux, enabled: false } })
                }
                options={[
                  { value: 'none', label: '无流控' },
                  { value: 'xtls-rprx-vision', label: 'Vision' },
                  { value: 'xtls-rprx-vision-udp443', label: 'Vision UDP443' },
                ]}
                ariaLabel="流控"
                className="h-8 w-full"
              />
            </Row>
          )}
        </SettingsCard>
      )}

      {!draft.target && hasTransport(protocol) && (
        <TransportCard
          transport={draft.transport}
          networks={networks}
          onChange={(transport) => {
            const allowed = securitiesFor(protocol, transport.network);
            set({ transport, security: allowed.includes(draft.security) ? draft.security : allowed[0] });
          }}
        />
      )}

      {!draft.target && (hasTransport(protocol) || protocol === 'hysteria') && (
        <ClientSecurityCard
          security={draft.security}
          options={securitiesFor(protocol, draft.transport.network)}
          tls={draft.tls}
          reality={draft.reality}
          error={fieldError('security')}
          onChange={(patch) => set(patch)}
        />
      )}
    </>
  );
}
