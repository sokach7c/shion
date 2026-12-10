import { useId } from 'react';
import type { NotificationPolicy } from '@/apis/system-settings';
import { Switch } from '@/components/ui/switch';

const fields = [
  {
    key: 'notifications_enabled',
    title: '通知总开关',
    description: '关闭后只记录，不推送；重新开启不会补发关闭期间的通知。',
  },
  {
    key: 'alert_notifications_enabled',
    title: '指标告警与恢复',
    description: 'CPU、内存、流量等规则的触发与恢复通知。',
  },
  {
    key: 'offline_notifications_enabled',
    title: '节点离线与恢复',
    description: '已启用的离线规则判断结果；未创建规则的节点不会自动告警。',
  },
  {
    key: 'task_notifications_enabled',
    title: '后台任务异常',
    description: '手动操作和内置定时任务的失败、中断通知，例如证书续期、订阅刷新、备份与升级。',
  },
] as const;

export function NotificationPolicyFields({
  value,
  onChange,
  disabled = false,
}: {
  value: NotificationPolicy;
  onChange: (key: keyof NotificationPolicy, checked: boolean) => void;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className="divide-y divide-line-subtle">
      {fields.map((field) => (
        <div key={field.key} className="flex items-center gap-4 py-3 first:pt-0 last:pb-0">
          <div className="min-w-0 flex-1">
            <p id={`${id}-${field.key}`} className="text-13 font-medium text-fg">
              {field.title}
            </p>
            <p className="mt-1 text-12 text-pretty text-fg-3">{field.description}</p>
          </div>
          <Switch
            aria-labelledby={`${id}-${field.key}`}
            checked={value[field.key]}
            disabled={disabled || (field.key !== 'notifications_enabled' && !value.notifications_enabled)}
            onChange={(checked) => onChange(field.key, checked)}
          />
        </div>
      ))}
    </div>
  );
}
