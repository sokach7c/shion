import { ZapIcon as Zap } from '@hugeicons/core-free-icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useId, useState } from 'react';
import { type CdnSettingsView, getCdnSettingsApi, updateCdnSettingsApi } from '@/apis/system-settings';
import { toast } from '@/components/ui/toast';
import { CdnSettingsFields } from '@/features/subscription/cdn-fields';
import { SettingsFooter, SettingsQueryState, SettingsSection, SettingsStatus } from '@/pages/settings/settings-section';
import { queryKeys } from '@/services/query-keys';
import { cdnDisplayLabel, normalizeCdnPrefix, validateCdnPrefix } from '@/utils/cdn';

const queryKey = queryKeys.settings.cdn;

const section = {
  id: 'cdn',
  icon: Zap,
  title: 'CDN 加速',
  description: '开启后，主控与节点 Agent 下载内置 GEO 数据库和伪装站点仓库时统一通过所选加速前缀获取。',
} as const;

function CdnForm({ settings, onReset }: { settings: CdnSettingsView; onReset: () => void }) {
  const id = useId();
  const queryClient = useQueryClient();
  const [enabled, setEnabled] = useState(settings.enabled);
  const [baseUrl, setBaseUrl] = useState(settings.base_url || settings.presets[0]?.prefix || '');
  const [touched, setTouched] = useState(false);

  const normalized = normalizeCdnPrefix(baseUrl);
  const urlError = validateCdnPrefix(baseUrl, enabled);
  const dirty = enabled !== settings.enabled || normalized !== settings.base_url;

  const save = useMutation({
    meta: { inlineError: true },
    mutationFn: updateCdnSettingsApi,
    onSuccess: (saved) => {
      queryClient.setQueryData(queryKey, saved);
      setTouched(false);
      toast.success('CDN 加速设置已保存');
    },
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    setTouched(true);
    if (urlError || !dirty || save.isPending) return;
    save.mutate({ enabled, base_url: normalized });
  }

  return (
    <SettingsSection
      {...section}
      status={
        settings.enabled ? (
          <SettingsStatus tone="ok">{cdnDisplayLabel(settings.base_url, settings.presets)}</SettingsStatus>
        ) : (
          <SettingsStatus tone="idle">直连</SettingsStatus>
        )
      }
      onSubmit={submit}
      footer={
        <SettingsFooter
          dirty={dirty}
          pending={save.isPending}
          invalid={Boolean(urlError)}
          error={(touched && urlError) || save.error?.message}
          message="保存后立即作用于后续内置 GEO 数据库（含各节点 Agent）与伪装站点同步；已有本地缓存不受影响。"
          onReset={onReset}
        />
      }
    >
      <CdnSettingsFields
        id={id}
        toggleLabel="启用内置资源 CDN 加速"
        toggleDescription="关闭时直连 GitHub 官方源；开启后将内置 GitHub 下载地址自动改写为下方前缀。"
        presets={settings.presets}
        enabled={enabled}
        baseUrl={baseUrl}
        disabled={save.isPending}
        invalid={touched && Boolean(urlError)}
        onToggle={setEnabled}
        onSelectPreset={(prefix) => {
          setBaseUrl(prefix);
          if (!enabled) setEnabled(true);
        }}
        onChangeUrl={setBaseUrl}
      />
    </SettingsSection>
  );
}

export function CdnSection() {
  const settings = useQuery({ queryKey, queryFn: ({ signal }) => getCdnSettingsApi(signal) });
  const [seq, setSeq] = useState(0);
  if (!settings.data)
    return (
      <SettingsSection {...section}>
        <SettingsQueryState
          pending={settings.isPending}
          error={settings.error}
          retrying={settings.isFetching}
          onRetry={() => void settings.refetch()}
          rows={2}
        />
      </SettingsSection>
    );
  return (
    <CdnForm
      key={`${seq}:${settings.data.enabled}:${settings.data.base_url}`}
      settings={settings.data}
      onReset={() => setSeq((n) => n + 1)}
    />
  );
}
