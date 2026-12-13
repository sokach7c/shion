import type { Dto } from '@/apis/dto';
import { requestClient } from '@/utils/request';

/** 内置 GitHub 资源 CDN 加速设置（`/settings/cdn`）。 */
export type CdnSettings = Dto<'CdnSettings'>;
export type CdnSettingsView = Dto<'CdnSettingsView'>;

/** GEO 数据库自动同步设置（`/settings/geodata`）；下载地址已内置。 */
export type GeoSettings = Dto<'GeoSettings'>;

export type GeoKind = 'geoip' | 'geosite' | 'geoip_city';

export type GeoCatalogue = Dto<'GeoCatalogue'>;

/** S3 兼容对象存储设置；访问凭据只写不读，只回传是否已配置。 */
export type StorageSettings = Dto<'StoragePublic'>;

export type StorageUpdate = Omit<StorageSettings, 'access_key_configured' | 'secret_key_configured' | 'configured'> & {
  /** 留空（不传）表示保持原值 */
  access_key_id?: string;
  secret_access_key?: string;
  clear_access_key?: boolean;
  clear_secret_key?: boolean;
};

/**
 * 仪表盘全球流量起点位置（`/geodata/location`）：
 * source=probe：按系统设置中的三网目标省份定位；source=default：未配置三网目标，默认上海。
 */
export type ClientLocation = Dto<'GeoLocation'>;

export type UserSubscriptionSettings = {
  template: string;
  templates: string[];
  link_minutes: number;
  node_name_template: string;
  node_name_default_template: string;
  node_name_variables: Record<string, string>;
};

export type NodeNamePreview = {
  examples: { source: string; entry: string; names: string[] }[];
  warnings: string[];
};

export type NotificationPolicy = {
  notifications_enabled: boolean;
  alert_notifications_enabled: boolean;
  offline_notifications_enabled: boolean;
  task_notifications_enabled: boolean;
};
export type NotificationSettings = Dto<'NotificationSettings'>;

export type NotificationSettingsUpdate = Dto<'NotificationSettingsUpdate'>;

export type XrayAuthorizationSettings = { offline_tolerance_seconds: number };
type XrayLeaseSettings = Dto<'LeaseSettings'>;

export type Backup = Dto<'BackupView'>;

export type AccessDraft = {
  public_url: string;
  https_enabled: boolean;
  certificate_id: string | null;
  subscription_enabled: boolean;
  subscription_url: string;
  subscription_certificate_id: string | null;
  revision: string;
};
export type AccessStatus = AccessDraft & {
  port: number;
  route_prefix: string;
  /** 独立订阅域名的隔离风险提示（证书互相覆盖、同主域、明文传输）。 */
  warnings: string[];
  status: 'applied' | 'pending' | 'failed' | 'unknown';
  operation_id: string | null;
  target_url: string;
  error: string;
};

export function getCdnSettingsApi(signal?: AbortSignal) {
  return requestClient.get<CdnSettingsView>('/settings/cdn', undefined, { signal });
}

export function updateCdnSettingsApi(data: CdnSettings) {
  return requestClient.put<CdnSettingsView>('/settings/cdn', data);
}

export function getGeoSettingsApi(signal?: AbortSignal) {
  return requestClient.get<GeoSettings>('/settings/geodata', undefined, { signal });
}

export function updateGeoSettingsApi(data: GeoSettings) {
  return requestClient.put<GeoSettings>('/settings/geodata', data);
}

export function getGeoCatalogueApi(signal?: AbortSignal) {
  return requestClient.get<GeoCatalogue>('/geodata/files', undefined, { signal });
}

export function syncGeoDataApi() {
  return requestClient.post<{ syncing: boolean }>('/geodata/sync');
}

export function getClientLocationApi(signal?: AbortSignal) {
  return requestClient.get<ClientLocation>('/geodata/location', undefined, { signal });
}

export function getStorageSettingsApi(signal?: AbortSignal) {
  return requestClient.get<StorageSettings>('/settings/storage', undefined, { signal });
}

export function updateStorageSettingsApi(data: StorageUpdate) {
  return requestClient.put<StorageSettings>('/settings/storage', data);
}

export function getUserSubscriptionSettingsApi(signal?: AbortSignal) {
  return requestClient.get<UserSubscriptionSettings>('/settings/user-subscription', undefined, { signal });
}

export function saveUserSubscriptionSettingsApi(
  data: Pick<UserSubscriptionSettings, 'template' | 'link_minutes' | 'node_name_template'>,
) {
  return requestClient.put<UserSubscriptionSettings>('/settings/user-subscription', data);
}

