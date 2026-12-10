import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { type NotificationPolicy, saveNotificationSettingsApi } from '@/apis/system-settings';
import { LoadingText } from '@/components/feedback/loading';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/toast';
import { NotificationPolicyFields } from '@/features/notifications/policy-fields';
import { notificationSettingsQuery } from '@/services/alerts/queries';
import { queryKeys } from '@/services/query-keys';

export function AlertNotificationSettings() {
  const cache = useQueryClient();
  const query = useQuery(notificationSettingsQuery());
  const [changes, setChanges] = useState<Partial<NotificationPolicy>>({});
  const save = useMutation({
    meta: { inlineError: true },
    mutationFn: () => saveNotificationSettingsApi(changes),
    onSuccess: (settings) => {
      cache.setQueryData(queryKeys.settings.notifications, settings);
      setChanges({});
      toast.success('通知策略已保存');
    },
  });
  if (!query.data)
    return query.isPending ? (
      <LoadingText>正在加载通知设置…</LoadingText>
    ) : (
      <div role="alert" className="flex items-center gap-3 p-6 text-13 text-rose">
        <span>{query.error?.message ?? '通知设置加载失败'}</span>
        <Button variant="outline" onClick={() => void query.refetch()}>
          重试
        </Button>
      </div>
    );
  const value = { ...query.data, ...changes };
  const dirty = (Object.keys(changes) as (keyof NotificationPolicy)[]).some((key) => changes[key] !== query.data[key]);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-6 max-md:p-3">
      <form
        className="max-w-3xl overflow-hidden rounded-card bg-raised shadow-[inset_0_0_0_1px_var(--line-subtle)]"
        onSubmit={(event) => {
          event.preventDefault();
          if (dirty && !save.isPending) save.mutate();
        }}
      >
        <div className="space-y-5 p-5">
          <div>
            <h2 className="text-14 font-medium text-fg">通知策略</h2>
            <p className="mt-1 text-12 text-fg-3">开关只控制消息推送，不停用告警评估、任务执行或审计记录。</p>
          </div>
          <NotificationPolicyFields
            value={value}
            disabled={save.isPending}
            onChange={(key, checked) => setChanges((current) => ({ ...current, [key]: checked }))}
          />
          <p className="text-12 text-fg-3">
            当前 Bark {query.data.bark_enabled && query.data.bark_key_configured ? '已配置' : '未启用或未配置'}。
            <Link to="/system/settings#notifications" className="text-accent-text hover:underline">
              配置通知渠道
            </Link>
            ；手动测试不受分类开关影响。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3 bg-inset/60 px-5 py-3">
          <p role={save.error ? 'alert' : 'status'} className="min-w-0 flex-1 text-12 text-fg-3">
            {save.error?.message ?? (dirty ? '有未保存的修改。' : '已是最新设置。')}
          </p>
          <Button variant="ghost" disabled={!dirty || save.isPending} onClick={() => setChanges({})}>
            还原
          </Button>
          <Button type="submit" variant="primary" disabled={!dirty || save.isPending}>
            {save.isPending ? '保存中…' : '保存'}
          </Button>
        </div>
      </form>
    </div>
  );
}
