import {
  AlertCircleIcon as CircleAlert,
  DatabaseIcon as Database,
  Globe02Icon as Globe2,
  MapPinIcon as MapPin,
  RefreshCwIcon as RefreshCw,
  TagsIcon as Tags,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useId, useState } from 'react';
import {
  type GeoCatalogue,
  type GeoKind,
  type GeoSettings,
  getGeoCatalogueApi,
  getGeoSettingsApi,
  syncGeoDataApi,
  updateGeoSettingsApi,
} from '@/apis/system-settings';
import { InlineInput, Sentence } from '@/components/form/compose';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { toast } from '@/components/ui/toast';
import { cn } from '@/lib/utils';
import { SettingsFooter, SettingsQueryState, SettingsSection } from '@/pages/settings/settings-section';
import { queryKeys } from '@/services/query-keys';
import { formatDateTime, relativeTime } from '@/utils/format';

const settingsKey = queryKeys.settings.geodata;
const catalogueKey = queryKeys.settings.geoCatalogue;

const section = {
  id: 'geodata',
  icon: Database,
  title: 'GEO 数据库',
  description:
    '使用内置官方 GeoIP / GeoSite / 城市库源，主控下载后保存在本地数据目录；网络受限时可在上方「CDN 加速」中开启代理获取。',
} as const;

const kinds: { kind: GeoKind; label: string; icon: typeof Globe2 }[] = [
  { kind: 'geoip', label: 'GeoIP', icon: Globe2 },
  { kind: 'geosite', label: 'GeoSite', icon: Tags },
  { kind: 'geoip_city', label: '城市库', icon: MapPin },
];

