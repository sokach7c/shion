import type { Cert, CertEvent, CertificateExecution, DnsProvider } from '@/services/certs/model';
import { requestClient } from '@/utils/request';
import type { Dto } from './dto';

export type CertificateData = { certs: Cert[]; providers: DnsProvider[]; events: CertEvent[] };

export function retryCertificateCommandApi(id: string, execution: string) {
  return requestClient.post(`/certificates/${id}/executions/${execution}/retry-command`);
}

export function listCertificatesApi(signal?: AbortSignal) {
  return requestClient
    .get<Omit<CertificateData, 'events'> & { events: (Omit<CertEvent, 'detail'> & { detail?: string | null })[] }>(
      '/certificates',
      undefined,
      { signal },
    )
    .then((data) => ({
      ...data,
      events: data.events.map((event) => ({ ...event, detail: event.detail ?? undefined })),
    }));
}

export function createLocalCertificateApi(body: Dto<'CreateSelfSigned'>) {
  return requestClient.post<{ id: string }>('/certificates/self-signed', body);
}

export function updateLocalCertificateApi(id: string, body: Dto<'SelfSigned'>) {
  return requestClient.put(`/certificates/${id}/self-signed`, body);
}

export function createAcmeCertificateApi(body: Dto<'CreateAcme'>) {
  return requestClient.post<{ id: string }>('/certificates/acme', body);
}

export function uploadCertificateApi(body: Dto<'Manual'>) {
  return requestClient.post<{ id: string }>('/certificates/manual', body);
}

export function updateCertificateApi(id: string, body: Dto<'Acme'>) {
  return requestClient.put(`/certificates/${id}`, body);
}

export function updateCertificateFlagsApi(id: string, body: Dto<'Flags'>) {
  return requestClient.patch(`/certificates/${id}`, body);
}

export function replaceCertificateApi(id: string, body: Dto<'Material'>) {
  return requestClient.put(`/certificates/${id}/material`, body);
}

export function updateCertificateDeploymentsApi(id: string, body: Dto<'Deployments'>) {
  return requestClient.put(`/certificates/${id}/deployments`, body);
}

export function issueCertificateApi(id: string) {
  return requestClient.post(`/certificates/${id}/issue`);
}

export function deployCertificateApi(id: string, target_ids?: string[]) {
  return requestClient.post(`/certificates/${id}/deploy`, { target_ids });
}

export function getCertificateHistoryApi(id: string, offset: number, signal?: AbortSignal) {
  return requestClient.get<{
    items: (CertificateExecution & { client_id: string; target_id: string })[];
    has_more: boolean;
  }>(`/certificates/${id}/executions`, { offset }, { signal });
}

export function reconcileCertificateApi(id: string, execution: string) {
  return requestClient.post(`/certificates/${id}/executions/${execution}/reconcile`);
}

export function deleteCertificateApi(id: string) {
  return requestClient.del(`/certificates/${id}`);
}

export function saveCertificateProviderApi(id: string | null, body: Dto<'Provider'>) {
  return id
    ? requestClient.put(`/certificates/providers/${id}`, body)
    : requestClient.post('/certificates/providers', body);
}

export function deleteCertificateProviderApi(id: string) {
  return requestClient.del(`/certificates/providers/${id}`);
}
export function downloadCertificateApi(id: string, kind: 'bundle' | 'fullchain' | 'private-key' = 'bundle') {
  return requestClient.download(`/certificates/${id}/download/${kind}`);
}
