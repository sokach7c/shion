import {
  PlayIcon as Play,
  PowerOffIcon as PowerOff,
  Shield01Icon as Shield,
  Timer01Icon as Timer,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon, type IconSvgElement } from '@hugeicons/react';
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
  description: 'Agent 与主控失联过久时停止 Xray，防止离线期间绕过套餐额度、有效期和撤销。',
} as const;

const presets = [
  { minutes: 15, label: '15 分钟' },
  { minutes: 30, label: '30 分钟' },
  { minutes: 60, label: '1 小时' },
  { minutes: 360, label: '6 小时' },
  { minutes: 1440, label: '1 天' },
];

const steps: { icon: IconSvgElement; title: string; text: string }[] = [
  {
    icon: Timer,
    title: '开始计时',
    text: '从最后一次成功确认有效授权起计时；普通心跳不续期，Agent 重启也不会重新计时。',
  },
  {
    icon: PowerOff,
    title: '超时停核',
    text: '关闭整个 Xray 内核，包括手工入站；Agent 管理连接与 probe 继续运行。',
  },
  {
    icon: Play,
    title: '自动恢复',
    text: '重新确认有效授权且账本健康后自动启动；手动停止的内核保持停止。',
  },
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
  const [text, setText] = useState(String(savedMinutes));
  const [error, setError] = useState('');
  const minutes = Number(text);
  const mutation = useMutation({
    mutationFn: (seconds: number) => saveXrayAuthorizationSettingsApi({ offline_tolerance_seconds: seconds }),
    onSuccess: async (saved, seconds) => {
      cache.setQueryData(queryKey, saved?.offline_tolerance_seconds ? saved : { offline_tolerance_seconds: seconds });
      await cache.invalidateQueries({ queryKey });
      toast.success('离线容忍时间已保存', { description: '将在下次授权同步时下发到各客户端。' });
    },
    onError: (e) => setError(errorMessage(e, '保存失败')),
  });
  const saving = mutation.isPending;
  const invalid = !/^\d+$/.test(text) || minutes < 5 || minutes > 1440;
  const dirty = text !== String(savedMinutes);

  function save(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    if (invalid) {
      setError('容忍时间须为 5–1440 分钟的整数。');
      return;
    }
    setError('');
    mutation.mutate(minutes * 60);
  }

  return (
    <SettingsSection
      {...section}
      status={<SettingsStatus tone="ok">容忍 {formatMinutes(savedMinutes)}</SettingsStatus>}
      onSubmit={save}
      footer={
        <SettingsFooter
          dirty={dirty}
          pending={saving}
          error={error || (dirty && invalid ? '容忍时间须为 5–1440 分钟的整数。' : undefined)}
          message="默认 15 分钟，保存后在下次授权同步时生效。"
          onReset={onReset}
        />
      }
    >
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
      </div>

      <ol className="grid gap-2 sm:grid-cols-3">
        {steps.map((step, index) => (
          <li
            key={step.title}
            className="flex min-w-0 flex-col gap-1.5 rounded-control bg-inset/60 p-3 shadow-[inset_0_0_0_1px_var(--line-subtle)]"
          >
            <span className="flex items-center gap-2 text-13 font-medium text-fg">
              <HugeiconsIcon icon={step.icon} className="size-3.5 text-fg-3" strokeWidth={1.75} aria-hidden="true" />
              {step.title}
              <span className="ml-auto text-11 font-normal text-fg-4 tnum">0{index + 1}</span>
            </span>
            <p className="text-12 text-pretty text-fg-3">{step.text}</p>
          </li>
        ))}
      </ol>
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
      key={`${seq}:${query.data.offline_tolerance_seconds}`}
      settings={query.data}
      onReset={() => setSeq((n) => n + 1)}
    />
  );
}
