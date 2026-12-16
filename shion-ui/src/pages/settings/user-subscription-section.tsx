import { Radio } from '@base-ui/react/radio';
import { RadioGroup } from '@base-ui/react/radio-group';
import { RssIcon as Rss } from '@hugeicons/core-free-icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import {
  getUserSubscriptionSettingsApi,
  previewSubscriptionNodeNamesApi,
  saveUserSubscriptionSettingsApi,
  type UserSubscriptionSettings as TemplateSettings,
} from '@/apis/system-settings';
import { Pill } from '@/components/display/pill';
import { Notice } from '@/components/feedback/notice';
import { InlineInput, optionChip, optionIdle, optionOn, Sentence } from '@/components/form/compose';
import { RadioDot } from '@/components/form/controls';
import { Button } from '@/components/ui/button';
import { Input, Textarea } from '@/components/ui/input';
import { toast } from '@/components/ui/toast';
import { cn } from '@/lib/utils';
import { SettingsFooter, SettingsQueryState, SettingsSection, SettingsStatus } from '@/pages/settings/settings-section';
import { queryKeys } from '@/services/query-keys';

const queryKey = queryKeys.settings.userSubscription;

const section = {
  id: 'user-subscription',
  icon: Rss,
  title: '用户订阅',
  description: '配置订阅节点名称、外链有效期与 Clash 模板。',
} as const;

/** Labels for the built-in templates; unknown names fall back to the raw key. */
const templateInfo: Record<string, { label: string; detail: string; scope: string }> = {
  minimal: {
    label: '精简',
    detail: '仅保留节点选择、自动测速、广告拦截、私有网络、国内直连与国外代理。',
    scope: '7 个分组',
  },
  standard: {
    label: '标准',
    detail: '在精简基础上增加 AI、YouTube、Google、Microsoft、Apple、GitHub、Telegram 等常用服务。',
    scope: '14 个分组',
  },
  personal: {
    label: '个人',
    detail:
      '在标准版基础上增加 Gemini、Anthropic、ChatGPT、Grok 独立分组，并启用 Spotify、推特、云服务、支付平台与加密货币。',
    scope: '23 个分组',
  },
  full: {
    label: '完整',
    detail: '启用全部常规服务分组，覆盖流媒体、游戏、社交、开发与支付等，配置体积最大。',
    scope: '全部分组',
  },
};

function TemplateOption({ name, checked, current }: { name: string; checked: boolean; current: boolean }) {
  const info = templateInfo[name];
  return (
    <Radio.Root
      value={name}
      nativeButton
      render={<button type="button" />}
      className={cn(
        optionChip,
        'flex-col items-stretch gap-1.5 px-3 py-2.5 data-disabled:opacity-45',
        checked ? optionOn : optionIdle,
      )}
    >
      <span className="flex min-w-0 items-center gap-2">
        <RadioDot on={checked} />
        <span className="truncate text-13 font-medium text-fg">{info?.label ?? name}</span>
        <span className="font-mono text-11 text-fg-3">{name}</span>
        {current && (
          <Pill tone="teal" className="ml-auto">
            当前
          </Pill>
        )}
      </span>
      {info && (
        <>
          <span className="text-12 text-pretty text-fg-3">{info.detail}</span>
          <span className="text-11 text-fg-4">{info.scope}</span>
        </>
      )}
    </Radio.Root>
  );
}

function invalidAffix(value: string) {
  return value.length > 64 || Array.from(value).some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127);
}

