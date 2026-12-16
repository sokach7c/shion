import { RefreshCwIcon as RefreshCw } from '@hugeicons/core-free-icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useId, useState } from 'react';
import { type AgentReleaseStatus, getAgentReleaseStatusApi, saveAgentReleaseSettingsApi } from '@/apis/system-settings';
import { InlineInput, Sentence } from '@/components/form/compose';
import { ChipToggle } from '@/components/form/controls';
import { toast } from '@/components/ui/toast';
import { SettingsFooter, SettingsQueryState, SettingsSection } from '@/pages/settings/settings-section';
import { queryKeys } from '@/services/query-keys';
import { useControllerBuild } from '@/stores/auth';
import { errorMessage } from '@/utils/errors';

const queryKey = queryKeys.agentReleases;
const presets = [
  { minutes: 15, label: '15 分钟' },
  { minutes: 30, label: '30 分钟' },
  { minutes: 60, label: '1 小时' },
  { minutes: 360, label: '6 小时' },
  { minutes: 1440, label: '1 天' },
];

const section = {
  id: 'agent-updates',
  icon: RefreshCw,
  title: 'Agent 版本检查',
  description: '配置后台定时检查 Agent 发布版本的周期。发现新版本只做提示，升级需在客户端中手动确认。',
} as const;

function IntervalForm({ release, onReset }: { release: AgentReleaseStatus; onReset: () => void }) {
  const intervalMinutes = release.interval_minutes;
  const build = useControllerBuild();
  const id = useId();
  const client = useQueryClient();
  const [interval, setIntervalText] = useState(String(intervalMinutes));

  const saveMutation = useMutation({
    meta: { inlineError: true },
    mutationFn: saveAgentReleaseSettingsApi,
    onSuccess: async (_, saved) => {
      client.setQueryData<AgentReleaseStatus>(queryKey, (old) => (old ? { ...old, interval_minutes: saved } : old));
      await client.invalidateQueries({ queryKey });
      toast.success('Agent 版本检查周期已保存');
    },
  });

  const saving = saveMutation.isPending;
  const minutes = Number(interval);
  const invalid = !/^\d+$/.test(interval) || minutes < 1 || minutes > 1440;
  const dirty = interval !== String(intervalMinutes);

  function save(event: FormEvent) {
    event.preventDefault();
    if (saving || invalid || !dirty) return;
    saveMutation.mutate(minutes);
  }

  return (
    <SettingsSection
      {...section}
      onSubmit={save}
      footer={
        <SettingsFooter
          dirty={dirty}
          pending={saving}
          invalid={invalid}
          error={
            (dirty && invalid ? '检查周期须为 1–1440 分钟的整数。' : undefined) ??
            (saveMutation.error ? errorMessage(saveMutation.error, '保存失败') : undefined)
          }
          message={`每 ${intervalMinutes} 分钟检查一次。`}
          onReset={onReset}
        />
      }
    >
      {build && (
        <dl aria-label="版本信息" className="grid gap-3 rounded-control bg-inset p-3 text-12 text-fg-3 sm:grid-cols-2">
          <div>
            <dt>当前主控版本</dt>
            <dd className="mt-1 font-mono text-13 break-all text-fg">{build.detail}</dd>
          </div>
          <div>
            <dt>最新 Agent 版本</dt>
            <dd className="mt-1 font-mono text-13 text-fg">{release.latest_version ?? '尚未获取'}</dd>
          </div>
        </dl>
      )}
      <div className="flex flex-col gap-2.5">
        <span className="text-12 font-medium text-fg-2">检查周期</span>
        <Sentence>
          <span>每</span>
          <InlineInput
            id={id}
            inputMode="numeric"
            value={interval}
            disabled={saving}
            onChange={(e) => setIntervalText(e.target.value)}
            aria-label="检查周期（分钟）"
            aria-invalid={invalid || undefined}
            className="text-center"
          />
          <span>分钟检查一次</span>
        </Sentence>
        <fieldset className="flex flex-wrap gap-1.5 border-0 p-0" aria-label="常用周期">
          {presets.map((p) => (
            <ChipToggle
              key={p.minutes}
              pressed={!invalid && minutes === p.minutes}
              onPressedChange={() => setIntervalText(String(p.minutes))}
            >
              {p.label}
            </ChipToggle>
          ))}
        </fieldset>
        <p className="text-12 text-pretty text-fg-3">
          范围 1–1440 分钟，保存后从下一次调度扫描起生效；手动检查与升级操作可在客户端管理页进行。
        </p>
      </div>
    </SettingsSection>
  );
}

export function AgentUpdatesSection() {
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => getAgentReleaseStatusApi(signal),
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
          rows={2}
        />
      </SettingsSection>
    );
  return (
    <IntervalForm
      key={`${seq}:${query.data.interval_minutes}`}
      release={query.data}
      onReset={() => setSeq((n) => n + 1)}
    />
  );
}
