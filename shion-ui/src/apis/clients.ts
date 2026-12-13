import type { Dto } from '@/apis/dto';
import type { ClientAsset, ClientConfig } from '@/services/clients/model';
import { requestClient } from '@/utils/request';

export type ClientRecord = Dto<'ClientRecord'>;

export type AgentUpgradeInfo = {
  current: string | null;
  latest: string | null;
  available: boolean;
  online: boolean;
  operation: {
    id: string;
    status: string;
    error_message: string | null;
    payload: { version: string };
    result?: { version_confirmation?: { version: string; target_version: string; confirmed_at: string } };
  } | null;
};

export type ClientLogService = 'agent' | 'xray-error' | 'xray-access';

export type ClientLogs = { logs: string; message: string; enabled: boolean; truncated: boolean };

export type ClientLogFile = { name: string; size: number; active: boolean };

export function mapClient(c: ClientRecord): ClientAsset {
  return {
    id: c.id,
    tokenConflict: c.token_conflict
      ? {
          reason: c.token_conflict.reason,
          detectedAt: c.token_conflict.detected_at,
          incomingIp: c.token_conflict.incoming_ip,
          existingIp: c.token_conflict.existing_ip,
          incomingMachineId: c.token_conflict.incoming_machine_id ?? '',
          incomingHostname: c.token_conflict.incoming_hostname ?? '',
          incomingOs: c.token_conflict.incoming_os ?? '',
          count: c.token_conflict.count,
        }
      : null,
    boundMachineId: c.bound_machine_id ?? null,
    isFavorite: c.is_favorite,
    name: c.name,
    domain: c.domain ?? '',
    group: c.group_name,
    notes: c.notes,
    tags: c.tags,
    provider: c.provider,
    routeInfo: c.route_info,
    bandwidthMbps: c.bandwidth_mbps,
    sortOrder: c.sort_order,
    price: {
      amount: c.price_amount,
      currency: c.price_currency,
      cycle: c.billing_cycle,
    },
    purchaseDate: c.purchased_on,
    expiresAt: c.expires_at ?? '',
    autoRenew: c.auto_renew,
    trafficLimitBytes: c.traffic_limit_bytes,
    trafficBlockPercent: c.traffic_block_percent,
    trafficResetDay: c.traffic_reset_day,
    trafficCountMode: c.traffic_count_mode,
    enabled: c.enabled,
    maintenance: c.maintenance,
    connectionMode: c.connection_mode,
    agentAddress: c.agent_address ?? '',
    showIpv6: c.show_ipv6,
    hostname: c.hostname ?? '',
    os: c.os_name ?? '',
    kernel: c.kernel_version ?? '',
    arch: c.arch ?? '',
    cpuModel: c.cpu_model ?? '',
    cores: c.cpu_cores,
    memoryBytes: c.memory_total_bytes,
    diskBytes: c.disk_total_bytes,
    ip: c.ipv4 ?? '',
    ipv6: c.ipv6,
    agentVersion: c.agent_version,
    lastSeenAt: c.last_seen_at,
    infoUpdatedAt: c.info_updated_at,
    createdAt: c.created_at,
    online: c.online,
    status: c.status,
    tint: c.color,
    country: c.country ?? '',
    city: c.city ?? '',
    latitude: c.latitude,
    longitude: c.longitude,
    virt: '',
  };
}
function payload(c: ClientConfig) {
  return {
    name: c.name,
    domain: c.domain || null,
    color: c.tint,
    group_name: c.group,
    notes: c.notes,
    tags: c.tags,
    provider: c.provider,
    route_info: c.routeInfo,
    bandwidth_mbps: c.bandwidthMbps,
    sort_order: c.sortOrder,
    price_amount: c.price.amount,
    price_currency: c.price.currency,
    billing_cycle: c.price.cycle,
    purchased_on: c.purchaseDate,
    expires_at: c.expiresAt || null,
    auto_renew: c.autoRenew,
    traffic_limit_bytes: c.trafficLimitBytes,
    traffic_block_percent: c.trafficBlockPercent,
    traffic_reset_day: c.trafficResetDay,
    traffic_count_mode: c.trafficCountMode,
    enabled: c.enabled,
    maintenance: c.maintenance,
    connection_mode: c.connectionMode,
    agent_address: c.agentAddress || null,
    show_ipv6: c.showIpv6,
  };
}
export async function updateClientFavoriteApi(id: string, isFavorite: boolean) {
  return mapClient(await requestClient.patch<ClientRecord>(`/clients/${id}`, { is_favorite: isFavorite }));
}

export async function listClientsApi(signal?: AbortSignal) {
  return (await requestClient.get<ClientRecord[]>('/clients', undefined, { signal })).map(mapClient);
}

export async function saveClientApi(c: ClientConfig, id?: string) {
  return mapClient(
    await (id
      ? requestClient.put<ClientRecord>(`/clients/${id}`, payload(c))
      : requestClient.post<ClientRecord>('/clients', payload(c))),
  );
}

export function updateClientFlagsApi(
  id: string,
  data: Partial<Pick<ClientConfig, 'enabled' | 'maintenance' | 'autoRenew'>>,
) {
  return requestClient.patch(`/clients/${id}`, {
    enabled: data.enabled,
    maintenance: data.maintenance,
    auto_renew: data.autoRenew,
  });
}

export function deleteClientApi(id: string) {
  return requestClient.del(`/clients/${id}`);
}

export function refreshClientApi(id: string) {
  return requestClient.post(`/clients/${id}/refresh`);
}

export function getClientInstallationApi(id: string, signal?: AbortSignal) {
  return requestClient.post<{ command: string }>(`/clients/${id}/installation`, undefined, { signal });
}

export function getClientUninstallationApi(id: string) {
  return requestClient.post<{ command: string }>(`/clients/${id}/uninstallation`);
}

export function getClientUpgradeInfoApi(id: string, signal?: AbortSignal) {
  return requestClient.get<AgentUpgradeInfo>(`/clients/${id}/agent-upgrade`, undefined, { signal });
}

export function startClientUpgradeApi(id: string, version: string) {
  return requestClient.post<{ task_id: string }>(`/clients/${id}/agent-upgrade`, { version });
}

/** 客户端 Agent / Xray 日志：查询只读，清理受管日志文件进入审计。 */
export function readClientLogApi(id: string, service: ClientLogService, lines: number, signal?: AbortSignal) {
  return requestClient.get<ClientLogs>(`/clients/${id}/logs`, { service, lines }, { signal });
}

export function listClientLogFilesApi(id: string, signal?: AbortSignal) {
  return requestClient.get<{ files: ClientLogFile[] }>(`/clients/${id}/logs/files`, undefined, { signal });
}

export function deleteClientLogFileApi(id: string, name: string) {
  return requestClient.post(`/clients/${id}/logs/files/cleanup`, { action: 'remove', name });
}

export async function rotateClientTokenApi(id: string) {
  return mapClient(await requestClient.post<ClientRecord>(`/clients/${id}/token/rotate`));
}

export async function unbindClientMachineApi(id: string, machineId?: string) {
  return mapClient(
    await requestClient.post<ClientRecord>(
      `/clients/${id}/machine/unbind`,
      machineId ? { machine_id: machineId } : undefined,
    ),
  );
}

export async function clearClientTokenConflictApi(id: string) {
  return mapClient(await requestClient.del<ClientRecord>(`/clients/${id}/token-conflict`));
}