export function previewSubscriptionNodeNamesApi(nodeNameTemplate: string) {
  return requestClient.post<NodeNamePreview>('/settings/user-subscription/node-name-preview', {
    node_name_template: nodeNameTemplate,
  });
}

export function getNotificationSettingsApi(signal?: AbortSignal) {
  return requestClient.get<NotificationSettings>('/settings/notifications', undefined, { signal });
}

export function saveNotificationSettingsApi(data: NotificationSettingsUpdate) {
  return requestClient.put<NotificationSettings>('/settings/notifications', data);
}

export function testNotificationSettingsApi() {
  return requestClient.post('/settings/notifications/test');
}

export function getXrayAuthorizationSettingsApi(signal?: AbortSignal) {
  return requestClient.get<XrayAuthorizationSettings>('/settings/xray-lease', undefined, { signal });
}

export async function saveXrayAuthorizationSettingsApi(data: XrayAuthorizationSettings) {
  // The original form edits only offline tolerance; preserve the server's maintenance grace and offline action.
  const current = await requestClient.get<XrayLeaseSettings>('/settings/xray-lease');
  return requestClient.put<XrayLeaseSettings>('/settings/xray-lease', {
    offline_tolerance_seconds: data.offline_tolerance_seconds,
    maintenance_grace_seconds: current.maintenance_grace_seconds,
    offline_action: current.offline_action,
  });
}

/** 主控本地备份（.shionbak 加密归档）。 */
export function listBackupsApi(signal?: AbortSignal) {
  return requestClient.get<Backup[]>('/backups', undefined, { signal });
}

export function createBackupApi(data: Dto<'BackupPassword'>) {
  return requestClient.post<Backup>('/backups', data, { timeout: 360_000 });
}

export function downloadBackupApi(id: string) {
  return requestClient.download(`/backups/${id}/download`);
}

export function deleteBackupApi(id: string) {
  return requestClient.del(`/backups/${id}`);
}

export function getAccessSettingsApi(signal?: AbortSignal) {
  return requestClient.get<AccessStatus>('/settings/access', undefined, { signal });
}

export function saveAccessSettingsApi(data: AccessDraft) {
  return requestClient.put<AccessStatus>('/settings/access', data);
}

export type HistorySettings = Dto<'HistorySettings'>;

export function getHistorySettingsApi(signal?: AbortSignal) {
  return requestClient.get<HistorySettings>('/settings/history', undefined, { signal });
}

export function updateHistorySettingsApi(data: HistorySettings) {
  return requestClient.put<HistorySettings>('/settings/history', data);
}

export type SecuritySettings = Dto<'SecuritySettings'>;

export function getSecuritySettingsApi(signal?: AbortSignal) {
  return requestClient.get<SecuritySettings>('/settings/security', undefined, { signal });
}

export function saveSecuritySettingsApi(settings: SecuritySettings) {
  return requestClient.put<SecuritySettings>('/settings/security', settings);
}

export type TurnstileSettings = Dto<'TurnstileSettings'>;

export function getTurnstileSettingsApi(signal?: AbortSignal) {
  return requestClient.get<TurnstileSettings>('/settings/turnstile', undefined, { signal });
}

export function saveTurnstileSettingsApi(
  data: Pick<TurnstileSettings, 'enabled' | 'site_key' | 'revision'> & { secret_key?: string },
) {
  return requestClient.put<TurnstileSettings & { sessions_revoked: boolean }>('/settings/turnstile', data);
}

export type AgentReleaseStatus = Dto<'AgentReleaseStatus'>;

export function getAgentReleaseStatusApi(signal?: AbortSignal) {
  return requestClient.get<AgentReleaseStatus>('/agent-releases', undefined, { signal });
}

export function checkAgentReleasesApi() {
  return requestClient.post<AgentReleaseStatus>('/agent-releases/check');
}

export function saveAgentReleaseSettingsApi(interval_minutes: number) {
  return requestClient.put('/settings/agent-releases', { interval_minutes });
}

/** Clash 订阅源安全设置（`/settings/clash`）。 */
export function getClashSettingsApi(signal?: AbortSignal) {
  return requestClient.get<{ allowUnsafeSubscriptionSources: boolean }>('/settings/clash', undefined, { signal });
}

export function updateClashSettingsApi(allowUnsafeSubscriptionSources: boolean) {
  return requestClient.put<{ allowUnsafeSubscriptionSources: boolean }>('/settings/clash', {
    allowUnsafeSubscriptionSources,
  });
}
