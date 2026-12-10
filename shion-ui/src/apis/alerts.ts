import type { AlertEvent, AlertTemplateMetadata, AlertTemplates, MetricCatalog, Rule } from '@/services/alerts/model';
import { requestClient } from '@/utils/request';

export type Page<T> = { items: T[]; total: number };

export type AlertRuleBody = Omit<Rule, 'id' | 'created_at' | 'updated_at' | 'active_count' | 'evaluation_status'>;

export type AlertEventFilters = { page: number; size: number; status?: string; client_id?: string };

/** 告警规则、事件与通知模板（管理员）。 */
export function getAlertMetricsApi(signal?: AbortSignal) {
  return requestClient.get<MetricCatalog>('/alerts/metrics', undefined, { signal });
}

export function listAlertRulesApi(signal?: AbortSignal) {
  return requestClient.get<Page<Rule>>('/alerts/rules', { page: 1, size: 100 }, { signal });
}

export function createAlertRuleApi(body: AlertRuleBody) {
  return requestClient.post('/alerts/rules', body);
}

export function updateAlertRuleApi(id: string, body: AlertRuleBody) {
  return requestClient.put(`/alerts/rules/${id}`, body);
}

export function deleteAlertRuleApi(id: string, revision: string) {
  return requestClient.del(`/alerts/rules/${id}`, undefined, { params: { revision } });
}

export function listAlertEventsApi(filters: AlertEventFilters, signal?: AbortSignal) {
  return requestClient.get<Page<AlertEvent>>('/alerts/events', filters, { signal });
}

export function getAlertTemplatesApi(signal?: AbortSignal) {
  return requestClient.get<AlertTemplateMetadata>('/alerts/templates', undefined, { signal });
}

export function previewAlertTemplatesApi(templates: AlertTemplates, phase: 'trigger' | 'recovery') {
  return requestClient.post<{ title: string; body: string }>('/alerts/templates/preview', { templates, phase });
}

export function getAlertEventApi(id: string, signal?: AbortSignal) {
  return requestClient.get<AlertEvent>(`/alerts/events/${id}`, undefined, { signal });
}
