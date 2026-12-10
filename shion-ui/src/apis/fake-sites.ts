import type { Dto } from '@/apis/dto';
import { requestClient } from '@/utils/request';

export type FakeSite = {
  id: string;
  name: string;
  category: string;
  cover: string;
  dir: string;
  description: string;
  has_cover: boolean;
  revision: string;
};
export type FakeSiteRepoSettings = Dto<'FakeSiteRepoSettings'>;
export type FakeSiteRepoStatus = Dto<'FakeSiteRepoStatus'>;
export type FakeSiteAccess = {
  address?: string | null;
  port?: number | null;
  https?: boolean;
  domain?: string;
  https_address?: string | null;
  https_port?: number | null;
  certificate_id?: string | null;
  auto_update?: boolean;
  version_id?: string | null;
  fingerprint?: string | null;
  certificate_name?: string | null;
  expires_at?: string | null;
  untrusted?: boolean;
};
export type FakeSiteReport = {
  site_name?: string | null;
  applied_digest?: string | null;
  status: string;
  address?: string | null;
  port?: number | null;
  enabled?: boolean | null;
  running?: boolean | null;
  digest?: string | null;
  error_code?: string | null;
  access?: FakeSiteAccess;
  https_running?: boolean | null;
};
export type ClientFakeSite = {
  id: string;
  pending_site_id: string | null;
  site_id: string | null;
  address: string;
  port: number;
  status: string;
  operation_id?: string | null;
  syncing: boolean;
  result: FakeSiteReport;
  live: FakeSiteReport;
  updated_at: string;
  desired_access: FakeSiteAccess;
  applied_access: FakeSiteAccess;
  certificate_installation?: { status: string; file_status: string; error_code: string | null } | null;
};
export function listFakeSitesApi(signal?: AbortSignal) {
  return requestClient.get<FakeSite[]>('/fake-sites', undefined, { signal });
}
export function getFakeSiteRepoApi(signal?: AbortSignal) {
  return requestClient.get<FakeSiteRepoStatus>('/settings/fake-sites', undefined, { signal });
}
export function updateFakeSiteRepoApi(data: FakeSiteRepoSettings) {
  return requestClient.put<FakeSiteRepoStatus>('/settings/fake-sites', data);
}
export function syncFakeSiteRepoApi() {
  return requestClient.post<{ syncing: boolean; task_id: string }>('/fake-sites/sync');
}
export function getClientFakeSiteApi(id: string, signal?: AbortSignal) {
  return requestClient.get<{ site: ClientFakeSite | null }>(`/clients/${id}/fake-site`, undefined, {
    signal,
  });
}
export function operateFakeSiteApi(
  id: string,
  data: {
    action: 'deploy' | 'configure' | 'start' | 'stop' | 'remove';
    site_id?: string;
    address?: string;
    port?: number;
    https?: boolean;
    domain?: string;
    https_address?: string;
    https_port?: number;
    certificate_id?: string | null;
    auto_update?: boolean;
    expected_updated_at?: string;
  },
) {
  return requestClient.post<{ task_id: string }>(`/clients/${id}/fake-site/operations`, data);
}
export function reconcileFakeSiteApi(id: string) {
  return requestClient.post(`/clients/${id}/fake-site/reconcile`);
}