function Form({ settings, onReset }: { settings: TemplateSettings; onReset: () => void }) {
  const cache = useQueryClient();
  const [template, setTemplate] = useState(settings.template);
  const [minutes, setMinutes] = useState(String(settings.link_minutes));
  const [nameTemplate, setNameTemplate] = useState(settings.node_name_template);
  const [prefix, setPrefix] = useState(settings.node_name_prefix);
  const [suffix, setSuffix] = useState(settings.node_name_suffix);
  const naming = { node_name_template: nameTemplate, node_name_prefix: prefix, node_name_suffix: suffix };
  const linkMinutes = Number(minutes);
  const invalid = !/^\d+$/.test(minutes) || linkMinutes < 0 || linkMinutes > 525600;
  const invalidName = !nameTemplate.trim() || nameTemplate.length > 4000;
  const invalidAffixes = invalidAffix(prefix) || invalidAffix(suffix);
  const preview = useMutation({ mutationFn: previewSubscriptionNodeNamesApi });
  const matchesPreview =
    preview.variables?.node_name_template === nameTemplate &&
    preview.variables.node_name_prefix === prefix &&
    preview.variables.node_name_suffix === suffix;
  const currentPreview = matchesPreview ? preview.data : undefined;
  const save = useMutation({
    meta: { inlineError: true },
    mutationFn: () => saveUserSubscriptionSettingsApi({ template, link_minutes: linkMinutes, ...naming }),
    onSuccess: (saved) => {
      cache.setQueryData(queryKey, saved);
      toast.success('用户订阅设置已保存');
    },
  });
  const dirty =
    template !== settings.template ||
    linkMinutes !== settings.link_minutes ||
    nameTemplate !== settings.node_name_template ||
    prefix !== settings.node_name_prefix ||
    suffix !== settings.node_name_suffix;
  const known = settings.templates.includes(settings.template);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!save.isPending && dirty && !invalid && !invalidName && !invalidAffixes) save.mutate();
  }

  return (
    <SettingsSection
      {...section}
      status={
        <SettingsStatus tone={known ? 'ok' : 'warn'}>
          {templateInfo[settings.template]?.label ?? settings.template}模板
        </SettingsStatus>
      }
      onSubmit={submit}
      footer={
        <SettingsFooter
          dirty={dirty}
          pending={save.isPending}
          error={
            invalid
              ? '有效期须为 0–525600 分钟的整数（0 表示不限制）。'
              : invalidName
                ? '节点名称模板须为 1–4000 字符。'
                : invalidAffixes
                  ? '节点名称前后缀各限 64 字符，不能包含换行或控制字符。'
                  : save.error?.message
          }
          message="有效期用于新生成或重新启用的外链，设为 0 表示长期有效。模板修改影响之后的导出。"
          onReset={onReset}
        />
      }
    >
      <div className="flex flex-col gap-2">
        <span className="text-12 font-medium text-fg-2">个人订阅外链有效期</span>
        <Sentence>
          <span>生成或重新启用后</span>
          <InlineInput
            inputMode="numeric"
            value={minutes}
            disabled={save.isPending}
            onChange={(event) => setMinutes(event.target.value)}
            aria-label="个人订阅外链有效期（分钟）"
            aria-invalid={invalid || undefined}
            className="w-20 text-center"
          />
          <span>{!invalid && linkMinutes === 0 ? '分钟（不限制，长期有效）' : '分钟过期'}</span>
        </Sentence>
        <p className="text-12 text-fg-3">
          默认 30 分钟，填 0
          表示不限制（长期有效）。设置有效期后，过期会拒绝订阅请求，用户需在“我的订阅”中手动重新启用；原地址不变，访问和重新读取不会续期。
        </p>
      </div>
      <fieldset disabled={save.isPending} className="flex min-w-0 flex-col gap-3">
        <legend className="mb-2 text-12 font-medium text-fg-2">节点名称模板</legend>
        <div className="grid gap-3 sm:grid-cols-2">
          <label htmlFor="node-name-prefix" className="flex min-w-0 flex-col gap-1.5 text-12 text-fg-2">
            节点名称前缀（可选）
            <Input
              id="node-name-prefix"
              value={prefix}
              onChange={(event) => setPrefix(event.target.value)}
              maxLength={64}
              placeholder="[Shion] "
              aria-invalid={invalidAffix(prefix) || undefined}
            />
          </label>
          <label htmlFor="node-name-suffix" className="flex min-w-0 flex-col gap-1.5 text-12 text-fg-2">
            节点名称后缀（可选）
            <Input
              id="node-name-suffix"
              value={suffix}
              onChange={(event) => setSuffix(event.target.value)}
              maxLength={64}
              placeholder=" - VIP"
              aria-invalid={invalidAffix(suffix) || undefined}
            />
          </label>
        </div>
        <Textarea
          value={nameTemplate}
          onChange={(event) => setNameTemplate(event.target.value)}
          rows={5}
          maxLength={4000}
          spellCheck={false}
          aria-label="Jinja2 节点名称模板"
          aria-invalid={invalidName || undefined}
          className="font-mono text-12"
        />
        <p className="text-12 text-fg-3">
          {'使用 {{ client.name }}、{{ region_index }}、{{ protocol }} 等变量。'}
          默认格式为 [服务商]国家01-协议（同地区自动按 01、02 递增，HY2/SS
          简写），国家为空时使用客户端名；无服务商时省略对应括号。compact 过滤器去掉空白和 ·。重名自动追加 [2]、[3]。
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={preview.isPending || invalidName || invalidAffixes}
            onClick={() => preview.mutate(naming)}
          >
            {preview.isPending ? '正在预览…' : '预览现有入站'}
          </Button>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            onClick={() => setNameTemplate(settings.node_name_default_template)}
          >
            使用默认模板
          </Button>
          <span className="text-12 text-fg-3">读取最多 3 个已发布入站，预览不保存设置。</span>
        </div>
        {matchesPreview && preview.error && <Notice tone="error">{preview.error.message}</Notice>}
        {currentPreview && (
          <div className="flex flex-col gap-2" aria-live="polite">
            {currentPreview.examples.length ? (
              currentPreview.examples.map((example) => (
                <div
                  key={`${example.source}:${example.entry}`}
                  className="min-w-0 rounded-control border border-line-subtle p-3"
                >
                  <p className="mb-1 text-12 break-all text-fg-3">
                    {example.source} [{example.entry}]
                  </p>
                  {example.names.map((name) => (
                    <p key={name} className="font-mono text-13 break-all whitespace-pre-wrap text-fg">
                      {name}
                    </p>
                  ))}
                </div>
              ))
            ) : (
              <Notice>暂无可预览的已发布入站。模板语法已校验，发布入站后可查看实际名称。</Notice>
            )}
            {currentPreview.warnings.map((warning) => (
              <Notice key={warning} tone="warn">
                {warning}
              </Notice>
            ))}
          </div>
        )}
        <details className="rounded-control border border-line-subtle px-3 py-2">
          <summary className="cursor-pointer text-12 font-medium text-fg-2">可用变量与语法</summary>
          <p className="my-2 text-12 text-fg-3">
            client 为入站所属客户端。可用过滤器：upper、lower、trim、default、replace、compact。支持
            if、比较与条件表达式；不提供凭据或密钥字段。
          </p>
          <p className="mb-2 text-12 text-fg-3">
            {
              '可选字段缺失时为空；例如 {{ client.city | default("未知", true) }}。结果须为单行 1–200 字符，多行模板可用 {%- 和 -%} 控制空白。'
            }
          </p>
          <dl className="grid max-h-64 gap-2 overflow-y-auto sm:grid-cols-2">
            {Object.entries(settings.node_name_variables).map(([key, label]) => (
              <div key={key} className="min-w-0">
                <dt className="font-mono text-12 break-all text-fg">{key}</dt>
                <dd className="text-12 text-fg-3">{label}</dd>
              </div>
            ))}
          </dl>
        </details>
      </fieldset>
      {settings.templates.length ? (
        <RadioGroup
          value={template}
          onValueChange={(value) => setTemplate(value as TemplateSettings['template'])}
          disabled={save.isPending}
          aria-label="用户默认订阅模板"
          className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4"
        >
          {settings.templates.map((name) => (
            <TemplateOption key={name} name={name} checked={template === name} current={settings.template === name} />
          ))}
        </RadioGroup>
      ) : (
        <Notice tone="warn">主控没有可用的内置模板。</Notice>
      )}
      {!known && settings.templates.length > 0 && (
        <Notice tone="warn">当前保存的模板 “{settings.template}” 已不存在，请重新选择并保存。</Notice>
      )}
    </SettingsSection>
  );
}

export function UserSubscriptionSettings() {
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => getUserSubscriptionSettingsApi(signal),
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
    <Form
      key={JSON.stringify([
        seq,
        query.data.template,
        query.data.link_minutes,
        query.data.node_name_template,
        query.data.node_name_prefix,
        query.data.node_name_suffix,
      ])}
      settings={query.data}
      onReset={() => setSeq((n) => n + 1)}
    />
  );
}
