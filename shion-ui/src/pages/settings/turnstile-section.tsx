import {
  ArrowUpRight01Icon as ArrowUpRight,
  EyeIcon as Eye,
  EyeOffIcon as EyeOff,
  GlobeIcon as Globe,
  KeyRoundIcon as KeyRound,
  ShieldCheckIcon,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useId, useState } from 'react';
import { getTurnstileSettingsApi, saveTurnstileSettingsApi, type TurnstileSettings } from '@/apis/system-settings';
import { Pill } from '@/components/display/pill';
import { Notice } from '@/components/feedback/notice';
import { IconButton } from '@/components/ui/button';
import { IconInput } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { toast } from '@/components/ui/toast';
import { SettingsFooter, SettingsQueryState, SettingsSection, SettingsStatus } from '@/pages/settings/settings-section';
import { queryKeys } from '@/services/query-keys';
import { useAuthStore } from '@/stores/auth';
import { notifyAuthChange } from '@/utils/auth';
import { errorMessage } from '@/utils/errors';

const section = {
  id: 'turnstile',
  icon: ShieldCheckIcon,
  title: 'Turnstile 人机验证',
  description: '后台密码登录前要求通过 Cloudflare Turnstile 校验，拦截自动化撞库与暴力破解。',
} as const;

const queryKey = queryKeys.settings.turnstile;
const DASHBOARD_URL = 'https://dash.cloudflare.com/?to=/:account/turnstile';

function TurnstileStatus({ value }: { value: TurnstileSettings }) {
  if (value.enabled) return <SettingsStatus tone="ok">已启用</SettingsStatus>;
  if (value.site_key && value.secret_configured) return <SettingsStatus tone="idle">已配置，未启用</SettingsStatus>;
  return <SettingsStatus tone="idle">未启用</SettingsStatus>;
}

