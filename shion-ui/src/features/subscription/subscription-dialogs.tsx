import {
  Copy01Icon as Copy,
  Link01Icon as LinkIcon,
  RefreshIcon as Refresh,
  SparklesIcon as Sparkles,
  TextIcon as TextMatch,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon, type IconSvgElement } from '@hugeicons/react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useId, useState } from 'react';
import {
  getClashMetaApi,
  resetSubscriptionLinkApi,
  type SubscriptionSummary,
  updateSubscriptionApi,
} from '@/apis/clash';
import { getClashSettingsApi, updateClashSettingsApi } from '@/apis/system-settings';
import { ConfirmPopover } from '@/components/feedback/confirm-popover';
import { Notice } from '@/components/feedback/notice';
import {
  ComposeCard,
  ComposeForm,
  ComposeHeader,
  ComposeSection,
  ComposeTitle,
  optionChip,
  optionIdle,
  optionOn,
  StatusToggle,
  SubmitKbd,
} from '@/components/form/compose';
import { FormDialogFooter, RadioDot, SelectMenu } from '@/components/form/controls';
import { FormDialogBody, FormDialogContent } from '@/components/form/form-dialog';
import { SwitchField } from '@/components/form/option-fields';
import { Button, IconButton } from '@/components/ui/button';
import { DialogContent, DialogDescription, DialogHeader, DialogRoot, DialogTitle } from '@/components/ui/dialog';
import { toast } from '@/components/ui/toast';
import { AutoUpdateIntervalField } from '@/features/subscription/auto-update-interval-field';
import { CdnPrefixControls, RuleProviderDirectSwitch } from '@/features/subscription/cdn-fields';
import { resolveLinkFormats } from '@/features/subscription/links';
import { useRetained } from '@/hooks/use-dialog-content';
import { cn } from '@/lib/utils';
import { queryKeys } from '@/services/query-keys';
import {
  AUTO_UPDATE_DEFAULT_HOURS,
  AUTO_UPDATE_MIN_HOURS,
  formatHours,
  parseIntervalHours,
} from '@/services/subscription';
import { DEFAULT_CDN_PREFIX, normalizeCdnPrefix, validateCdnPrefix } from '@/utils/cdn';
import { copyText } from '@/utils/clipboard';
import { formatDateTime, relativeTime } from '@/utils/format';

const noticeClass =
  'rounded-pill shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--data-amber)_25%,transparent)] bg-amber/10 px-3 py-2 text-12 leading-relaxed text-amber';

const matchingOptions: { value: boolean; icon: IconSvgElement; title: string; hint: string }[] = [
  {
    value: true,
    icon: Sparkles,
    title: '智能匹配',
    hint: '按服务器、端口与协议对应回原节点，机场改名后保留改名、删除标记与分组引用。',
  },
  {
    value: false,
    icon: TextMatch,
    title: '按名称匹配',
    hint: '只按节点名称精确对应，名称变化的节点会被当作新节点。',
  },
];

