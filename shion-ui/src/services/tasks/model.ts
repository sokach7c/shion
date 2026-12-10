import type { Task } from '@/apis/infrastructure';
import type { Tint } from '@/constants/tint';

/** Display names for the task kinds registered by the backend handlers. */
export const taskKindLabels: Record<string, string> = {
  'sessions.cleanup': '清理过期会话',
  'notification.bark': 'Bark 通知投递',
  'geodata.sync': '同步 GEO 数据库',
  'geodata.agent-sync': 'Agent GEO 数据更新',
  'certificates.issue': '证书签发',
  'certificates.deploy': '证书部署',
  'certificates.website_update': '网站证书更新',
  'certificates.renew_scan': '证书续期检查',
  'clash.refresh_scan': '配置订阅刷新',
  'agent.releases': 'Agent 版本检查',
  'agent.upgrade': 'Agent 在线更新',
  'agent.master-url': 'Agent 接入地址迁移',
  'xray.control': 'Xray 操作与授权同步',
  'backups.create': '创建加密备份',
  'warp.operation': 'WARP 操作',
  'fake_sites.sync': '同步伪装站点仓库',
  'fake_sites.operation': '伪装网站操作',
};

/** Handlers registered with `retryable=True`; others reject a retry. */
const retryableKinds = new Set(['sessions.cleanup', 'notification.bark', 'geodata.sync']);

export const taskKindLabel = (kind: string) => taskKindLabels[kind] ?? kind;

export const taskStatusMeta: Record<
  Task['status'],
  { label: string; tint: Tint | null; pulse?: boolean; hollow?: boolean }
> = {
  pending: { label: '等待执行', tint: 'amber', hollow: true },
  running: { label: '执行中', tint: 'sky', pulse: true },
  succeeded: { label: '成功', tint: 'teal' },
  failed: { label: '失败', tint: 'rose' },
  interrupted: { label: '已中断', tint: 'amber' },
};

export const taskSourceLabels: Record<string, string> = {
  request: '手动触发',
  schedule: '定时调度',
  system: '系统',
  retry: '重试',
};

export const taskActive = (task: Pick<Task, 'status'>) => task.status === 'pending' || task.status === 'running';

export const canRetryTask = (task: Pick<Task, 'kind' | 'status'>) =>
  retryableKinds.has(task.kind) && (task.status === 'failed' || task.status === 'interrupted');

export const canCancelTask = (task: Pick<Task, 'kind' | 'status' | 'payload'>) =>
  task.status === 'pending' ||
  (task.status === 'running' && task.kind === 'xray.control' && task.payload.action === 'sync');

export const taskLabel = (task: Pick<Task, 'kind' | 'payload'>) => {
  if (task.kind !== 'xray.control') return taskKindLabel(task.kind);
  const labels: Record<string, string> = {
    sync: '强制同步授权',
    start: '启动 Xray',
    stop: '停止 Xray',
    restart: '重启 Xray',
  };
  return labels[String(task.payload.action)] ?? taskKindLabel(task.kind);
};

/** Elapsed time between two instants (or until now), e.g. "1 分 12 秒". */
export function formatDuration(from: string | null, to: string | null, now = Date.now()) {
  if (!from) return '—';
  const ms = Math.max(0, (to ? Date.parse(to) : now) - Date.parse(from));
  if (ms < 1000) return `${ms} 毫秒`;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} 秒`;
  const m = Math.floor(s / 60);
  if (m < 60) return s % 60 ? `${m} 分 ${s % 60} 秒` : `${m} 分钟`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h} 小时 ${m % 60} 分` : `${h} 小时`;
}

/** Interval in seconds as words, e.g. 3600 → "1 小时". */
export function formatInterval(seconds: number) {
  if (seconds % 86400 === 0) return `${seconds / 86400} 天`;
  if (seconds % 3600 === 0) return `${seconds / 3600} 小时`;
  if (seconds % 60 === 0) return `${seconds / 60} 分钟`;
  return `${seconds} 秒`;
}
