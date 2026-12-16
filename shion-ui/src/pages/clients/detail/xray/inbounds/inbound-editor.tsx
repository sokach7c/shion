import {
  Radar01Icon as Radar,
  RadioTowerIcon as RadioTower,
  Settings02Icon as Settings2,
  ShieldCheckIcon as ShieldCheck,
} from '@hugeicons/core-free-icons';
import { useState } from 'react';
import { ChipToggle, SelectMenu } from '@/components/form/controls';
import { NumberInput, SecretInput, TextInput } from '@/components/form/fields';
import { EditorSheet, Row, SettingsCard, SwitchRow } from '@/components/panels/settings';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { SourceFilterField } from '@/features/subscription/source-ip-fields';
import { cn } from '@/lib/utils';
import { ServerSecurityCard, TransportCard } from '@/pages/clients/detail/xray/stream-fields';
import { cleanFilter, disabledFilter } from '@/services/plans/model';
import { generateShadowsocks2022Password, randomInteger } from '@/services/xray/keys';
import {
  createInbound,
  hasTransport,
  INBOUND_PROTOCOLS,
  protocolHints,
  protocolLabels,
  SNIFF_TARGETS,
  SS_METHODS,
  securitiesFor,
  supportsFlow,
  userAuthorizedInbound,
  validateInbound,
  withAutomaticNames,
} from '@/services/xray/model';
import { syncFor } from '@/services/xray/store';
import type { Flow, PortForward, SsMethod, XrayInbound } from '@/services/xray/types';

export function ssPassword(method: SsMethod) {
  return method.startsWith('2022-') ? generateShadowsocks2022Password(method) : '';
}

