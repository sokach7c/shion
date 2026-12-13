import { Radio } from '@base-ui/react/radio';
import { RadioGroup } from '@base-ui/react/radio-group';
import { Radar01Icon as Radar } from '@hugeicons/core-free-icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useId, useState } from 'react';
import {
  getMetricSettingsApi,
  getNetworkProbeSettingsApi,
  type ProbeSettings,
  saveNetworkProbeSettingsApi,
} from '@/apis/monitoring';
import { Notice } from '@/components/feedback/notice';
import { optionChip, optionIdle, optionOn } from '@/components/form/compose';
import { RadioDot, SelectMenu } from '@/components/form/controls';
import { toast } from '@/components/ui/toast';
import { cn } from '@/lib/utils';
import { metricsSettingsKey, networkProbeSettingsKey } from '@/pages/settings/monitoring/probe-settings-section';
import {
  SettingsField,
  SettingsFooter,
  SettingsQueryState,
  SettingsSection,
  SettingsStatus,
} from '@/pages/settings/settings-section';
import { queryKeys } from '@/services/query-keys';
import { errorMessage } from '@/utils/errors';

const section = {
  id: 'network-probes',
  icon: Radar,
  title: '三网目标',
  description: '所有客户端探测所选省份的电信、联通、移动目标，每 30 秒一轮、每轮 5 次。需同时开启“三网质量”采集组。',
} as const;

type Engine = ProbeSettings['engine'];
const engines: { value: Engine; label: string; detail: string }[] = [
  {
    value: 'tcp_connect',
    label: 'TCP 连接',
    detail: '连接 80 端口，统计延迟与丢包率（连接未成功比例），无需额外权限。',
  },
  { value: 'icmp_echo', label: 'ICMP Echo', detail: '56 字节回显，统计延迟与丢包率；Agent 需具备原始套接字权限。' },
];
const engineLabel = Object.fromEntries(engines.map((e) => [e.value, e.label])) as Record<Engine, string>;
const operators = ['电信', '联通', '移动'];

function Form({ initial, onReset }: { initial: ProbeSettings; onReset: () => void }) {
  const id = useId();
  const queryClient = useQueryClient();
  const [province, setProvince] = useState(initial.province ?? '');
  const [engine, setEngine] = useState<Engine>(initial.engine);
  const [error, setError] = useState('');
  const mutation = useMutation({
    mutationFn: saveNetworkProbeSettingsApi,
    onSuccess: async (result) => {
      queryClient.setQueryData(networkProbeSettingsKey, result);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.clients.all }),
        queryClient.invalidateQueries({ queryKey: queryKeys.settings.location }),
      ]);
      toast.success('三网目标已保存', { description: '等待各客户端 Agent 同步确认。' });
    },
    onError: (e) => setError(errorMessage(e, '保存失败')),
  });
  const busy = mutation.isPending;
  const metrics = useQuery({
    queryKey: metricsSettingsKey,
    queryFn: ({ signal }) => getMetricSettingsApi(signal),
    refetchOnWindowFocus: false,
  });
  const provinceName = initial.provinces.find((row) => row.code === initial.province)?.name;
  const selectedName = initial.provinces.find((row) => row.code === province)?.name;
  const dirty = (province || null) !== initial.province || engine !== initial.engine;
  const groupOff = metrics.data?.groups && !metrics.data.groups.probe;

  function save(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setError('');
    mutation.mutate({ province: province || null, engine });
  }

  return (
    <SettingsSection
      {...section}
      status={
        provinceName ? (
          <SettingsStatus tone={groupOff ? 'warn' : 'ok'} title={groupOff ? '三网质量采集组未开启' : undefined}>
            {provinceName} · {engineLabel[initial.engine]}
          </SettingsStatus>
        ) : (
          <SettingsStatus tone="idle">未启用</SettingsStatus>
        )
      }
      onSubmit={save}
      footer={
        <SettingsFooter
          dirty={dirty}
          pending={busy}
          error={error}
          message={
            initial.province ? '切换省份或方式后，旧目标的最新数据会标记为过期。' : '未选择省份时不进行三网探测。'
          }
          onReset={onReset}
        />
      }
    >
      <SettingsField label="测试省份" htmlFor={id}>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <SelectMenu
            id={id}
            value={province}
            disabled={busy}
            onChange={setProvince}
            className="w-full sm:w-56"
            options={[
              { value: '', label: '不探测' },
              ...initial.provinces.map((row) => ({ value: row.code, label: row.name })),
            ]}
          />
          <span className="flex flex-wrap items-center gap-1.5 text-12 text-fg-3">
            {selectedName ? (
              <>
                自动匹配
                {operators.map((name) => (
                  <span
                    key={name}
                    className="inline-flex h-5 items-center rounded-xs bg-inset px-1.5 text-11 font-medium text-fg-2 shadow-[inset_0_0_0_1px_var(--line)]"
                  >
                    {selectedName}
                    {name}
                  </span>
                ))}
              </>
            ) : (
              '选择省份后自动匹配三家运营商的探测目标。'
            )}
          </span>
        </div>
      </SettingsField>

      <div className="flex min-w-0 flex-col gap-1.5">
        <span className="text-12 font-medium text-fg-2">探测方式</span>
        <RadioGroup
          value={engine}
          onValueChange={(value) => setEngine(value as Engine)}
          disabled={busy}
          aria-label="探测方式"
          className="grid gap-2 sm:grid-cols-2"
        >
          {engines.map((item) => {
            const on = engine === item.value;
            return (
              <Radio.Root
                key={item.value}
                value={item.value}
                nativeButton
                render={<button type="button" />}
                className={cn(
                  optionChip,
                  'items-start px-3 py-2.5 data-disabled:opacity-45',
                  on ? optionOn : optionIdle,
                )}
              >
                <RadioDot on={on} />
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="text-13 font-medium text-fg">{item.label}</span>
                  <span className="text-12 text-pretty text-fg-3">{item.detail}</span>
                </span>
              </Radio.Root>
            );
          })}
        </RadioGroup>
        <p className="text-12 text-fg-3">两种方式的丢包率分开统计，不会混算。</p>
      </div>

      {groupOff && province && (
        <Notice tone="warn">“三网质量”采集组未开启，保存目标后仍需在上方监控采集中开启才会探测。</Notice>
      )}
    </SettingsSection>
  );
}

export function NetworkProbesSection() {
  const query = useQuery({ queryKey: networkProbeSettingsKey, queryFn: getNetworkProbeSettingsApi });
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
  return <Form key={`${seq}:${query.data.revision}`} initial={query.data} onReset={() => setSeq((n) => n + 1)} />;
}
