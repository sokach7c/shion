import { Link01Icon as Link } from '@hugeicons/core-free-icons';
import { IconInput } from '@/components/form/compose';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';
import { type CdnPreset, DEFAULT_CDN_PREFIX, normalizeCdnPrefix } from '@/utils/cdn';

const DEFAULT_HINT = '可选内置公共加速节点，也可填入自建 HTTPS GitHub 反代前缀（自动补齐末尾斜杠）。';

export function CdnPrefixControls({
  id,
  label,
  hint,
  presets,
  enabled,
  baseUrl,
  disabled,
  invalid,
  error,
  onSelectPreset,
  onChangeUrl,
}: {
  id: string;
  label?: string;
  hint?: string;
  presets: readonly CdnPreset[];
  enabled: boolean;
  baseUrl: string;
  disabled?: boolean;
  invalid?: boolean;
  error?: string;
  onSelectPreset: (prefix: string) => void;
  onChangeUrl: (value: string) => void;
}) {
  const normalized = normalizeCdnPrefix(baseUrl);
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      {label && (
        <label htmlFor={id} className="text-12 font-medium text-fg-2">
          {label}
        </label>
      )}
      <div className="flex flex-col gap-2">
        {presets.length > 0 && (
          <fieldset className="flex flex-wrap gap-1.5 border-0 p-0" aria-label="内置 CDN 预设">
            {presets.map((preset) => {
              const selected = normalized.toLowerCase() === preset.prefix.toLowerCase();
              return (
                <button
                  key={preset.id}
                  type="button"
                  aria-pressed={selected}
                  disabled={disabled}
                  onClick={() => onSelectPreset(preset.prefix)}
                  className={cn(
                    'inline-flex h-6 items-center rounded-pill px-2.5 font-mono text-11 transition-colors outline-none',
                    'focus-visible:outline-2 focus-visible:outline-[var(--focus)] focus-visible:outline-solid',
                    'disabled:pointer-events-none disabled:opacity-45',
                    selected && enabled
                      ? 'bg-accent text-on-accent shadow-[0_1px_2px_rgb(0_0_0/0.12)]'
                      : selected
                        ? 'bg-raised text-fg shadow-[inset_0_0_0_1px_var(--line-strong)]'
                        : 'bg-raised/60 text-fg-3 shadow-[inset_0_0_0_1px_var(--line-subtle)] hover:text-fg-2',
                  )}
                >
                  {preset.label}
                </button>
              );
            })}
          </fieldset>
        )}

        <IconInput
          id={id}
          icon={Link}
          type="url"
          value={baseUrl}
          disabled={disabled}
          onChange={(event) => onChangeUrl(event.target.value)}
          placeholder={presets[0]?.prefix ?? DEFAULT_CDN_PREFIX}
          aria-invalid={invalid || undefined}
          spellCheck={false}
          inputClassName="font-mono text-12"
        />

        {error && (
          <p role="alert" className="text-12 text-rose">
            {error}
          </p>
        )}
      </div>
      {hint && <p className="text-12 text-pretty text-fg-3">{hint}</p>}
    </div>
  );
}

export function RuleProviderDirectSwitch({
  id,
  checked,
  disabled,
  onChange,
}: {
  id: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-4 border-t border-line-subtle pt-3">
      <div className="min-w-0">
        <span id={`${id}-direct`} className="text-13 font-medium text-fg">
          规则集直连下载
        </span>
        <p className="mt-0.5 text-12 leading-relaxed text-fg-3">
          开启后为 <code className="font-mono text-fg-2">rule-providers</code> 每条记录添加{' '}
          <code className="font-mono text-fg-2">proxy: DIRECT</code>，预览与生成的配置同步生效。
        </p>
      </div>
      <Switch aria-labelledby={`${id}-direct`} checked={checked} disabled={disabled} onChange={onChange} />
    </div>
  );
}

/** 系统设置与 Clash 配置生成共用的 CDN 加速表单控件（开关 + 内置节点预设 + 自定义 HTTPS 前缀）。 */
export function CdnSettingsFields({
  id,
  toggleLabel,
  toggleDescription,
  presets,
  enabled,
  baseUrl,
  disabled,
  invalid,
  error,
  hint = DEFAULT_HINT,
  directDownload,
  onToggle,
  onSelectPreset,
  onChangeUrl,
}: {
  id: string;
  toggleLabel: string;
  toggleDescription: string;
  presets: readonly CdnPreset[];
  enabled: boolean;
  baseUrl: string;
  disabled?: boolean;
  invalid?: boolean;
  error?: string;
  hint?: string;
  directDownload?: { checked: boolean; onChange: (next: boolean) => void };
  onToggle: (next: boolean) => void;
  onSelectPreset: (prefix: string) => void;
  onChangeUrl: (value: string) => void;
}) {
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <span id={`${id}-enabled`} className="text-13 font-medium text-fg">
            {toggleLabel}
          </span>
          <p className="mt-0.5 text-12 leading-relaxed text-fg-3">{toggleDescription}</p>
        </div>
        <Switch aria-labelledby={`${id}-enabled`} checked={enabled} disabled={disabled} onChange={onToggle} />
      </div>

      <CdnPrefixControls
        id={`${id}-url`}
        label="加速地址前缀"
        hint={hint}
        presets={presets}
        enabled={enabled}
        baseUrl={baseUrl}
        disabled={disabled}
        invalid={invalid}
        error={error}
        onSelectPreset={onSelectPreset}
        onChangeUrl={onChangeUrl}
      />

      {directDownload && (
        <RuleProviderDirectSwitch
          id={id}
          checked={directDownload.checked}
          disabled={disabled}
          onChange={directDownload.onChange}
        />
      )}
    </div>
  );
}