/** 新建或编辑入站。 */
export function InboundEditor({
  serverId,
  serverName,
  serverCountry,
  serverProvider,
  initial,
  others,
  forwards = [],
  sniffDefault,
  onClose,
  onSave,
}: {
  serverId: string;
  serverName?: string;
  serverCountry?: string;
  serverProvider?: string;
  initial: XrayInbound | null;
  others: XrayInbound[];
  forwards?: PortForward[];
  sniffDefault: boolean;
  onClose: () => void;
  onSave: (inbound: XrayInbound, created: boolean, base: number) => Promise<void>;
}) {
  const [base] = useState(() => syncFor(serverId).desired);
  const created = initial === null;
  const nameContext = { country: serverCountry, provider: serverProvider, name: serverName };
  const [draft, setDraft] = useState<XrayInbound>(() =>
    initial ? userAuthorizedInbound(initial) : createInbound('vless', others, sniffDefault, nameContext),
  );
  const [error, setError] = useState<{ field: string; message: string } | null>(null);
  const set = (patch: Partial<XrayInbound>) => {
    setDraft((current) =>
      created
        ? withAutomaticNames(current, { ...current, ...patch }, others, 'in', nameContext)
        : { ...current, ...patch },
    );
    setError(null);
  };
  const { protocol } = draft;
  const securities = securitiesFor(protocol, draft.transport.network);
  const flow = supportsFlow(protocol, draft.transport.network, draft.security);
  const fieldError = (field: string) => (error?.field === field ? error.message : null);

  async function submit() {
    // 传输或安全层变化后清理不再适用的流控
    const next: XrayInbound = {
      ...draft,
      flow: flow ? draft.flow : '',
      ipFilter: cleanFilter(draft.ipFilter ?? disabledFilter),
    };
    const invalid = validateInbound(next, others, forwards);
    if (invalid) return setError(invalid);
    await onSave(next, created, base);
  }

  return (
    <EditorSheet
      draft={draft}
      open
      onOpenChange={(open) => !open && onClose()}
      title={created ? '新建入站' : `编辑入站 ${initial.tag}`}
      description={protocolHints[protocol]}
      icon={RadioTower}
      error={error?.message}
      submitLabel={created ? '创建入站' : '保存入站'}
      onSubmit={submit}
    >
      {created && (
        <fieldset className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
          <legend className="mb-2 text-12 font-medium text-fg-3">协议</legend>
          {INBOUND_PROTOCOLS.map((item) => (
            <button
              key={item}
              type="button"
              aria-pressed={protocol === item}
              onClick={() => {
                setDraft(
                  withAutomaticNames(
                    draft,
                    {
                      ...createInbound(item, others, sniffDefault, nameContext),
                      port: draft.port,
                      tag: draft.tag,
                      remark: draft.remark,
                      forbidDirectUse: draft.forbidDirectUse,
                      ipFilter: draft.ipFilter,
                    },
                    others,
                    'in',
                    nameContext,
                  ),
                );
                setError(null);
              }}
              className={cn(
                'flex h-12 flex-col items-start justify-center rounded-card bg-raised px-3 text-left transition-shadow outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]',
                protocol === item
                  ? 'shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--accent)_60%,transparent),0_0_0_3px_var(--accent-soft)]'
                  : 'shadow-[inset_0_0_0_1px_var(--line)] hover:shadow-[inset_0_0_0_1px_var(--line-strong)]',
              )}
            >
              <span className="text-13 font-medium">{protocolLabels[item]}</span>
              <span className="text-11 text-fg-3">
                {item === 'vless' ? '推荐' : hasTransport(item) ? '多传输' : item === 'hysteria' ? 'QUIC' : '基础'}
              </span>
            </button>
          ))}
        </fieldset>
      )}

      <SettingsCard
        title="基本"
        icon={Settings2}
        aside={<Switch aria-label="启用入站" checked={draft.enable} onChange={(value) => set({ enable: value })} />}
      >
        <Row label="备注" hint="显示在分享链接与客户端中。">
          <TextInput
            value={draft.remark}
            onChange={(event) => set({ remark: event.target.value })}
            placeholder="可选"
            aria-label="备注"
          />
        </Row>
        <Row label="标签" hint="路由规则通过标签引用入站。" error={fieldError('tag')}>
          <TextInput
            mono
            value={draft.tag}
            onChange={(event) => set({ tag: event.target.value.trim() })}
            aria-label="标签"
            aria-invalid={Boolean(fieldError('tag')) || undefined}
          />
        </Row>
        <Row label="监听地址" hint="留空监听全部地址；127.0.0.1 仅本机可用。">
          <TextInput
            mono
            value={draft.listen}
            onChange={(event) => set({ listen: event.target.value.trim() })}
            placeholder="0.0.0.0"
            aria-label="监听地址"
          />
        </Row>
        <Row label="端口" error={fieldError('port')}>
          <div className="flex items-center gap-1">
            <NumberInput
              value={draft.port}
              placeholder="请输入端口"
              onChange={(value) => set({ port: value })}
              aria-label="端口"
              aria-invalid={Boolean(fieldError('port')) || undefined}
            />
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                const used = new Set([
                  ...others.filter((item) => item.id !== draft.id).map((item) => item.port),
                  ...forwards.map((item) => item.port),
                ]);
                const start = randomInteger(20_001, 65_535);
                for (let offset = 0; offset < 45_535; offset += 1) {
                  const port = 20_001 + ((start - 20_001 + offset) % 45_535);
                  if (!used.has(port)) {
                    set({ port });
                    return;
                  }
                }
                setError({ field: 'port', message: '当前配置中没有可用的高位端口。' });
              }}
            >
              随机
            </Button>
          </div>
        </Row>
        {protocol === 'vless' && (
          <Row
            label="流控"
            hint={
              flow
                ? '全部套餐用户继承此选项；Vision UDP443 允许客户端转发 UDP 443。保存并发布后生效。'
                : 'Vision 需要 TCP 传输及 TLS 或 REALITY 安全层。'
            }
            error={fieldError('flow')}
          >
            <SelectMenu
              value={flow ? draft.flow || 'none' : 'none'}
              onChange={(value) => set({ flow: value === 'none' ? '' : (value as Flow) })}
              options={
                flow
                  ? [
                      { value: 'none', label: '无流控' },
                      { value: 'xtls-rprx-vision', label: 'Vision' },
                      { value: 'xtls-rprx-vision-udp443', label: 'Vision UDP443' },
                    ]
                  : [{ value: 'none', label: '无流控' }]
              }
              ariaLabel="入站流控"
            />
          </Row>
        )}
        <SwitchRow
          label="禁止直接使用"
          hint="开启后仅供节点间出站或路由引用，无法加入套餐或向用户导出直连节点。"
          checked={draft.forbidDirectUse ?? false}
          onCheckedChange={(forbidDirectUse) => set({ forbidDirectUse })}
        />
      </SettingsCard>

      {protocol === 'shadowsocks' && (
        <SettingsCard
          title="加密"
          icon={Settings2}
          description="用户凭据由套餐授权生成。2022 系列另需对应长度的服务端主密钥。"
        >
          <Row label="加密方式">
            <SelectMenu
              value={draft.ss.method}
              onChange={(value) =>
                set({ ss: { ...draft.ss, method: value as SsMethod, password: ssPassword(value as SsMethod) } })
              }
              options={SS_METHODS.map((value) => ({ value, label: value }))}
              ariaLabel="加密方式"
              className="h-8 w-full"
            />
          </Row>
          {draft.ss.method.startsWith('2022-') && (
            <Row label="服务端主密钥" error={fieldError('ss')}>
              <SecretInput
                label="SS2022 服务端主密钥"
                value={draft.ss.password}
                onChange={(value) => set({ ss: { ...draft.ss, password: value } })}
                onGenerate={() => set({ ss: { ...draft.ss, password: ssPassword(draft.ss.method) } })}
              />
            </Row>
          )}

          <Row label="网络">
            <SelectMenu
              value={draft.ss.network}
              onChange={(value) => set({ ss: { ...draft.ss, network: value as XrayInbound['ss']['network'] } })}
              options={[
                { value: 'tcp,udp', label: 'TCP + UDP' },
                { value: 'tcp', label: '仅 TCP' },
                { value: 'udp', label: '仅 UDP' },
              ]}
              ariaLabel="网络"
              className="h-8 w-full"
            />
          </Row>
        </SettingsCard>
      )}

      {protocol === 'mixed' && (
        <SwitchRow
          label="UDP 转发"
          hint="SOCKS5 UDP ASSOCIATE，使用套餐用户认证。"
          checked={draft.udp}
          onCheckedChange={(udp) => set({ udp })}
        />
      )}

      {hasTransport(protocol) && (
        <TransportCard
          transport={draft.transport}
          error={fieldError('transport')}
          onChange={(transport) => {
            const allowed = securitiesFor(protocol, transport.network);
            set({ transport, security: allowed.includes(draft.security) ? draft.security : allowed[0] });
          }}
        />
      )}

      {(hasTransport(protocol) || protocol === 'hysteria') && (
        <ServerSecurityCard
          security={draft.security}
          options={securities}
          tls={draft.tls}
          reality={draft.reality}
          error={fieldError('security')}
          tlsOnlyHint={protocol === 'hysteria' ? 'Hysteria2 基于 QUIC，必须使用 TLS 证书。' : undefined}
          onChange={(patch) => set(patch)}
        />
      )}

      <SettingsCard
        title="来源 IP 名单"
        icon={ShieldCheck}
        description="入站连接时按真实来源 IP 校验，先于用户 IP 限额和路由规则生效。若套餐或用户也配置了来源名单，连接需同时满足两份名单。"
      >
        <Row
          stacked
          label="可混填 IP、CIDR 和 GeoIP 分类"
          hint="跨节点中转连接也受此限制。经过中转或反向代理时，入站看到的是上游节点或反向代理的 IP。"
        >
          <SourceFilterField
            submitted={error?.field === 'ipFilter'}
            filter={draft.ipFilter ?? disabledFilter}
            onFilter={(ipFilter) => set({ ipFilter: ipFilter ?? disabledFilter })}
          />
        </Row>
      </SettingsCard>

      <SettingsCard
        title="流量嗅探"
        icon={Radar}
        description="识别连接中的域名，供路由规则按域名匹配。"
        aside={
          <Switch
            aria-label="启用嗅探"
            checked={draft.sniffing.enabled}
            onChange={(value) => set({ sniffing: { ...draft.sniffing, enabled: value } })}
          />
        }
      >
        {draft.sniffing.enabled && (
          <>
            <Row label="嗅探类型">
              <fieldset className="flex flex-wrap gap-1.5">
                <legend className="sr-only">嗅探类型</legend>
                {SNIFF_TARGETS.map((target) => (
                  <ChipToggle
                    key={target}
                    pressed={draft.sniffing.destOverride.includes(target)}
                    onPressedChange={(pressed) =>
                      set({
                        sniffing: {
                          ...draft.sniffing,
                          destOverride: pressed
                            ? [...draft.sniffing.destOverride, target]
                            : draft.sniffing.destOverride.filter((item) => item !== target),
                        },
                      })
                    }
                  >
                    {target}
                  </ChipToggle>
                ))}
              </fieldset>
            </Row>
            <SwitchRow
              label="仅用于路由"
              hint="嗅探结果只用于路由匹配，不改写连接目标。"
              checked={draft.sniffing.routeOnly}
              onCheckedChange={(value) => set({ sniffing: { ...draft.sniffing, routeOnly: value } })}
            />
          </>
        )}
      </SettingsCard>
    </EditorSheet>
  );
}
