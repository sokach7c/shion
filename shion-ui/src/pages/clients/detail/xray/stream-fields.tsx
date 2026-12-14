import { KeyRoundIcon as KeyRound, LockIcon as Lock, NetworkIcon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { ChipToggle, SelectMenu, SuggestInput } from '@/components/form/controls';
import { SecretInput, TextInput, TokenInput } from '@/components/form/fields';
import { Row, SettingsCard, SwitchRow } from '@/components/panels/settings';
import { Button } from '@/components/ui/button';
import { SegmentFilter } from '@/components/ui/segmented';
import { isCloudflare, realityTargetHost } from '@/services/xray/addresses';
import { generateRealityShortIds, generateX25519KeyPair } from '@/services/xray/keys';
import { ALPNS, FINGERPRINTS, NETWORKS, networkHints, networkLabels, securityLabels } from '@/services/xray/model';
import type {
  Fingerprint,
  Network,
  RealityClient,
  RealityServer,
  Security,
  TlsSettings,
  Transport,
  XhttpMode,
} from '@/services/xray/types';

const realityTargets = ['www.nvidia.com:443', 'amd.com:443', 'aws.com:443', 'www.amazon.com:443', 'www.yahoo.com:443'];

const fingerprintOptions = FINGERPRINTS.map((value) => ({ value, label: value }));
const selectClass = 'h-8 w-full';

export function TransportCard({
  transport,
  onChange,
  networks = NETWORKS,
  error,
}: {
  transport: Transport;
  onChange: (transport: Transport) => void;
  networks?: readonly Network[];
  error?: string | null;
}) {
  const set = <K extends keyof Transport>(key: K, value: Transport[K]) => onChange({ ...transport, [key]: value });
  const { network } = transport;
  const hasPath = network === 'ws' || network === 'httpupgrade' || network === 'xhttp';
  return (
    <SettingsCard title="传输" icon={NetworkIcon} description="客户端与服务端需使用相同的传输方式与路径。">
      <Row label="传输方式" hint={networkHints[network]}>
        <SelectMenu
          value={network}
          onChange={(value) => set('network', value)}
          options={networks.map((value) => ({ value, label: networkLabels[value] }))}
          ariaLabel="传输方式"
          className={selectClass}
        />
      </Row>
      {hasPath && (
        <>
          <Row label="路径" error={error}>
            <TextInput
              mono
              value={transport.path}
              onChange={(event) => set('path', event.target.value)}
              placeholder="/"
              aria-label="路径"
            />
          </Row>
          <Row label="Host" hint="可选，CDN 或反代场景下填写域名。">
            <TextInput
              mono
              value={transport.host}
              onChange={(event) => set('host', event.target.value)}
              placeholder="example.com"
              aria-label="Host"
            />
          </Row>
        </>
      )}
      {network === 'xhttp' && (
        <Row label="XHTTP 模式" hint="auto 由客户端按场景选择上行方式。">
          <SelectMenu
            value={transport.mode}
            onChange={(value) => set('mode', value as XhttpMode)}
            options={(['auto', 'packet-up', 'stream-up', 'stream-one'] as const).map((value) => ({
              value,
              label: value,
            }))}
            ariaLabel="XHTTP 模式"
            className={selectClass}
          />
        </Row>
      )}
      {network === 'grpc' && (
        <Row label="serviceName" error={error}>
          <TextInput
            mono
            value={transport.serviceName}
            onChange={(event) => set('serviceName', event.target.value)}
            placeholder="grpc"
            aria-label="serviceName"
          />
        </Row>
      )}
    </SettingsCard>
  );
}

function AlpnChips({
  value,
  onChange,
}: {
  value: TlsSettings['alpn'];
  onChange: (value: TlsSettings['alpn']) => void;
}) {
  return (
    <fieldset className="flex flex-wrap gap-1.5">
      <legend className="sr-only">ALPN</legend>
      {ALPNS.map((alpn) => (
        <ChipToggle
          key={alpn}
          pressed={value.includes(alpn)}
          onPressedChange={(pressed) => onChange(pressed ? [...value, alpn] : value.filter((item) => item !== alpn))}
        >
          {alpn}
        </ChipToggle>
      ))}
    </fieldset>
  );
}

function SecuritySwitch({
  value,
  options,
  onChange,
}: {
  value: Security;
  options: Security[];
  onChange: (value: Security) => void;
}) {
  if (options.length < 2) return <span className="text-12 text-fg-3">{securityLabels[value]}</span>;
  return (
    <SegmentFilter
      value={value}
      onChange={onChange}
      label="安全层"
      options={options.map((item) => ({ value: item, label: securityLabels[item] }))}
    />
  );
}

/** 入站安全层：TLS 证书或 REALITY 服务端参数。 */
export function ServerSecurityCard({
  security,
  options,
  tls,
  reality,
  onChange,
  error,
  tlsOnlyHint,
}: {
  security: Security;
  options: Security[];
  tls: TlsSettings;
  reality: RealityServer;
  onChange: (patch: { security?: Security; tls?: TlsSettings; reality?: RealityServer }) => void;
  error?: string | null;
  tlsOnlyHint?: string;
}) {
  const setTls = <K extends keyof TlsSettings>(key: K, value: TlsSettings[K]) =>
    onChange({ tls: { ...tls, [key]: value } });
  const setReality = <K extends keyof RealityServer>(key: K, value: RealityServer[K]) =>
    onChange({ reality: { ...reality, [key]: value } });
  const targetHost = realityTargetHost(reality.target);
  return (
    <SettingsCard
      title="安全"
      icon={security === 'reality' ? KeyRound : Lock}
      description={
        security === 'reality'
          ? 'REALITY 借用目标网站的 TLS 握手，无需证书；客户端需使用下方公钥。'
          : security === 'tls'
            ? (tlsOnlyHint ?? '使用服务器上的证书文件。')
            : '不加密，仅建议在可信网络或已有外层加密时使用。'
      }
      aside={<SecuritySwitch value={security} options={options} onChange={(value) => onChange({ security: value })} />}
    >
      {error && <p className="px-4 py-2.5 text-12 text-rose">{error}</p>}
      {security === 'tls' && (
        <>
          <Row label="SNI" hint="证书对应的域名。">
            <TextInput
              mono
              value={tls.serverName}
              onChange={(event) => setTls('serverName', event.target.value)}
              placeholder="example.com"
              aria-label="SNI"
            />
          </Row>
          <Row label="ALPN">
            <AlpnChips value={tls.alpn} onChange={(value) => setTls('alpn', value)} />
          </Row>
          <Row label="证书文件" hint="服务器上的绝对路径。">
            <TextInput
              mono
              value={tls.certFile}
              onChange={(event) => setTls('certFile', event.target.value)}
              aria-label="证书文件"
            />
          </Row>
          <Row label="私钥文件">
            <TextInput
              mono
              value={tls.keyFile}
              onChange={(event) => setTls('keyFile', event.target.value)}
              aria-label="私钥文件"
            />
          </Row>
        </>
      )}
      {security === 'reality' && (
        <>
          <Row
            label="目标网站"
            hint="输入 host:port 或 [IPv6]:port，禁止使用 Cloudflare 地址。请在 Agent 所在网络核对 TLS 1.3、H2 与证书域名。"
          >
            <SuggestInput
              className="font-mono"
              value={reality.target}
              onChange={(value) => setReality('target', value)}
              suggestions={realityTargets}
              createHint={(value) => `使用目标「${value}」`}
              emptyHint="输入目标网站"
              placeholder="请选择或输入目标网站"
              aria-label="目标网站"
            />
          </Row>
          <Row label="serverNames" hint="客户端可用的 SNI，需与目标网站证书匹配。" stacked>
            <TokenInput
              label="serverNames"
              value={reality.serverNames}
              onChange={(value) => setReality('serverNames', value)}
              placeholder="输入域名后回车"
              suggestions={targetHost && !isCloudflare(targetHost) ? [targetHost] : []}
            />
          </Row>
          <Row label="密钥对" hint="私钥保存在服务端，公钥发给客户端。" stacked>
            <div className="flex flex-col gap-1.5">
              <div className="grid grid-cols-[3rem_minmax(0,1fr)] items-center gap-2 text-12 text-fg-3">
                私钥
                <SecretInput label="REALITY 私钥" value={reality.privateKey} readOnly />
                公钥
                <SecretInput label="REALITY 公钥" value={reality.publicKey} readOnly />
              </div>
              <Button
                type="button"
                variant="outline"
                size="xs"
                className="self-start"
                onClick={() => {
                  const keys = generateX25519KeyPair();
                  onChange({ reality: { ...reality, privateKey: keys.privateKey, publicKey: keys.publicKey } });
                }}
              >
                <HugeiconsIcon aria-hidden="true" icon={KeyRound} />
                生成新密钥对
              </Button>
            </div>
          </Row>
          <Row label="shortIds" hint="每项为偶数位十六进制，最长 16 位。" stacked>
            <TokenInput
              label="shortIds"
              value={reality.shortIds.filter(Boolean)}
              onChange={(value) => setReality('shortIds', reality.shortIds.includes('') ? [...value, ''] : value)}
              placeholder="输入后回车"
            />
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="self-start"
              onClick={() =>
                setReality('shortIds', [
                  ...generateRealityShortIds().slice(0, 3),
                  ...reality.shortIds.filter((id) => id === ''),
                ])
              }
            >
              随机生成 3 个
            </Button>
          </Row>
          <SwitchRow
            label="允许空 short ID"
            checked={reality.shortIds.includes('')}
            onCheckedChange={(checked) =>
              setReality('shortIds', checked ? [...reality.shortIds, ''] : reality.shortIds.filter(Boolean))
            }
          />
          <SwitchRow
            label={
              <span>
                要求 ML-KEM 混合密钥交换<span className="ml-1 text-amber">（兼容小火箭）</span>
              </span>
            }
            hint="兼容模式请保持关闭，允许旧式 X25519 客户端；开启后要求客户端提供 X25519MLKEM768。保存并发布后生效。"
            checked={reality.requireMlkem ?? false}
            onCheckedChange={(value) => setReality('requireMlkem', value)}
          />
          <Row label="客户端指纹" hint="分享链接中使用的 uTLS 指纹。">
            <SelectMenu
              value={reality.fingerprint}
              onChange={(value) => setReality('fingerprint', value as Fingerprint)}
              options={fingerprintOptions}
              ariaLabel="客户端指纹"
              className={selectClass}
            />
          </Row>
        </>
      )}
    </SettingsCard>
  );
}

/** 出站安全层：客户端 TLS 参数或 REALITY 公钥。 */
export function ClientSecurityCard({
  security,
  options,
  tls,
  reality,
  onChange,
  error,
}: {
  security: Security;
  options: Security[];
  tls: TlsSettings;
  reality: RealityClient;
  onChange: (patch: { security?: Security; tls?: TlsSettings; reality?: RealityClient }) => void;
  error?: string | null;
}) {
  const setTls = <K extends keyof TlsSettings>(key: K, value: TlsSettings[K]) =>
    onChange({ tls: { ...tls, [key]: value } });
  const setReality = <K extends keyof RealityClient>(key: K, value: RealityClient[K]) =>
    onChange({ reality: { ...reality, [key]: value } });
  return (
    <SettingsCard
      title="安全"
      icon={security === 'reality' ? KeyRound : Lock}
      description={security === 'none' ? '不加密。' : '需与上游服务器的安全设置一致。'}
      aside={<SecuritySwitch value={security} options={options} onChange={(value) => onChange({ security: value })} />}
    >
      {error && <p className="px-4 py-2.5 text-12 text-rose">{error}</p>}
      {security === 'tls' && (
        <>
          <Row label="SNI">
            <TextInput
              mono
              value={tls.serverName}
              onChange={(event) => setTls('serverName', event.target.value)}
              placeholder="example.com"
              aria-label="SNI"
            />
          </Row>
          <Row label="指纹">
            <SelectMenu
              value={tls.fingerprint || 'chrome'}
              onChange={(value) => setTls('fingerprint', value as Fingerprint)}
              options={fingerprintOptions}
              ariaLabel="指纹"
              className={selectClass}
            />
          </Row>
          <Row label="ALPN">
            <AlpnChips value={tls.alpn} onChange={(value) => setTls('alpn', value)} />
          </Row>
          {tls.allowInsecure && (
            <SwitchRow
              label="跳过证书校验"
              hint="当前内核不再支持此选项，请关闭后保存。"
              checked
              onCheckedChange={() => setTls('allowInsecure', false)}
            />
          )}
        </>
      )}
      {security === 'reality' && (
        <>
          <Row label="SNI">
            <TextInput
              mono
              value={reality.serverName}
              onChange={(event) => setReality('serverName', event.target.value)}
              placeholder="www.nvidia.com"
              aria-label="SNI"
            />
          </Row>
          <Row label="公钥">
            <SecretInput
              label="REALITY 公钥"
              value={reality.publicKey}
              onChange={(value) => setReality('publicKey', value)}
            />
          </Row>
          <Row label="shortId">
            <TextInput
              mono
              value={reality.shortId}
              onChange={(event) => setReality('shortId', event.target.value)}
              aria-label="shortId"
            />
          </Row>
          <Row label="指纹">
            <SelectMenu
              value={reality.fingerprint}
              onChange={(value) => setReality('fingerprint', value as Fingerprint)}
              options={fingerprintOptions}
              ariaLabel="指纹"
              className={selectClass}
            />
          </Row>
        </>
      )}
    </SettingsCard>
  );
}
