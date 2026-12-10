import type { Dto } from '@/apis/dto';
import { requestClient } from '@/utils/request';

export type RecordBase = { id: string; created_at: string; updated_at: string };

export type Task = RecordBase & {
  kind: string;
  source: string;
  status: 'pending' | 'running' | 'succeeded' | 'failed' | 'interrupted';
  actor_id: string | null;
  log_id: string | null;
  schedule_id: string | null;
  parent_id: string | null;
  payload: Record<string, unknown>;
  result: Record<string, unknown>;
  error_code: string | null;
  error_message: string | null;
  started_at: string | null;
  finished_at: string | null;
};

export type Notification = RecordBase & {
  title: string;
  body: string;
  channel: 'site' | 'bark';
  level: string;
  read_at: string | null;
  sent_at: string | null;
  delivery_status: string;
  delivery_reason: string | null;
  suppressed_reason: string | null;
  task_id: string | null;
};

export function listRecordsApi<T>(
  path: string,
  page: number,
  signal?: AbortSignal,
  filters: Record<string, string> = {},
) {
  return requestClient.get<{ items: T[]; total: number }>(
    path,
    {
      page,
      size: 50,
      ...Object.fromEntries(Object.entries(filters).filter(([, v]) => v)),
    },
    { signal },
  );
}

export type SystemIssue = Dto<'SystemIssue'>;

/** 顶栏通知收件箱；复用前端收窄后的 Task 状态联合类型（后端 TaskRecord.status 为宽 string）。 */
export type NotificationInbox = {
  task_errors: Task[];
  active_tasks: Task[];
  issues: SystemIssue[];
};

export function getNotificationInboxApi(signal?: AbortSignal) {
  return requestClient.get<NotificationInbox>('/notifications/inbox', undefined, { signal });
}

export function getTaskApi(id: string, signal?: AbortSignal) {
  return requestClient.get<Task>(`/tasks/${id}`, undefined, { signal });
}

export function retryTaskApi(id: string) {
  return requestClient.post<{ task_id: string }>(`/tasks/${id}/retry`);
}

export function cancelTaskApi(id: string) {
  return requestClient.post<Task>(`/tasks/${id}/cancel`);
}

/** 审计记录（`logs` 表），字段与主控 `GET /logs` 一致。 */
export type AuditEvent = Dto<'LogRecord'>;

/** 查询条件；空字符串表示不筛选。`actor` 匹配操作人名称或账号 ID，时间为 ISO 字符串。 */
export type AuditFilters = {
  action: string;
  status: string;
  actor: string;
  resource: string;
  start: string;
  end: string;
};

export const AUDIT_PAGE_SIZE = 50;

export function listAuditRecordsApi(filters: AuditFilters, page: number, signal?: AbortSignal) {
  return requestClient.get<{ items: AuditEvent[]; total: number; page: number; size: number }>(
    '/logs',
    { ...Object.fromEntries(Object.entries(filters).filter(([, value]) => value)), page, size: AUDIT_PAGE_SIZE },
    { signal },
  );
}
