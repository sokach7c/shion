import {
  BellIcon as Bell,
  GlobeIcon as Globe,
  KeyRoundIcon as KeyRound,
  PhoneIcon as Phone,
  SendIcon as Send,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useId, useState } from 'react';
import {
  type NotificationSettings as Settings,
  saveNotificationSettingsApi,
  testNotificationSettingsApi,
} from '@/apis/system-settings';
import { Pill } from '@/components/display/pill';
import { IconInput } from '@/components/form/compose';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { toast } from '@/components/ui/toast';
import { NotificationPolicyFields } from '@/features/notifications/policy-fields';
import {
  SettingsField,
  SettingsFooter,
  SettingsGroup,
  SettingsQueryState,
  SettingsRow,
  SettingsSection,
  SettingsStatus,
} from '@/pages/settings/settings-section';
import { notificationSettingsQuery } from '@/services/alerts/queries';
import { queryKeys } from '@/services/query-keys';

const key = queryKeys.settings.notifications;

const section = {
  id: 'notifications',
  icon: Bell,
  title: '通知渠道',
  description: '告警与后台通知的投递方式。Bark 由后台任务推送到管理员设备。',
} as const;

function ChannelStatus({ settings }: { settings: Settings }) {
  const on = [settings.notifications_enabled && settings.bark_enabled && settings.bark_key_configured && 'Bark'].filter(
    Boolean,
  );
  return <SettingsStatus tone={on.length ? 'ok' : 'idle'}>{on.length ? on.join(' · ') : '全部关闭'}</SettingsStatus>;
}

