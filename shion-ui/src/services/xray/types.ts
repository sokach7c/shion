import type { IPFilter } from '@/services/plans/model';
import type {
  ALPNS,
  FINGERPRINTS,
  INBOUND_PROTOCOLS,
  NETWORKS,
  OUTBOUND_PROTOCOLS,
  RULE_NETWORKS,
  RULE_PROTOCOLS,
  SNIFF_TARGETS,
  SS_METHODS,
} from '@/services/xray/model';

export type InboundProtocol = (typeof INBOUND_PROTOCOLS)[number];

export type OutboundProtocol = (typeof OUTBOUND_PROTOCOLS)[number];

export type Network = (typeof NETWORKS)[number];

export type Security = 'none' | 'tls' | 'reality';

export type Fingerprint = (typeof FINGERPRINTS)[number];

export type Alpn = (typeof ALPNS)[number];

export type Flow = '' | 'xtls-rprx-vision' | 'xtls-rprx-vision-udp443';

export type SsMethod = (typeof SS_METHODS)[number];

export type XhttpMode = 'auto' | 'packet-up' | 'stream-up' | 'stream-one';

export type SniffTarget = (typeof SNIFF_TARGETS)[number];

export type DomainStrategy = 'AsIs' | 'UseIP' | 'UseIPv4' | 'UseIPv6' | 'UseIPv4v6' | 'UseIPv6v4';

export type Transport = { network: Network; path: string; host: string; serviceName: string; mode: XhttpMode };

export type TlsSettings = {
  serverName: string;
  alpn: Alpn[];
  certFile: string;
  keyFile: string;
  fingerprint: Fingerprint | '';
  allowInsecure: boolean;
};

export type RealityServer = {
  requireMlkem: boolean;
  target: string;
  serverNames: string[];
  privateKey: string;
  publicKey: string;
  shortIds: string[];
  fingerprint: Fingerprint;
  spiderX: string;
};

export type RealityClient = {
  serverName: string;
  publicKey: string;
  shortId: string;
  fingerprint: Fingerprint;
  spiderX: string;
};

export type Sniffing = { enabled: boolean; destOverride: SniffTarget[]; routeOnly: boolean };

/** 客户端凭据：VLESS / VMess 为 UUID，Trojan 为密码，Hysteria2 为 auth。 */
export type InboundClient = { key: string; secret: string; email: string; flow: Flow; enable: boolean };

export type Account = { key: string; user: string; pass: string };

export type XrayInbound = {
  id: string;
  forbidDirectUse?: boolean;
  routeGeneration?: number;
  ipFilter?: IPFilter;
  tag: string;
  remark: string;
  enable: boolean;
  listen: string;
  port: number | null;
  protocol: InboundProtocol;
  clients: InboundClient[];
  flow: Flow;
  ss: { method: SsMethod; password: string; network: 'tcp' | 'udp' | 'tcp,udp' };
  accounts: Account[];
  udp: boolean;
  transport: Transport;
  security: Security;
  tls: TlsSettings;
  reality: RealityServer;
  sniffing: Sniffing;
};

export type XrayOutbound = {
  target?: ResourceTarget | null;
  warp?: string | null;
  id: string;
  tag: string;
  remark: string;
  enabled: boolean;
  protocol: OutboundProtocol;
  address: string;
  port: number | null;
  /** UUID / 密码 / auth，按协议解释 */
  secret: string;
  username: string;
  method: SsMethod;
  flow: Flow;
  transport: Transport;
  security: Security;
  tls: TlsSettings;
  reality: RealityClient;
  mux: { enabled: boolean; concurrency: number | null };
  domainStrategy: DomainStrategy;
  sendThrough: string;
};

export type ResourceTarget = {
  kind: 'inbound' | 'external';
  clientId: string | null;
  resourceId: string;
};

export type ForwardNetwork = 'tcp' | 'udp' | 'tcp,udp';

export type ForwardTargetType = 'inbound' | 'custom';

export type PortForward = {
  id: string;
  remark: string;
  enable: boolean;
  listen: string;
  port: number | null;
  network: ForwardNetwork;
  targetType: ForwardTargetType;
  targetInbound: ResourceTarget | null;
  targetAddress: string;
  targetPort: number | null;
};

export type RoutingRule = {
  userIds?: string[];
  outboundTarget?: ResourceTarget | null;
  id: string;
  name: string;
  enabled: boolean;
  domains: string[];
  ips: string[];
  ports: string;
  sourceIps: string[];
  networks: (typeof RULE_NETWORKS)[number][];
  protocols: (typeof RULE_PROTOCOLS)[number][];
  inboundTags: string[];
  outboundTag: string;
};