function Catalogue({
  catalogue,
  onSync,
  syncPending,
}: {
  catalogue: GeoCatalogue;
  onSync: () => void;
  syncPending: boolean;
}) {
  const files = new Map(catalogue.files.map((f) => [f.kind, f]));
  const syncing = catalogue.syncing || syncPending;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-12 font-medium text-fg-2">本地数据</h3>
        <Button variant="outline" size="xs" disabled={syncing} onClick={onSync}>
          <HugeiconsIcon
            aria-hidden="true"
            icon={RefreshCw}
            className={cn(syncing && 'animate-spin')}
            strokeWidth={1.75}
          />
          {syncing ? '同步中…' : '立即同步'}
        </Button>
      </div>
      <ul className="grid gap-2 sm:grid-cols-3">
        {kinds.map(({ kind, label, icon: Icon }) => {
          const file = files.get(kind);
          const ready = Boolean(file?.updated_at) && !file?.error;
          return (
            <li
              key={kind}
              className="flex min-w-0 flex-col gap-1.5 rounded-control bg-inset/60 p-3 shadow-[inset_0_0_0_1px_var(--line-subtle)]"
            >
              <span className="flex items-center gap-2 text-13 font-medium text-fg">
                <HugeiconsIcon icon={Icon} className="size-3.5 text-fg-3" strokeWidth={1.75} aria-hidden="true" />
                {label}
                <span
                  aria-hidden="true"
                  className={cn(
                    'ml-auto size-1.5 rounded-full',
                    file?.error ? 'bg-rose' : ready ? 'bg-teal' : 'bg-fg-4',
                  )}
                />
              </span>
              {file?.error ? (
                <span className="flex items-start gap-1 text-12 text-rose">
                  <HugeiconsIcon
                    icon={CircleAlert}
                    className="mt-0.5 size-3 shrink-0"
                    strokeWidth={2}
                    aria-hidden="true"
                  />
                  <span className="min-w-0 break-words">{file.error}</span>
                </span>
              ) : ready && file?.updated_at ? (
                <span className="flex flex-col text-12 text-fg-3">
                  <span title={formatDateTime(file.updated_at)}>更新于 {relativeTime(file.updated_at)}</span>
                  {file.categories.length > 0 && <span className="tnum">{file.categories.length} 个分类</span>}
                </span>
              ) : (
                <span className="text-12 text-fg-3">尚未下载</span>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function GeoForm({ settings, onReset }: { settings: GeoSettings; onReset: () => void }) {
  const queryClient = useQueryClient();
  const hoursId = useId();
  const [autoSync, setAutoSync] = useState(settings.geo_auto_sync);
  const [hours, setHours] = useState(String(settings.geo_sync_hours));
  const catalogue = useQuery({
    queryKey: catalogueKey,
    queryFn: ({ signal }) => getGeoCatalogueApi(signal),
    // Poll while a download runs so the cards update when it finishes.
    refetchInterval: (query) => (query.state.data?.syncing ? 2000 : false),
  });
  const save = useMutation({
    meta: { inlineError: true },
    mutationFn: updateGeoSettingsApi,
    onSuccess: (saved) => {
      queryClient.setQueryData(settingsKey, saved);
      void queryClient.invalidateQueries({ queryKey: catalogueKey });
      toast.success('GEO 数据库设置已保存');
    },
  });
  const sync = useMutation({
    mutationFn: syncGeoDataApi,
    onSuccess: () => {
      toast.success('已开始同步 GEO 数据库');
      void queryClient.invalidateQueries({ queryKey: catalogueKey });
    },
  });

  const hoursValue = Number(hours);
  const hoursInvalid = !/^\d+$/.test(hours) || hoursValue < 1 || hoursValue > 8760;
  const next: GeoSettings = {
    geo_auto_sync: autoSync,
    geo_sync_hours: hoursInvalid ? settings.geo_sync_hours : hoursValue,
  };
  const dirty =
    next.geo_auto_sync !== settings.geo_auto_sync ||
    next.geo_sync_hours !== settings.geo_sync_hours ||
    hours !== String(settings.geo_sync_hours);
  const error = hoursInvalid ? '同步间隔请输入 1–8760 的整数小时。' : save.error?.message;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (hoursInvalid || save.isPending) return;
    save.mutate(next);
  }

  return (
    <SettingsSection
      {...section}
      onSubmit={submit}
      footer={<SettingsFooter dirty={dirty} pending={save.isPending} error={error} onReset={onReset} />}
    >
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-4">
          <div className="min-w-0">
            <span id={`${hoursId}-auto`} className="text-13 font-medium text-fg">
              自动同步
            </span>
            <p className="text-12 text-fg-3">
              主控和 Agent 按此间隔更新。Agent 仅同步 GeoIP /
              GeoSite，每次启动均检查下载一次，缺失或来源变更也自动补齐；关闭后不定时更新，手动同步仍会通知 Agent。
            </p>
          </div>
          <Switch aria-labelledby={`${hoursId}-auto`} checked={autoSync} onChange={setAutoSync} />
        </div>
        {autoSync && (
          <Sentence>
            <span>每</span>
            <InlineInput
              id={hoursId}
              inputMode="numeric"
              value={hours}
              onChange={(e) => setHours(e.target.value)}
              aria-label="自动同步间隔（小时）"
              aria-invalid={hoursInvalid || undefined}
              className="text-center"
            />
            <span>小时同步一次</span>
          </Sentence>
        )}
      </div>

      {catalogue.data ? (
        <Catalogue catalogue={catalogue.data} onSync={() => sync.mutate()} syncPending={sync.isPending} />
      ) : (
        <SettingsQueryState
          pending={catalogue.isPending}
          error={catalogue.error}
          retrying={catalogue.isFetching}
          onRetry={() => void catalogue.refetch()}
          rows={1}
        />
      )}
    </SettingsSection>
  );
}

export function GeodataSection() {
  const settings = useQuery({ queryKey: settingsKey, queryFn: ({ signal }) => getGeoSettingsApi(signal) });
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
    <GeoForm
      key={`${seq}:${settings.data.geo_auto_sync}:${settings.data.geo_sync_hours}`}
      settings={settings.data}
      onReset={() => setSeq((n) => n + 1)}
    />
  );
}
