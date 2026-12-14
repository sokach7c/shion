import { Shield01Icon as Shield } from '@hugeicons/core-free-icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useId, useState } from 'react';
import {
  getXrayAuthorizationSettingsApi,
  saveXrayAuthorizationSettingsApi,
  type XrayAuthorizationSettings as ToleranceSettings,
} from '@/apis/system-settings';
import { InlineInput, Sentence } from '@/components/form/compose';
import { ChipToggle } from '@/components/form/controls';
import { toast } from '@/components/ui/toast';
import { SettingsFooter, SettingsQueryState, SettingsSection, SettingsStatus } from '@/pages/settings/settings-section';
import { queryKeys } from '@/services/query-keys';
import { errorMessage } from '@/utils/errors';

const queryKey = queryKeys.settings.authorization;

const section = {
  id: 'authorization',
  icon: Shield,
  title: '用户授权与离线保护',
  description: '默认离线时继续运行 Xray，按本地授权执行额度和有效期限制。重新连接后同步授权和用量。',
} as const;

const presets = [
  { minutes: 15, label: '15 分钟' },
  { minutes: 30, label: '30 分钟' },
  { minutes: 60, label: '1 小时' },
  { minutes: 360, label: '6 小时' },
  { minutes: 1440, label: '1 天' },
];

function formatMinutes(minutes: number) {
  if (minutes % 1440 === 0) return `${minutes / 1440} 天`;
  if (minutes % 60 === 0) return `${minutes / 60} 小时`;
  return `${minutes} 分钟`;
}

function Form({ settings, onReset }: { settings: ToleranceSettings; onReset: () => void }) {
  const id = useId();
  const cache = useQueryClient();
  const savedMinutes = settings.offline_tolerance_seconds / 60;
  const [action, setAction] = useState(settings.offline_action);
  const [text, setText] = useState(String(savedMinutes));
  const [error, setError] = useState('');
  const minutes = Number(text);
  const mutation = useMutation({
    mutationFn: saveXrayAuthorizationSettingsApi,
    onSuccess: async (saved) => {
      cache.setQueryData(queryKey, saved);
      await cache.invalidateQueries({ queryKey });
      toast.success('离线策略已保存', { description: '将在下次授权同步时下发到各客户端。' });
    },
    onError: (e) => setError(errorMessage(e, '保存失败')),
  });
  const saving = mutation.isPending;
  const invalid = action === 'stop' && (!/^\d+$/.test(text) || minutes < 5 || minutes > 1440);
  const dirty = action !== settings.offline_action || (action === 'stop' && text !== String(savedMinutes));

  function save(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    if (invalid) {
      setError('容忍时间须为 5–1440 分钟的整数。');
      return;
    }
    setError('');
    mutation.mutate({
      offline_action: action,
      offline_tolerance_seconds: action === 'stop' ? minutes * 60 : settings.offline_tolerance_seconds,
    });
  }

  return (
    <SettingsSection
      {...section}
      status={
        <SettingsStatus tone="ok">
          {settings.offline_action === 'stop' ? `超时 ${formatMinutes(savedMinutes)} 后停核` : '离线继续运行'}
        </SettingsStatus>
      }
      onSubmit={save}
      footer={
        <SettingsFooter
          dirty={dirty}
          pending={saving}
          error={error || (dirty && invalid ? '容忍时间须为 5–1440 分钟的整数。' : undefined)}
          message="保存后在下次授权同步时生效。"
          onReset={onReset}
        />
      }
    >
      <fieldset className="flex flex-wrap gap-1.5" aria-label="离线策略" disabled={saving}>
        <ChipToggle pressed={action === 'keep_running'} onPressedChange={() => setAction('keep_running')}>
          继续运行
        </ChipToggle>
        <ChipToggle pressed={action === 'stop'} onPressedChange={() => setAction('stop')}>
          超时停止 Xray
        </ChipToggle>
      </fieldset>
      {action === 'stop' && (
        <div className="flex flex-col gap-2">
          <span className="text-12 font-medium text-fg-2">离线容忍时间</span>
          <Sentence>
            <span>连续</span>
            <InlineInput
              id={id}
              inputMode="numeric"
              value={text}
              disabled={saving}
              onChange={(e) => setText(e.target.value)}
              aria-label="离线容忍时间（分钟）"
              aria-invalid={invalid || undefined}
              className="w-20 text-center"
            />
            <span>分钟未确认有效授权时，关闭该客户端的 Xray 内核</span>
            {!invalid && minutes >= 60 && <span className="text-12 text-fg-3">（{formatMinutes(minutes)}）</span>}
          </Sentence>
          <fieldset className="flex flex-wrap gap-1.5" aria-label="常用时长">
            {presets.map((p) => (
              <ChipToggle
                key={p.minutes}
                pressed={!invalid && minutes === p.minutes}
                onPressedChange={() => setText(String(p.minutes))}
              >
                {p.label}
              </ChipToggle>
            ))}
          </fieldset>
          <p className="text-12 text-fg-3">
            从上次确认有效授权起计时。超时后整个内核停止，重新确认授权后自动恢复。手动停止的内核需手动启动。
          </p>
        </div>
      )}
    </SettingsSection>
  );
}

export function AuthorizationSettings() {
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => getXrayAuthorizationSettingsApi(signal),
  });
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
  return (
    <Form
      key={`${seq}:${query.data.offline_action}:${query.data.offline_tolerance_seconds}`}
      settings={query.data}
      onReset={() => setSeq((n) => n + 1)}
    />
  );
}