function Form({ settings, onReset }: { settings: Settings; onReset: () => void }) {
  const id = useId();
  const client = useQueryClient();
  const [draft, setDraft] = useState(settings);
  const [secret, setSecret] = useState('');
  const [clear, setClear] = useState(false);
  const save = useMutation({
    meta: { inlineError: true },
    mutationFn: () =>
      saveNotificationSettingsApi({
        notifications_enabled: draft.notifications_enabled,
        alert_notifications_enabled: draft.alert_notifications_enabled,
        offline_notifications_enabled: draft.offline_notifications_enabled,
        task_notifications_enabled: draft.task_notifications_enabled,
        bark_enabled: draft.bark_enabled,
        bark_url: draft.bark_url.trim(),
        bark_key: secret.trim(),
        clear_bark_key: clear,
      }),
    onSuccess: (saved) => {
      client.setQueryData(key, saved);
      setDraft(saved);
      setSecret('');
      setClear(false);
      toast.success('通知设置已保存');
    },
  });
  const test = useMutation({
    mutationFn: () => testNotificationSettingsApi(),
    onSuccess: () => toast.success('测试投递已提交', { description: '结果可在后台任务中查看。' }),
  });

  const dirty =
    draft.notifications_enabled !== settings.notifications_enabled ||
    draft.alert_notifications_enabled !== settings.alert_notifications_enabled ||
    draft.offline_notifications_enabled !== settings.offline_notifications_enabled ||
    draft.task_notifications_enabled !== settings.task_notifications_enabled ||
    draft.bark_enabled !== settings.bark_enabled ||
    draft.bark_url.trim() !== settings.bark_url ||
    Boolean(secret.trim()) ||
    clear;
  const keyState = clear ? 'clear' : secret.trim() ? 'new' : settings.bark_key_configured ? 'saved' : 'missing';
  const testBlocked = dirty
    ? '保存修改后才能发送测试。'
    : !settings.bark_enabled
      ? '启用 Bark 并保存后可发送测试。'
      : !settings.bark_key_configured
        ? '配置 Device Key 后可发送测试。'
        : null;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!save.isPending) save.mutate();
  }

  return (
    <SettingsSection
      {...section}
      status={<ChannelStatus settings={settings} />}
      onSubmit={submit}
      footer={<SettingsFooter dirty={dirty} pending={save.isPending} error={save.error?.message} onReset={onReset} />}
    >
      <NotificationPolicyFields
        value={draft}
        disabled={save.isPending}
        onChange={(name, checked) => setDraft((current) => ({ ...current, [name]: checked }))}
      />
      <SettingsGroup>
        <SettingsRow
          icon={Phone}
          titleId={`${id}-bark`}
          title={
            <>
              Bark 推送
              {keyState === 'saved' && <Pill tone="teal">Key 已配置</Pill>}
              {keyState === 'new' && <Pill tone="accent">保存后更新 Key</Pill>}
              {keyState === 'clear' && <Pill tone="rose">保存后清除 Key</Pill>}
              {keyState === 'missing' && <Pill>未配置 Key</Pill>}
            </>
          }
          description="通过后台任务推送到 iOS Bark 客户端，投递失败可在任务中人工重试。"
          trailing={
            <Switch
              aria-labelledby={`${id}-bark`}
              checked={draft.bark_enabled}
              onChange={(bark_enabled) => setDraft((d) => ({ ...d, bark_enabled }))}
            />
          }
        >
          {draft.bark_enabled && (
            <div className="flex flex-col gap-3 sm:pl-10">
              <div className="grid gap-3 sm:grid-cols-2">
                <SettingsField label="服务地址" htmlFor={`${id}-url`}>
                  <IconInput
                    id={`${id}-url`}
                    icon={Globe}
                    type="url"
                    value={draft.bark_url}
                    onChange={(e) => setDraft((d) => ({ ...d, bark_url: e.target.value }))}
                    placeholder="https://api.day.app"
                    spellCheck={false}
                    inputClassName="font-mono text-12"
                  />
                </SettingsField>
                <SettingsField
                  label="Device Key"
                  htmlFor={`${id}-key`}
                  hint={clear ? '保存后删除已加密保存的 Key。' : '加密保存，不回显；留空保持当前值。'}
                >
                  <div className="flex min-w-0 items-center gap-1.5">
                    <IconInput
                      id={`${id}-key`}
                      icon={KeyRound}
                      type="password"
                      className="flex-1"
                      autoComplete="new-password"
                      disabled={clear}
                      value={secret}
                      onChange={(e) => setSecret(e.target.value)}
                      placeholder={
                        clear ? '将被清除' : settings.bark_key_configured ? '已配置，留空保留' : '输入 Device Key'
                      }
                      inputClassName="font-mono text-12"
                    />
                    {settings.bark_key_configured && (
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-pressed={clear}
                        onClick={() => {
                          setClear((v) => !v);
                          setSecret('');
                        }}
                        className={clear ? undefined : 'text-rose'}
                      >
                        {clear ? '撤销' : '清除'}
                      </Button>
                    )}
                  </div>
                </SettingsField>
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                <Button
                  variant="outline"
                  size="xs"
                  disabled={Boolean(testBlocked) || test.isPending}
                  aria-busy={test.isPending}
                  onClick={() => test.mutate()}
                >
                  <HugeiconsIcon icon={Send} aria-hidden="true" strokeWidth={1.75} />
                  {test.isPending ? '提交中…' : '发送测试通知'}
                </Button>
                <span className="text-12 text-fg-3">{testBlocked ?? '手动测试不受通知总开关及分类开关影响。'}</span>
              </div>
            </div>
          )}
        </SettingsRow>
      </SettingsGroup>
    </SettingsSection>
  );
}

export function NotificationSettings() {
  const query = useQuery(notificationSettingsQuery());
  const [seq, setSeq] = useState(0);
  if (!query.data)
    return (
      <SettingsSection {...section}>
        <SettingsQueryState
          pending={query.isPending}
          error={query.error}
          retrying={query.isFetching}
          onRetry={() => void query.refetch()}
        />
      </SettingsSection>
    );
  return <Form key={seq} settings={query.data} onReset={() => setSeq((n) => n + 1)} />;
}
