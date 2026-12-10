import {
  ArchiveIcon as Archive,
  Folder01Icon as Folder,
  GlobeIcon as Globe,
  KeyRoundIcon as KeyRound,
  LockIcon as Lock,
  MapPinIcon as MapPin,
  PackageIcon as Package,
} from '@hugeicons/core-free-icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useId, useState } from 'react';
import {
  getStorageSettingsApi,
  type StorageSettings,
  type StorageUpdate,
  updateStorageSettingsApi,
} from '@/apis/system-settings';
import { IconInput } from '@/components/form/compose';
import { Segmented } from '@/components/ui/segmented';
import { toast } from '@/components/ui/toast';
import { SettingsField, SettingsFooter, SettingsQueryState, SettingsSection } from '@/pages/settings/settings-section';
import { queryKeys } from '@/services/query-keys';

const settingsKey = queryKeys.settings.storage;

const section = {
  id: 'storage',
  icon: Archive,
  title: '对象存储',
  description: 'S3 兼容存储（AWS S3、Cloudflare R2、MinIO 等），用于保存需要对外分发的文件。',
} as const;

const addressingOptions = ['path', 'virtual'] as const;
const addressingLabels: Record<StorageSettings['addressing_style'], string> = {
  path: '路径风格',
  virtual: '虚拟主机风格',
};

type Draft = Omit<StorageSettings, 'access_key_configured' | 'secret_key_configured' | 'configured'>;

function toDraft(settings: StorageSettings): Draft {
  const { access_key_configured: _a, secret_key_configured: _s, configured: _c, ...rest } = settings;
  return rest;
}

function StorageForm({ settings, onReset }: { settings: StorageSettings; onReset: () => void }) {
  const queryClient = useQueryClient();
  const id = useId();
  const [draft, setDraft] = useState<Draft>(() => toDraft(settings));
  const [accessKey, setAccessKey] = useState('');
  const [secretKey, setSecretKey] = useState('');
  const [touched, setTouched] = useState(false);
  const save = useMutation({
    meta: { inlineError: true },
    mutationFn: (data: StorageUpdate) => updateStorageSettingsApi(data),
    onSuccess: (saved) => {
      queryClient.setQueryData(settingsKey, saved);
      setAccessKey('');
      setSecretKey('');
      setTouched(false);
      toast.success('对象存储设置已保存');
      void queryClient.invalidateQueries({ queryKey: queryKeys.agentReleases });
    },
  });

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((d) => ({ ...d, [key]: value }));
  const trimmed: Draft = {
    ...draft,
    endpoint: draft.endpoint.trim(),
    region: draft.region.trim(),
    bucket: draft.bucket.trim(),
    prefix: draft.prefix.trim(),
  };
  const saved = toDraft(settings);
  const dirty =
    (Object.keys(trimmed) as (keyof Draft)[]).some((key) => trimmed[key] !== saved[key]) ||
    Boolean(accessKey.trim()) ||
    Boolean(secretKey.trim());

  const firstMissing = !trimmed.region ? 'Region 不能为空。' : null;
  function submit(event: FormEvent) {
    event.preventDefault();
    setTouched(true);
    if (firstMissing || save.isPending) return;
    save.mutate({
      ...trimmed,
      ...(accessKey.trim() ? { access_key_id: accessKey.trim() } : {}),
      ...(secretKey.trim() ? { secret_access_key: secretKey.trim() } : {}),
    });
  }

  return (
    <SettingsSection
      {...section}
      status={
        <span className="flex items-center gap-1.5">
          <span
            aria-hidden="true"
            className={settings.configured ? 'size-1.5 rounded-full bg-teal' : 'size-1.5 rounded-full bg-fg-4'}
          />
          {settings.configured ? '配置完整' : '待配置'}
        </span>
      }
      onSubmit={submit}
      footer={
        <SettingsFooter
          dirty={dirty}
          pending={save.isPending}
          error={(touched && firstMissing) || save.error?.message}
          message={settings.configured ? undefined : '请填写完整的 S3 地址、桶和凭据；配置不完整时不检查 Agent 版本。'}
          onReset={onReset}
        />
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <SettingsField label="Endpoint" htmlFor={`${id}-endpoint`} className="sm:col-span-2">
          <IconInput
            id={`${id}-endpoint`}
            icon={Globe}
            type="url"
            value={draft.endpoint}
            onChange={(e) => set('endpoint', e.target.value)}
            placeholder="https://s3.example.com"
            spellCheck={false}
            inputClassName="font-mono text-12"
          />
        </SettingsField>
        <SettingsField label="Region" htmlFor={`${id}-region`}>
          <IconInput
            id={`${id}-region`}
            icon={MapPin}
            value={draft.region}
            onChange={(e) => set('region', e.target.value)}
            placeholder="us-east-1"
            spellCheck={false}
            inputClassName="font-mono text-12"
          />
        </SettingsField>
        <SettingsField label="Bucket" htmlFor={`${id}-bucket`}>
          <IconInput
            id={`${id}-bucket`}
            icon={Package}
            value={draft.bucket}
            onChange={(e) => set('bucket', e.target.value)}
            placeholder="桶名称"
            spellCheck={false}
            inputClassName="font-mono text-12"
          />
        </SettingsField>
        <SettingsField label="存储前缀" htmlFor={`${id}-prefix`} hint="对象键的前缀目录，不能包含 . 或 .. 路径段。">
          <IconInput
            id={`${id}-prefix`}
            icon={Folder}
            value={draft.prefix}
            onChange={(e) => set('prefix', e.target.value)}
            placeholder="agents"
            spellCheck={false}
            inputClassName="font-mono text-12"
          />
        </SettingsField>
        <SettingsField label="寻址方式" hint="R2、MinIO 通常使用路径风格。">
          <Segmented
            fit
            label="寻址方式"
            options={addressingOptions}
            value={draft.addressing_style}
            onChange={(v) => set('addressing_style', v)}
            renderOption={(v) => addressingLabels[v]}
          />
        </SettingsField>
      </div>

      <SettingsField label="访问凭据" hint="凭据加密保存，不会回显；留空表示保持当前值。">
        <div className="grid gap-2 sm:grid-cols-2">
          <IconInput
            icon={KeyRound}
            value={accessKey}
            onChange={(e) => setAccessKey(e.target.value)}
            placeholder={settings.access_key_configured ? 'Access Key ID 已配置' : 'Access Key ID'}
            aria-label="Access Key ID"
            autoComplete="off"
            spellCheck={false}
            inputClassName="font-mono text-12"
          />
          <IconInput
            icon={Lock}
            type="password"
            value={secretKey}
            onChange={(e) => setSecretKey(e.target.value)}
            placeholder={settings.secret_key_configured ? 'Secret Access Key 已配置' : 'Secret Access Key'}
            aria-label="Secret Access Key"
            autoComplete="new-password"
            inputClassName="font-mono text-12"
          />
        </div>
      </SettingsField>
    </SettingsSection>
  );
}

export function StorageSection() {
  const settings = useQuery({ queryKey: settingsKey, queryFn: ({ signal }) => getStorageSettingsApi(signal) });
  const [seq, setSeq] = useState(0);
  if (!settings.data)
    return (
      <SettingsSection {...section}>
        <SettingsQueryState
          pending={settings.isPending}
          error={settings.error}
          retrying={settings.isFetching}
          onRetry={() => void settings.refetch()}
          rows={4}
        />
      </SettingsSection>
    );
  return <StorageForm key={seq} settings={settings.data} onReset={() => setSeq((n) => n + 1)} />;
}