function SettingsForm({ subscription, onDone }: { subscription: SubscriptionSummary; onDone: () => void }) {
  const cdnInputId = useId();
  const queryClient = useQueryClient();
  const meta = useQuery({
    queryKey: queryKeys.clash.meta,
    queryFn: ({ signal }) => getClashMetaApi(signal),
    staleTime: Number.POSITIVE_INFINITY,
  });
  const presets = meta.data?.cdnPresets ?? [];
  const defaultPrefix = presets[0]?.prefix ?? DEFAULT_CDN_PREFIX;
  const state = subscription.autoUpdateState;
  const previous = subscription.autoUpdateInterval ?? state.disabledPreviousInterval;
  const [name, setName] = useState(subscription.name);
  const [expectedVersion] = useState(subscription.version);
  const [smart, setSmart] = useState(subscription.smartNodeMatchingEnabled !== false);
  const [cdnEnabled, setCdnEnabled] = useState(subscription.cdn?.enabled === true);
  const [cdnBaseUrl, setCdnBaseUrl] = useState(subscription.cdn?.baseUrl || defaultPrefix);
  const [cdnDirectDownload, setCdnDirectDownload] = useState(subscription.cdn?.directDownload === true);
  const [auto, setAuto] = useState(subscription.autoUpdateInterval !== null);
  const [hours, setHours] = useState(formatHours(previous ? previous / 3600 : AUTO_UPDATE_DEFAULT_HOURS));
  const [formatTarget, setFormatTarget] = useState<string>('');
  const [touched, setTouched] = useState(false);
  const formats = resolveLinkFormats(subscription.formats, subscription.subscriptionUrl);
  const activeFormat = formats.find((item) => item.target === formatTarget) ?? formats[0];
  const activeUrl = activeFormat?.url ?? subscription.subscriptionUrl;
  const interval = parseIntervalHours(hours);
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.clash.subscriptions });
    void queryClient.invalidateQueries({ queryKey: queryKeys.clash.subscription(subscription.id) });
  };

  const save = useMutation({
    meta: { inlineError: true },
    mutationFn: () =>
      updateSubscriptionApi(subscription.id, {
        expectedVersion,
        name: name.trim(),
        smartNodeMatchingEnabled: smart,
        cdn: {
          enabled: cdnEnabled,
          baseUrl: normalizeCdnPrefix(cdnBaseUrl),
          directDownload: cdnDirectDownload,
        },
        autoUpdateInterval: auto && 'seconds' in interval ? interval.seconds : null,
      }),
    onSuccess: () => {
      void invalidate();
      toast.success('订阅设置已保存', { description: name.trim() });
      onDone();
    },
  });
  const reset = useMutation({
    mutationFn: () => resetSubscriptionLinkApi(subscription.id, subscription.token),
    onSuccess: () => {
      void invalidate();
      toast.success('订阅链接已重置', { description: '请重新复制链接并更新代理软件中的订阅。' });
    },
  });
  const busy = save.isPending || reset.isPending;

  const trimmed = name.trim();
  const nameError = !trimmed ? '请填写订阅名称。' : trimmed.length > 100 ? '订阅名称最多 100 字。' : null;
  const intervalError = auto && 'error' in interval ? `自动更新间隔：${interval.error}。` : null;
  const cdnError = validateCdnPrefix(cdnBaseUrl, cdnEnabled) || null;
  const firstError = nameError ?? intervalError ?? cdnError;
  const errorText = (touched && firstError) || save.error?.message;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setTouched(true);
    if (busy || firstError) return;
    save.mutate();
  };

  const modeTail = smart ? '智能匹配节点' : '按名称匹配节点';
  const summary = auto
    ? 'seconds' in interval
      ? `每 ${formatHours(interval.seconds / 3600)} 小时自动更新 · ${modeTail}`
      : '请填写有效的更新间隔'
    : `仅手动刷新 · ${modeTail}`;

  return (
    <ComposeForm onSubmit={submit}>
      <FormDialogBody>
        <ComposeHeader
          title="订阅设置"
          description={
            <>
              {subscription.nodeCount} 个节点 · {subscription.sourceCount} 个导入源
              {subscription.lastUpdatedAt && (
                <span title={formatDateTime(subscription.lastUpdatedAt)}>
                  {' '}
                  · {relativeTime(subscription.lastUpdatedAt)}更新
                </span>
              )}
              。节点、代理组与规则请在配置生成器中编辑。
            </>
          }
        />

        <ComposeCard>
          <ComposeTitle
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={100}
            placeholder="订阅名称，例如 我的配置"
            aria-label="订阅名称"
            aria-invalid={touched && nameError ? true : undefined}
            disabled={busy}
            autoFocus
          />
          <div className="flex min-w-0 items-center gap-2 border-t border-line-subtle py-1 pr-1 pl-3">
            <HugeiconsIcon icon={LinkIcon} className="size-3.5 shrink-0 text-fg-3" strokeWidth={1.75} aria-hidden />
            {formats.length > 1 && activeFormat && (
              <SelectMenu
                ariaLabel="客户端格式"
                value={activeFormat.target}
                onChange={setFormatTarget}
                className="h-6 w-36 shrink-0 text-12"
                options={formats.map((item) => ({ value: item.target, label: item.name }))}
              />
            )}
            <span className="min-w-0 flex-1 truncate font-mono text-12 text-fg-3 select-all" title={activeUrl}>
              {activeUrl}
            </span>
            <IconButton
              size="xs"
              label="复制订阅链接"
              title="复制"
              onClick={() => void copyText(activeUrl, activeFormat ? `${activeFormat.name} 订阅链接` : '订阅链接')}
            >
              <HugeiconsIcon aria-hidden="true" icon={Copy} strokeWidth={1.5} />
            </IconButton>
            <ConfirmPopover
              variant="destructive"
              title="重置订阅链接？"
              description="旧链接会立即失效。重置后，请在代理软件中换成新链接。"
              confirmText="重置链接"
              onConfirm={() => reset.mutateAsync().catch(() => undefined)}
              trigger={
                <IconButton size="xs" label="重置订阅链接" title="重置链接" disabled={busy}>
                  <HugeiconsIcon aria-hidden="true" icon={Refresh} strokeWidth={1.5} />
                </IconButton>
              }
            />
          </div>
        </ComposeCard>

        <ComposeSection
          label="自动更新"
          help={`按创建时间计时，最小间隔 ${AUTO_UPDATE_MIN_HOURS} 小时。更新失败时保留上次可用的配置。`}
          aside={
            <StatusToggle
              checked={auto}
              onCheckedChange={(next) => {
                setAuto(next);
                setTouched(false);
              }}
              label="定时从订阅源自动更新"
              on="自动更新"
              off="手动更新"
            />
          }
        >
          {auto ? (
            <AutoUpdateIntervalField
              layout="inline"
              hours={hours}
              onChange={setHours}
              disabled={busy}
              error={'error' in interval ? interval.error : undefined}
            />
          ) : (
            <p className="text-13 text-fg-3">只在手动刷新时从订阅源拉取节点，代理软件拉取的始终是上次生成的配置。</p>
          )}
          {!auto && state.disabledAt && state.disabledReason && (
            <Notice tone="warn" title="自动更新曾被系统关闭">
              {state.disabledReason}。当前可用配置仍会保留；检查订阅 URL 后可重新开启。
            </Notice>
          )}
        </ComposeSection>

        <ComposeSection
          label="CDN 加速"
          help="开启后生成的配置与预览会直接为 GitHub 链接添加加速前缀，并可设置规则集直连下载；不影响模板与原始导入源。"
          aside={
            <StatusToggle
              checked={cdnEnabled}
              onCheckedChange={(next) => {
                setCdnEnabled(next);
                if (next && !cdnBaseUrl.trim()) setCdnBaseUrl(defaultPrefix);
                setTouched(false);
              }}
              label="启用 GitHub 链接 CDN 加速"
              on="已开启"
              off="直连"
            />
          }
        >
          <CdnPrefixControls
            id={cdnInputId}
            label="加速地址前缀"
            hint="可选内置公共加速节点，也可填入自建 HTTPS GitHub 反代前缀（自动补齐末尾斜杠）。"
            presets={presets}
            enabled={cdnEnabled}
            baseUrl={cdnBaseUrl}
            disabled={busy}
            invalid={touched && Boolean(cdnError)}
            onSelectPreset={(prefix) => {
              setCdnBaseUrl(prefix);
              if (!cdnEnabled) setCdnEnabled(true);
            }}
            onChangeUrl={setCdnBaseUrl}
          />
          <RuleProviderDirectSwitch
            id={cdnInputId}
            checked={cdnDirectDownload}
            disabled={busy}
            onChange={setCdnDirectDownload}
          />
        </ComposeSection>

        <ComposeSection label="节点匹配" help="自动或手动更新订阅源时，如何把新拉取的节点对应回已编辑的节点。">
          <div role="radiogroup" aria-label="节点匹配方式" className="grid gap-1.5 sm:grid-cols-2">
            {matchingOptions.map((option) => {
              const on = smart === option.value;
              return (
                // biome-ignore lint/a11y/useSemanticElements: 卡片式单选按钮，沿用 button + role=radio 的 ARIA 模式
                <button
                  key={option.title}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  disabled={busy}
                  onClick={() => setSmart(option.value)}
                  className={cn(optionChip, 'items-start gap-2.5 px-3 py-2.5', on ? optionOn : optionIdle)}
                >
                  <RadioDot on={on} />
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="flex items-center gap-1.5 text-13 font-medium text-fg">
                      <HugeiconsIcon
                        icon={option.icon}
                        className={cn('size-3.5', on ? 'text-accent-text' : 'text-fg-3')}
                        strokeWidth={1.75}
                        aria-hidden
                      />
                      {option.title}
                    </span>
                    <span className="text-12 leading-relaxed text-fg-3">{option.hint}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </ComposeSection>
      </FormDialogBody>
      <FormDialogFooter error={errorText || undefined} message={summary}>
        <Button type="button" variant="ghost" size="sm" onClick={onDone} disabled={busy}>
          取消
        </Button>
        <Button type="submit" size="sm" variant="primary" disabled={busy}>
          {save.isPending ? '保存中…' : '保存'}
          <SubmitKbd />
        </Button>
      </FormDialogFooter>
    </ComposeForm>
  );
}

export function SubscriptionSettingsDialog({
  subscription,
  onOpenChange,
}: {
  subscription: SubscriptionSummary | null;
  onOpenChange: (open: boolean) => void;
}) {
  const shown = useRetained(subscription);
  return (
    <DialogRoot open={subscription !== null} onOpenChange={onOpenChange}>
      <FormDialogContent className="sm:max-w-140">
        {shown && <SettingsForm key={shown.id} subscription={shown} onDone={() => onOpenChange(false)} />}
      </FormDialogContent>
    </DialogRoot>
  );
}

/** 订阅源安全开关：默认拒绝访问内网地址，防止服务端请求伪造。我的订阅弹窗与系统设置页共用。 */
export function SourceSecurityFields({ enabled = true }: { enabled?: boolean }) {
  const queryClient = useQueryClient();
  const settings = useQuery({
    queryKey: queryKeys.clash.settings,
    queryFn: ({ signal }) => getClashSettingsApi(signal),
    enabled,
  });
  const save = useMutation({
    mutationFn: (allow: boolean) => updateClashSettingsApi(allow),
    onSuccess: (data) => {
      queryClient.setQueryData(queryKeys.clash.settings, data);
      toast.success(data.allowUnsafeSubscriptionSources ? '已允许访问内网订阅源' : '已恢复内网地址拦截');
    },
  });
  const allow = settings.data?.allowUnsafeSubscriptionSources ?? false;
  return (
    <div className="flex flex-col gap-3">
      <SwitchField
        label="允许内网与本机订阅源"
        description="需要从本机或内网地址导入 Clash 订阅源时开启。"
        checked={allow}
        disabled={settings.isPending || save.isPending}
        onCheckedChange={(next) => save.mutate(next)}
      />
      {allow && <div className={noticeClass}>已允许访问内网订阅源：请确认只导入可信的订阅链接。</div>}
      {settings.error && (
        <p className="flex items-center gap-2 text-12 text-rose" role="alert">
          {settings.error.message}
          <Button variant="outline" size="xs" onClick={() => void settings.refetch()}>
            重试
          </Button>
        </p>
      )}
    </div>
  );
}

export function SourceSecurityDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <DialogRoot open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85dvh] sm:max-w-md">
        <DialogHeader>
          <DialogTitle>订阅源安全</DialogTitle>
          <DialogDescription>
            拉取订阅链接时默认拦截 localhost、内网与保留地址，并校验 DNS 解析结果，避免被用来探测内网服务。
          </DialogDescription>
        </DialogHeader>
        <div className="py-2">
          <SourceSecurityFields enabled={open} />
        </div>
      </DialogContent>
    </DialogRoot>
  );
}
