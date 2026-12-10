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
import { IconInput, InlineInput, Sentence } from '@/components/form/compose';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Switch } from '@/components/ui/switch';
import { toast } from '@/components/ui/toast';
import { cn } from '@/lib/utils';
import {
  DEFAULT_GITHUB_PROXY,
  GITHUB_PROXIES,
  inspectGeoProxyState,
  proxyLabel,
  rewriteGeoUrlWithProxy,
} from '@/pages/settings/data/geodata-proxy';
import { SettingsField, SettingsFooter, SettingsQueryState, SettingsSection } from '@/pages/settings/settings-section';
import { queryKeys } from '@/services/query-keys';
import { formatDateTime, relativeTime } from '@/utils/format';

const settingsKey = queryKeys.settings.geodata;
const catalogueKey = queryKeys.settings.geoCatalogue;

const section = {
  id: 'geodata',
  icon: Database,
  title: 'GEO 数据库',
  description: '节点地区识别与规则分类使用的 GeoIP / GeoSite 数据，主控下载后保存在本地数据目录。',
} as const;

type GeoUrlField = 'geoip_url' | 'geosite_url' | 'geoip_city_url';

const kinds: { kind: GeoKind; field: GeoUrlField; label: string; icon: typeof Globe2; placeholder: string }[] = [
  { kind: 'geoip', field: 'geoip_url', label: 'GeoIP', icon: Globe2, placeholder: 'geoip.dat 下载地址' },
  { kind: 'geosite', field: 'geosite_url', label: 'GeoSite', icon: Tags, placeholder: 'geosite.dat 下载地址' },
  {
    kind: 'geoip_city',
    field: 'geoip_city_url',
    label: '城市库',
    icon: MapPin,
    placeholder: 'GeoLite2-City.mmdb 下载地址',
  },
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
              ) : !file?.configured ? (
                <span className="text-12 text-fg-3">未配置下载地址</span>
              ) : ready && file.updated_at ? (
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
  const [draft, setDraft] = useState(settings);
  const [hours, setHours] = useState(String(settings.geo_sync_hours));
  const [preferredProxy, setPreferredProxy] = useState<string>(
    () =>
      inspectGeoProxyState([settings.geoip_url, settings.geosite_url, settings.geoip_city_url]).detectedPrefix ??
      DEFAULT_GITHUB_PROXY,
  );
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

  const proxyState = inspectGeoProxyState([draft.geoip_url, draft.geosite_url, draft.geoip_city_url]);
  const selectedProxy =
    proxyState.activePrefix ?? (proxyState.mixed ? proxyState.detectedPrefix : null) ?? preferredProxy;
  const proxyActive = proxyState.activePrefix !== null;

  function applyProxy(prefix: string | null) {
    setDraft((d) => ({
      ...d,
      geoip_url: rewriteGeoUrlWithProxy(d.geoip_url, prefix),
      geosite_url: rewriteGeoUrlWithProxy(d.geosite_url, prefix),
      geoip_city_url: rewriteGeoUrlWithProxy(d.geoip_city_url, prefix),
    }));
  }

  function selectProxy(prefix: string) {
    setPreferredProxy(prefix);
    if (proxyActive || proxyState.mixed) {
      applyProxy(prefix);
    }
  }

  const hoursValue = Number(hours);
  const hoursInvalid = !/^\d+$/.test(hours) || hoursValue < 1 || hoursValue > 8760;
  const next: GeoSettings = {
    geoip_url: draft.geoip_url.trim(),
    geosite_url: draft.geosite_url.trim(),
    geoip_city_url: draft.geoip_city_url.trim(),
    geo_auto_sync: draft.geo_auto_sync,
    geo_sync_hours: hoursInvalid ? settings.geo_sync_hours : hoursValue,
  };
  const noSource = !next.geoip_url && !next.geosite_url && !next.geoip_city_url;
  const dirty =
    (Object.keys(next) as (keyof GeoSettings)[]).some((key) => next[key] !== settings[key]) ||
    hours !== String(settings.geo_sync_hours);
  const error = hoursInvalid
    ? '同步间隔请输入 1–8760 的整数小时。'
    : next.geo_auto_sync && noSource
      ? '开启自动同步需要至少一个下载地址。'
      : save.error?.message;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (hoursInvalid || (next.geo_auto_sync && noSource) || save.isPending) return;
    save.mutate(next);
  }

  return (
    <SettingsSection
      {...section}
      onSubmit={submit}
      footer={<SettingsFooter dirty={dirty} pending={save.isPending} error={error} onReset={onReset} />}
    >
      <SettingsField label="下载地址" hint="留空的数据库不会下载；地址需为不含账号密码的 HTTP(S) 链接。">
        <div className="flex flex-col gap-2">
          {kinds.map(({ field, label, icon, placeholder }) => (
            <IconInput
              key={field}
              icon={icon}
              type="url"
              value={draft[field]}
              onChange={(e) => setDraft((d) => ({ ...d, [field]: e.target.value }))}
              placeholder={placeholder}
              aria-label={`${label}下载地址`}
              spellCheck={false}
              inputClassName="font-mono text-12"
            />
          ))}
        </div>

        <div className="mt-1 flex flex-col gap-2 rounded-control bg-inset/60 p-3 shadow-[inset_0_0_0_1px_var(--line-subtle)]">
          <div className="flex items-center justify-between gap-3">
            <label
              htmlFor={`${hoursId}-proxy`}
              className={cn(
                'flex min-w-0 items-center gap-2 text-13 font-medium select-none',
                proxyState.hasGitHubUrl ? 'cursor-pointer text-fg' : 'cursor-not-allowed text-fg-3',
              )}
            >
              <Checkbox
                id={`${hoursId}-proxy`}
                checked={proxyActive}
                indeterminate={proxyState.mixed}
                disabled={!proxyState.hasGitHubUrl}
                onCheckedChange={(checked) => applyProxy(checked ? selectedProxy : null)}
              />
              <span>GitHub 代理加速</span>
            </label>
            <span className="font-mono text-11 text-fg-3">
              {proxyActive ? proxyLabel(proxyState.activePrefix) : proxyState.mixed ? '部分使用代理' : '直连'}
            </span>
          </div>

          <fieldset className="flex flex-wrap gap-1.5 border-0 p-0" aria-label="常用 GitHub 代理">
            {GITHUB_PROXIES.map((proxy) => {
              const selected = selectedProxy === proxy.prefix;
              return (
                <button
                  key={proxy.id}
                  type="button"
                  aria-pressed={selected}
                  disabled={!proxyState.hasGitHubUrl}
                  onClick={() => selectProxy(proxy.prefix)}
                  className={cn(
                    'inline-flex h-6 items-center rounded-pill px-2.5 font-mono text-11 transition-colors outline-none',
                    'focus-visible:outline-2 focus-visible:outline-[var(--focus)] focus-visible:outline-solid',
                    'disabled:pointer-events-none disabled:opacity-45',
                    selected && proxyActive
                      ? 'bg-accent text-on-accent shadow-[0_1px_2px_rgb(0_0_0/0.12)]'
                      : selected
                        ? 'bg-raised text-fg shadow-[inset_0_0_0_1px_var(--line-strong)]'
                        : 'bg-raised/60 text-fg-3 shadow-[inset_0_0_0_1px_var(--line-subtle)] hover:text-fg-2',
                  )}
                >
                  {proxy.label}
                </button>
              );
            })}
          </fieldset>

          <p className="text-11 text-fg-3">
            {proxyState.hasGitHubUrl
              ? '勾选或切换代理将直接修改上方 GitHub 下载地址前缀，点击保存后生效。'
              : '当前下载地址中没有 GitHub 链接，无需代理加速。'}
          </p>
        </div>
      </SettingsField>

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
          <Switch
            aria-labelledby={`${hoursId}-auto`}
            checked={draft.geo_auto_sync}
            onChange={(checked) => setDraft((d) => ({ ...d, geo_auto_sync: checked }))}
          />
        </div>
        {draft.geo_auto_sync && (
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
          rows={4}
        />
      </SettingsSection>
    );
  return <GeoForm key={seq} settings={settings.data} onReset={() => setSeq((n) => n + 1)} />;
}
