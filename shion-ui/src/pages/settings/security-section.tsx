import { ShieldCheckIcon } from '@hugeicons/core-free-icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useId, useState } from 'react';
import { getSecuritySettingsApi, type SecuritySettings, saveSecuritySettingsApi } from '@/apis/system-settings';
import { InlineInput } from '@/components/form/compose';
import { Switch } from '@/components/ui/switch';
import { toast } from '@/components/ui/toast';
import { SettingsFooter, SettingsQueryState, SettingsSection } from '@/pages/settings/settings-section';
import { queryKeys } from '@/services/query-keys';
import { errorMessage } from '@/utils/errors';

const queryKey = queryKeys.settings.security;
const section = {
  id: 'security',
  icon: ShieldCheckIcon,
  title: '登录与外链安全',
  description: '限制密码尝试和公开订阅访问，保存后立即生效。已有登录会话不受影响。',
};
const fields = [
  { key: 'login_ip_failures', label: '同一 IP 失败次数', max: 1000 },
  { key: 'login_pair_failures', label: '同一 IP 对同一账号失败次数', max: 1000 },
  { key: 'login_account_failures', label: '同一账号跨 IP 失败次数', max: 1000 },
  { key: 'external_ip_requests', label: '同一 IP 每分钟请求数', max: 10000 },
  { key: 'external_link_requests', label: '同一外链每分钟请求数', max: 10000 },
] as const;
type NumericKey = (typeof fields)[number]['key'];

function SecurityForm({ value, onReset }: { value: SecuritySettings; onReset: () => void }) {
  const id = useId();
  const client = useQueryClient();
  const [login, setLogin] = useState(value.login_enabled);
  const [external, setExternal] = useState(value.external_enabled);
  const [numbers, setNumbers] = useState(
    () => Object.fromEntries(fields.map(({ key }) => [key, String(value[key])])) as Record<NumericKey, string>,
  );
  const [error, setError] = useState('');
  const mutation = useMutation({
    mutationFn: saveSecuritySettingsApi,
    onSuccess: (saved) => {
      client.setQueryData(queryKey, saved);
      toast.success('安全设置已保存');
    },
    onError: (e) => setError(errorMessage(e, '保存失败')),
  });
  const saving = mutation.isPending;
  const invalid = fields.find(
    ({ key, max }) => !/^\d+$/.test(numbers[key]) || Number(numbers[key]) < 1 || Number(numbers[key]) > max,
  );
  const dirty =
    login !== value.login_enabled ||
    external !== value.external_enabled ||
    fields.some(({ key }) => numbers[key] !== String(value[key]));

  function save(event: FormEvent) {
    event.preventDefault();
    if (saving || invalid) return;
    setError('');
    const payload = { ...value, login_enabled: login, external_enabled: external };
    for (const { key } of fields) payload[key] = Number(numbers[key]);
    mutation.mutate(payload);
  }

  function inputs(items: (typeof fields)[number][], enabled: boolean) {
    return items.map(({ key, label, max }) => (
      <div key={key} className="flex flex-wrap items-center justify-between gap-2">
        <label htmlFor={`${id}-${key}`} className="text-13 text-fg-2">
          {label}
        </label>
        <InlineInput
          id={`${id}-${key}`}
          inputMode="numeric"
          value={numbers[key]}
          disabled={saving || !enabled}
          aria-invalid={invalid?.key === key || undefined}
          aria-describedby={`${id}-range-${key}`}
          onChange={(event) => setNumbers((old) => ({ ...old, [key]: event.target.value }))}
          className="text-center"
        />
        <span id={`${id}-range-${key}`} className="sr-only">
          1 至 {max} 的整数
        </span>
      </div>
    ));
  }

  return (
    <SettingsSection
      {...section}
      onSubmit={save}
      footer={
        <SettingsFooter
          dirty={dirty}
          pending={saving}
          error={error || (invalid ? `${invalid.label}须为 1–${invalid.max} 的整数。` : undefined)}
          message="保存后立即生效；访问计数在主控重启后清空。"
          onReset={onReset}
        />
      }
    >
      <fieldset className="flex min-w-0 flex-col gap-3">
        <legend className="sr-only">登录保护</legend>
        <div className="flex items-center justify-between gap-3">
          <label htmlFor={`${id}-login`} className="text-13 font-medium text-fg">
            启用登录保护
          </label>
          <Switch id={`${id}-login`} checked={login} onChange={setLogin} disabled={saving} />
        </div>
        {inputs(fields.slice(0, 3), login)}
        <p className="text-12 text-pretty text-fg-3">
          统计最近 15 分钟的失败。IP 或 IP 与账号组合达到阈值后暂停 15 分钟；账号跨 IP
          达到阈值后，每分钟最多校验一次密码。成功登录仅清除当前 IP 与账号组合的失败记录。
        </p>
      </fieldset>
      <fieldset className="flex min-w-0 flex-col gap-3 border-t border-line-subtle pt-4">
        <legend className="sr-only">外链访问保护</legend>
        <div className="flex items-center justify-between gap-3">
          <label htmlFor={`${id}-external`} className="text-13 font-medium text-fg">
            启用外链访问保护
          </label>
          <Switch id={`${id}-external`} checked={external} onChange={setExternal} disabled={saving} />
        </div>
        {inputs(fields.slice(3), external)}
        <p className="text-12 text-pretty text-fg-3">
          用于个人订阅、短链和配置订阅。单链接额度由所有访问者共享，切换格式和仅查询响应头也计数；超限后稍等即可重试，链接不会失效。
        </p>
      </fieldset>
    </SettingsSection>
  );
}

export function SecuritySection() {
  const query = useQuery({ queryKey, queryFn: ({ signal }) => getSecuritySettingsApi(signal) });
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
    <SecurityForm
      key={`${seq}:${JSON.stringify(query.data)}`}
      value={query.data}
      onReset={() => setSeq((n) => n + 1)}
    />
  );
}
