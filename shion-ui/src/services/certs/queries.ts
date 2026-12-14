import { queryOptions, useQuery } from '@tanstack/react-query';
import {
  type CertificateData,
  createAcmeCertificateApi,
  deleteCertificateApi,
  deleteCertificateProviderApi,
  deployCertificateApi,
  downloadCertificateApi,
  issueCertificateApi,
  listCertificatesApi,
  replaceCertificateApi,
  saveCertificateProviderApi,
  updateCertificateApi,
  updateCertificateDeploymentsApi,
  updateCertificateFlagsApi,
  uploadCertificateApi,
} from '@/apis/certificates';
import { toast } from '@/components/ui/toast';
import { queryClient } from '@/lib/query-client';
import type { CertActions } from '@/services/certs/model';
import { queryKeys } from '@/services/query-keys';
import { downloadBlob } from '@/utils/download';
import { errorMessage } from '@/utils/errors';

const empty: CertificateData = { certs: [], providers: [], events: [] };

export const certificatesQuery = queryOptions({
  queryKey: queryKeys.certificates.all,
  queryFn: ({ signal }) => listCertificatesApi(signal),
});

/**
 * 证书、DNS 凭据与事件。`poll` 为毫秒数时仅在有签发 / 续期 / 部署进行中时短轮询；不传则只订阅缓存。
 * 未加载时返回空列表，`query` 提供加载 / 错误状态。
 */
export function useCertificates(poll?: number) {
  const query = useQuery({
    ...certificatesQuery,
    refetchInterval: poll
      ? (q) => {
          const certs = q.state.data?.certs;
          const busy = Boolean(
            certs?.some((cert) => cert.operation !== null || cert.deployments.some((d) => d.last_status === 'pending')),
          );
          return busy ? poll : false;
        }
      : false,
    refetchIntervalInBackground: false,
  });
  return { query, data: query.data ?? empty };
}

const refresh = () => queryClient.invalidateQueries({ queryKey: queryKeys.certificates.all });

/** 证书写操作：调用接口后刷新证书查询缓存（数据只保存在 React Query 中）。 */
export const certActions: CertActions = {
  createAcme: async (payload, issueNow) => {
    if (!payload.dns_provider_id) throw new Error('请选择 DNS 提供商');
    const result = await createAcmeCertificateApi({
      ...payload,
      dns_provider_id: payload.dns_provider_id,
      terms_accepted: true,
      issue_now: issueNow,
    });
    await refresh();
    return result.id;
  },
  uploadManual: async (payload) => {
    const result = await uploadCertificateApi(payload);
    await refresh();
    return result.id;
  },
  update: async (id, patch) => {
    if ('name' in patch) {
      if (!patch.dns_provider_id) throw new Error('请选择 DNS 提供商');
      await updateCertificateApi(id, { ...patch, dns_provider_id: patch.dns_provider_id });
    } else await updateCertificateFlagsApi(id, patch);
    await refresh();
  },
  issue: async (id) => {
    await issueCertificateApi(id);
    await refresh();
  },
  replaceMaterial: async (id, payload) => {
    await replaceCertificateApi(id, { fullchain: payload.fullchain, privateKey: payload.privateKey });
    await refresh();
  },
  saveDeployments: async (id, deployments, auto_deploy) => {
    const targets = deployments.map((target) => ({
      id: /^\d+$/.test(target.id) ? target.id : undefined,
      type: target.type,
      client_id: target.client_id,
      cert_path: target.cert_path,
      private_key_path: target.private_key_path,
      reload: target.reload,
      command: target.command ?? '',
      clear_command: target.clear_command ?? false,
      command_timeout: target.command_timeout ?? 60,
      expected_revision: target.expected_revision,
    }));
    await updateCertificateDeploymentsApi(id, { deployments: targets, auto_deploy });
    await refresh();
  },
  deploy: async (id, targets) => {
    await deployCertificateApi(id, targets);
    await refresh();
  },
  remove: async (id) => {
    await deleteCertificateApi(id);
    await refresh();
  },
  saveProvider: async (id, payload) => {
    await saveCertificateProviderApi(id, {
      token: '',
      access_key_id: '',
      access_key_secret: '',
      secret_id: '',
      secret_key: '',
      api_id: '',
      api_token: '',
      ...payload,
    });
    await refresh();
  },
  removeProvider: async (id) => {
    await deleteCertificateProviderApi(id);
    await refresh();
  },
};

export async function downloadCertificate(id: string, kind: 'bundle' | 'fullchain' | 'private-key' = 'bundle') {
  try {
    const response = await downloadCertificateApi(id, kind);
    downloadBlob(response.data, `certificate-${id}-${kind}.${kind === 'bundle' ? 'zip' : 'pem'}`);
  } catch (error) {
    toast.error(errorMessage(error, '下载失败'));
  }
}
