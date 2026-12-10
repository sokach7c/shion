import type { Dto } from '@/apis/dto';
import { requestClient } from '@/utils/request';

export type SharedFileSummary = Dto<'SharedFileSummary'>;
export type SharedFileDetail = Dto<'SharedFileDetail'>;
export type SharedFileFormat = SharedFileSummary['format'];
export type SharedFileCreate = Dto<'SharedFileCreate'>;
export type SharedFileUpdate = Dto<'SharedFileUpdate'>;
export type SharedDirectoryResult = Dto<'SharedDirectoryResult'>;

export function listSharedFilesApi(signal?: AbortSignal) {
  return requestClient.get<SharedFileSummary[]>('/shared-files', undefined, { signal });
}

export function getSharedFileApi(id: string, signal?: AbortSignal) {
  return requestClient.get<SharedFileDetail>(`/shared-files/${encodeURIComponent(id)}`, undefined, { signal });
}

export function createSharedFileApi(payload: SharedFileCreate) {
  return requestClient.post<SharedFileDetail>('/shared-files', payload);
}

export function updateSharedFileApi(id: string, payload: SharedFileUpdate) {
  return requestClient.patch<SharedFileDetail>(`/shared-files/${encodeURIComponent(id)}`, payload);
}

export function setSharedDirectoryVisibilityApi(prefix: string, enabled: boolean) {
  return requestClient.patch<SharedDirectoryResult>('/shared-files/directory', { prefix, enabled });
}

export function deleteSharedFileApi(id: string) {
  return requestClient.del<null>(`/shared-files/${encodeURIComponent(id)}`);
}
