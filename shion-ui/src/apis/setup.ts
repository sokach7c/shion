import type { AuthSession } from '@/apis/auth';
import type { Dto } from '@/apis/dto';
import { withAuthLock } from '@/utils/auth';
import { requestClient } from '@/utils/request';

export type SetupStatus = Dto<'SetupStatus'>;
export type SetupInitializeRequest = Dto<'SetupInitializeRequest'>;
export type RestoreResult = Dto<'RestoreResult'>;

export function getSetupStatusApi(signal?: AbortSignal) {
  return requestClient.get<SetupStatus>('/setup/status', undefined, { signal, skipSessionContext: true });
}

export function initializeSetupApi(data: SetupInitializeRequest) {
  return withAuthLock(() => requestClient.post<AuthSession>('/setup/initialize', data, { skipSessionContext: true }));
}

export function restoreBackupApi(
  file: File,
  options: { setupToken: string; passphrase: string; publicUrl?: string; onProgress?: (percent: number) => void },
) {
  return withAuthLock(() =>
    requestClient.post<RestoreResult>('/setup/restore', file, {
      params: options.publicUrl ? { public_url: options.publicUrl } : undefined,
      skipSessionContext: true,
      timeout: 360_000,
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-Shion-Setup-Token': options.setupToken,
        'X-Shion-Backup-Passphrase': encodeURIComponent(options.passphrase),
      },
      onUploadProgress: (event) => {
        if (!options.onProgress) return;
        const total = event.total || file.size;
        if (total > 0) options.onProgress(Math.min(100, Math.round((event.loaded / total) * 100)));
      },
    }),
  );
}
