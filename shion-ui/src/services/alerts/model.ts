import type { RecordBase } from '@/apis/infrastructure';

/** 告警规则、事件与通知模板的数据模型。 */
/** 触发 / 恢复通知的标题与正文模板，单项留空使用默认模板。 */
export type AlertTemplates = Partial<
  Record<'trigger_title' | 'trigger_body' | 'recovery_title' | 'recovery_body', string>
>;

export type AlertTemplateMetadata = { defaults: AlertTemplates; variables: Record<string, string> };

export type Rule = RecordBase & {
  name: string;
  revision: string | null;
  enabled: boolean;
  metric: string;
  client_ids: string[];
  operator: 'gt' | 'lt';
  threshold: string;
  duration: number;
  recovery: number;
  notification_templates: AlertTemplates | null;
  evaluation_status?: string;
  active_count?: number;
};

export type AlertDelivery = {
  status: 'pending' | 'running' | 'sent' | 'failed' | 'interrupted' | 'suppressed' | 'unknown' | 'not_applicable';
  reason: string | null;
  task_id: string | null;
  sent_at: string | null;
};

export type AlertEvent = RecordBase & {
  recovery_value: string | null;
  evaluation_status: string | null;
  trigger_delivery: AlertDelivery;
  recovery_delivery: AlertDelivery;
  rule_name: string;
  client_name: string;
  metric: string;
  dimension: string;
  rule_id?: string;
  client_id?: string;
  value: string;
  condition: string;
  status: string;
  closed_at: string | null;
};

export type MetricCatalog = Record<string, string>;

/** 进行中告警一次最多取 100 条（接口单页上限）。 */
export const FIRING_LIMIT = 100;