export type XraySettings = {
  routingStrategy: 'AsIs' | 'IPIfNonMatch' | 'IPOnDemand';
  freedomStrategy:
    | ''
    | 'AsIs'
    | 'UseIP'
    | 'UseIPv4'
    | 'UseIPv6'
    | 'UseIPv4v6'
    | 'UseIPv6v4'
    | 'ForceIP'
    | 'ForceIPv4'
    | 'ForceIPv6'
    | 'ForceIPv4v6'
    | 'ForceIPv6v4';
  logLevel: 'debug' | 'info' | 'warning' | 'error' | 'none';
  accessLog: boolean;
  maskAddress: '' | 'quarter' | 'half' | 'full';
  dnsLog: boolean;
  dnsStrategy: 'UseIP' | 'UseIPv4' | 'UseIPv6' | 'UseSystem';
  /** JSON 数组 */
  dnsServers: string;
  /** JSON 对象 */
  dnsHosts: string;
  dnsDisableCache: boolean;
  dnsDisableFallback: boolean;
  statsInbound: boolean;
  statsUser: boolean;
  connIdle: number | null;
  bufferSize: number | null;
  /** 新建入站时默认启用嗅探 */
  sniffingDefault: boolean;
  defaultOutbound: string;
  blockTorrent: boolean;
  blockedIps: string[];
  blockedDomains: string[];
  directIps: string[];
  directDomains: string[];
  observatory: { enabled: boolean; selector: string[]; probeUrl: string; probeInterval: string; concurrency: boolean };
  /** 补充未管理字段的 JSON 对象 */
  advancedJson: string;
};

export type XrayConfig = {
  inbounds: XrayInbound[];
  forwards: PortForward[];
  outbounds: XrayOutbound[];
  rules: RoutingRule[];
  settings: XraySettings;
};

export type FieldError = { field: string; message: string };

/** 新建及手动重置的 Xray 配置默认值：编辑器保存前的初始值。 */
export const defaultSettings: XraySettings = {
  routingStrategy: 'IPIfNonMatch',
  freedomStrategy: '',
  logLevel: 'warning',
  accessLog: false,
  maskAddress: '',
  dnsLog: false,
  dnsStrategy: 'UseIP',
  dnsServers: '[\n  "localhost",\n  "https+local://1.1.1.1/dns-query"\n]',
  dnsHosts: '{}',
  dnsDisableCache: false,
  dnsDisableFallback: false,
  statsInbound: true,
  statsUser: false,
  connIdle: 300,
  bufferSize: 0,
  sniffingDefault: true,
  defaultOutbound: '',
  blockTorrent: true,
  blockedIps: ['geoip:private'],
  blockedDomains: [],
  directIps: [],
  directDomains: [],
  observatory: {
    enabled: false,
    selector: [],
    probeUrl: 'https://www.google.com/generate_204',
    probeInterval: '1m',
    concurrency: true,
  },
  advancedJson: '{}',
};

export const defaultTransport = (patch: Partial<XrayInbound['transport']> = {}): XrayInbound['transport'] => ({
  network: 'tcp',
  path: '',
  host: '',
  serviceName: '',
  mode: 'auto',
  ...patch,
});

export function outboundDefaults(
  patch: Partial<XrayOutbound> & Pick<XrayOutbound, 'id' | 'tag' | 'protocol'>,
): XrayOutbound {
  return {
    remark: '',
    enabled: true,
    address: '',
    port: 443,
    secret: '',
    username: '',
    method: '2022-blake3-aes-128-gcm',
    flow: '',
    transport: defaultTransport(),
    security: 'none',
    tls: { serverName: '', alpn: [], certFile: '', keyFile: '', fingerprint: 'chrome', allowInsecure: false },
    reality: { serverName: '', publicKey: '', shortId: '', fingerprint: 'chrome', spiderX: '/' },
    mux: { enabled: false, concurrency: 8 },
    domainStrategy: 'AsIs',
    sendThrough: '',
    ...patch,
  };
}

/** 内置 direct / block 出站。 */
export const baseOutbounds = (): XrayOutbound[] => [
  outboundDefaults({
    id: 'out-direct',
    tag: 'direct',
    protocol: 'freedom',
    domainStrategy: 'UseIPv4v6',
    remark: '直连',
  }),
  outboundDefaults({ id: 'out-block', tag: 'block', protocol: 'blackhole', remark: '阻断' }),
];

/** 新登记的服务器：仅 direct / block 出站与内置阻断规则，入站为空。 */
export const defaultXrayConfig = (): XrayConfig => ({
  inbounds: [],
  forwards: [],
  outbounds: baseOutbounds(),
  rules: [],
  settings: defaultSettings,
});