function TurnstileForm({ value, onReset }: { value: TurnstileSettings; onReset: () => void }) {
  const id = useId();
  const client = useQueryClient();
  const [enabled, setEnabled] = useState(value.enabled);
  const [site, setSite] = useState(value.site_key);
  const [secret, setSecret] = useState('');
  const [reveal, setReveal] = useState(false);

  const mutation = useMutation({
    meta: { inlineError: true },
    mutationFn: saveTurnstileSettingsApi,
    onSuccess: ({ sessions_revoked, ...settings }) => {
      setSecret('');
      if (sessions_revoked) {
        useAuthStore.getState().forget('expired');
        notifyAuthChange();
        toast.success('设置已生效，请重新登录');
      } else {
        client.setQueryData(queryKey, settings);
        toast.success('Turnstile 设置已保存');
      }
    },
  });

  const saving = mutation.isPending;
  const siteMissing = enabled && !site.trim();
  const secretMissing = enabled && !value.secret_configured && !secret.trim();
  const invalid = siteMissing || secretMissing;
  const toggled = enabled !== value.enabled;
  const dirty = toggled || site.trim() !== value.site_key || Boolean(secret.trim());

  function save(event: FormEvent) {
    event.preventDefault();
    if (invalid || saving || !dirty) return;
    mutation.mutate({
      enabled,
      site_key: site.trim(),
      secret_key: secret.trim() || undefined,
      revision: value.revision,
    });
  }

  const validationError =
    siteMissing && secretMissing
      ? '启用前请填写 Site Key 和 Secret Key。'
      : siteMissing
        ? '启用前请填写 Site Key。'
        : secretMissing
          ? '启用前请填写 Secret Key。'
          : undefined;

  return (
    <SettingsSection
      {...section}
      status={<TurnstileStatus value={value} />}
      onSubmit={save}
      footer={
        <SettingsFooter
          dirty={dirty}
          pending={saving}
          invalid={invalid}
          error={validationError ?? (mutation.error ? errorMessage(mutation.error, '保存失败') : undefined)}
          message={value.enabled ? '登录页正在使用当前密钥校验。' : undefined}
          onReset={onReset}
        />
      }
    >
      <div className="flex items-center justify-between gap-4 rounded-control bg-inset/60 px-3.5 py-3 shadow-[inset_0_0_0_1px_var(--line-subtle)]">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span id={`${id}-enabled-label`} className="text-13 font-medium text-fg">
              登录人机验证
            </span>
            {toggled ? (
              <Pill tone="accent">{enabled ? '保存后启用' : '保存后停用'}</Pill>
            ) : enabled ? (
              <Pill tone="teal">生效中</Pill>
            ) : null}
          </div>
          <p className="mt-0.5 text-12 text-fg-3">
            {enabled
              ? '后台密码登录需先通过 Turnstile 验证（多数情况无需手动操作），令牌由服务端校验。'
              : '开启后，后台登录页将加载 Turnstile 组件并在服务端校验令牌。'}
          </p>
        </div>
        <Switch aria-labelledby={`${id}-enabled-label`} checked={enabled} onChange={setEnabled} disabled={saving} />
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-1.5">
          <div className="flex items-center gap-2">
            <label htmlFor={`${id}-site`} className="text-12 font-medium text-fg-2">
              Site Key
            </label>
            <Pill>公开</Pill>
          </div>
          <IconInput
            id={`${id}-site`}
            icon={Globe}
            maxLength={256}
            autoComplete="off"
            spellCheck={false}
            value={site}
            onChange={(e) => setSite(e.target.value)}
            disabled={saving}
            placeholder="0x4AAAAAAA…"
            aria-invalid={siteMissing || undefined}
            className="font-mono text-12"
          />
          <p className="text-12 text-fg-3">嵌入登录页，用于渲染验证组件。</p>
        </div>

        <div className="flex min-w-0 flex-col gap-1.5">
          <div className="flex items-center gap-2">
            <label htmlFor={`${id}-secret`} className="text-12 font-medium text-fg-2">
              Secret Key
            </label>
            {secret.trim() ? (
              <Pill tone="accent">将替换</Pill>
            ) : value.secret_configured ? (
              <Pill tone="teal">已配置</Pill>
            ) : (
              <Pill tone={enabled ? 'amber' : 'neutral'}>未配置</Pill>
            )}
          </div>
          <IconInput
            id={`${id}-secret`}
            icon={KeyRound}
            type={reveal ? 'text' : 'password'}
            maxLength={256}
            autoComplete="new-password"
            spellCheck={false}
            value={secret}
            onChange={(e) => setSecret(e.target.value)}
            disabled={saving}
            placeholder={value.secret_configured ? '••••••••••••（留空保持不变）' : '输入 Secret Key'}
            aria-invalid={secretMissing || undefined}
            className="font-mono text-12"
            trailing={
              <IconButton
                size="xs"
                label={reveal ? '隐藏密钥' : '显示密钥'}
                title={reveal ? '隐藏密钥' : '显示密钥'}
                aria-pressed={reveal}
                disabled={!secret}
                onClick={() => setReveal((v) => !v)}
              >
                <HugeiconsIcon aria-hidden="true" icon={reveal ? EyeOff : Eye} strokeWidth={1.5} />
              </IconButton>
            }
          />
          <p className="text-12 text-fg-3">
            {value.secret_configured
              ? '加密保存且不回显；留空保留当前密钥，填写则替换。'
              : '仅用于服务端校验，加密保存且不回显。'}
          </p>
        </div>
      </div>

      {toggled ? (
        <Notice tone="warn" title="保存后将退出所有会话">
          {enabled ? '启用' : '停用'}人机验证会让所有后台与订阅门户会话立即失效（含当前会话），保存后需重新登录。
        </Notice>
      ) : (
        <Notice
          title="获取密钥"
          action={
            <a
              href={DASHBOARD_URL}
              target="_blank"
              rel="noreferrer noopener"
              className="inline-flex items-center gap-1 rounded-xs text-12 font-medium whitespace-nowrap text-accent-text outline-none hover:underline"
            >
              Cloudflare 控制台
              <HugeiconsIcon aria-hidden="true" icon={ArrowUpRight} className="size-3" strokeWidth={2} />
            </a>
          }
        >
          在 Turnstile 中添加站点，主机名填写后台访问域名，组件模式建议选「托管」，然后复制两枚密钥填入上方。
        </Notice>
      )}
    </SettingsSection>
  );
}

export function TurnstileSection() {
  const query = useQuery({ queryKey, queryFn: ({ signal }) => getTurnstileSettingsApi(signal) });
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
    <TurnstileForm
      key={`${seq}:${query.data.revision}`}
      value={query.data}
      onReset={() => setSeq((value) => value + 1)}
    />
  );
}
