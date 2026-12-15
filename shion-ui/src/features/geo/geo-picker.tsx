import {
  CheckIcon as Check,
  Globe02Icon as Globe,
  PlusIcon as Plus,
  Search01Icon as Search,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useQuery } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Link } from 'react-router';
import { getGeoCatalogueApi } from '@/apis/system-settings';
import { TokenInput } from '@/components/form/fields';
import { Popover } from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import { queryKeys } from '@/services/query-keys';

type GeoPickerKind = 'geosite' | 'geoip';

const kindLabel: Record<GeoPickerKind, string> = { geosite: 'GeoSite', geoip: 'GeoIP' };

/** 常用分类：目录未就绪时也可直接选择（Xray 内置数据文件通常都包含）。 */
const geoPresets: Record<GeoPickerKind, { code: string; hint: string }[]> = {
  geosite: [
    { code: 'cn', hint: '中国大陆常用域名' },
    { code: 'geolocation-!cn', hint: '非中国大陆域名' },
    { code: 'private', hint: '内网与保留域名' },
    { code: 'category-ads-all', hint: '广告' },
    { code: 'openai', hint: 'OpenAI / ChatGPT' },
    { code: 'google', hint: 'Google' },
    { code: 'youtube', hint: 'YouTube' },
    { code: 'netflix', hint: 'Netflix' },
    { code: 'telegram', hint: 'Telegram' },
    { code: 'github', hint: 'GitHub' },
    { code: 'apple', hint: 'Apple' },
    { code: 'microsoft', hint: 'Microsoft' },
  ],
  geoip: [
    { code: 'cn', hint: '中国大陆 IP' },
    { code: 'private', hint: '内网与保留地址' },
    { code: 'telegram', hint: 'Telegram' },
    { code: 'google', hint: 'Google' },
    { code: 'netflix', hint: 'Netflix' },
    { code: 'cloudflare', hint: 'Cloudflare' },
  ],
};

const LIST_LIMIT = 300;

/** 主控 GEO 数据库中的分类目录；与系统设置「GEO 数据库」分区共用查询缓存。 */
function useGeoCatalogue(enabled = true) {
  return useQuery({
    queryKey: queryKeys.settings.geoCatalogue,
    queryFn: ({ signal }) => getGeoCatalogueApi(signal),
    staleTime: 5 * 60_000,
    enabled,
  });
}

/**
 * GEO 分类选择器：按钮打开弹层，可搜索并勾选多个 `geosite:` / `geoip:` 分类（弹层保持打开）。
 * 顶部为常用分类，下方为主控 GEO 数据库中的全部分类；目录中没有的写法（如 `google@cn`）可直接添加。
 */
export function GeoPicker({
  kind,
  value,
  onChange,
  className,
}: {
  kind: GeoPickerKind;
  value: string[];
  onChange: (value: string[]) => void;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  const catalogue = useGeoCatalogue(open);
  const file = catalogue.data?.files.find((f) => f.kind === kind);
  const categories = file?.categories.map((code) => code.trim().toLowerCase()) ?? [];
  const prefix = `${kind}:`;
  const normalized = [
    ...new Set(
      value
        .map((entry) => {
          const trimmed = entry.trim();
          // 非 Geo 的规则可能是区分大小写的正则表达式。
          return trimmed.toLowerCase().startsWith(prefix) ? trimmed.toLowerCase() : trimmed;
        })
        .filter(Boolean),
    ),
  ];
  const selected = new Set(normalized.filter((v) => v.startsWith(prefix)).map((v) => v.slice(prefix.length)));
  const term = query.trim().toLowerCase().replace(prefix, '');
  const presets = geoPresets[kind].filter((p) => !term || p.code.includes(term) || p.hint.toLowerCase().includes(term));
  const presetCodes = new Set(geoPresets[kind].map((p) => p.code));
  const matches = categories.filter((c) => !presetCodes.has(c) && (!term || c.toLowerCase().includes(term)));
  const exact = term && (categories.includes(term) || presetCodes.has(term));
  const toggle = (code: string) => {
    const item = `${prefix}${code}`;
    onChange(normalized.includes(item) ? normalized.filter((v) => v !== item) : [...normalized, item]);
  };
  const row = (code: string, hint?: string) => {
    const on = selected.has(code);
    return (
      <button
        key={code}
        type="button"
        aria-pressed={on}
        onClick={() => toggle(code)}
        className="flex h-8 w-full items-center gap-2 rounded-pill px-2 text-left outline-none hover:bg-hover focus-visible:bg-hover"
      >
        <span
          aria-hidden="true"
          className={cn(
            'grid size-3.5 shrink-0 place-items-center rounded-xs',
            on ? 'bg-accent text-on-accent' : 'shadow-[inset_0_0_0_1px_var(--line-strong)]',
          )}
        >
          {on && <HugeiconsIcon icon={Check} className="size-2.5" strokeWidth={3} />}
        </span>
        <span className="min-w-0 flex-1 truncate font-mono text-12 text-fg">
          <span className="text-fg-3">{prefix}</span>
          {code}
        </span>
        {hint && <span className="shrink-0 truncate text-11 text-fg-3">{hint}</span>}
      </button>
    );
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery('');
      }}
      ariaLabel={`选择 ${kindLabel[kind]} 分类`}
      initialFocus={searchRef}
      className="w-80 max-w-[calc(100vw-32px)] p-0"
      trigger={
        <button
          type="button"
          className={cn(
            'inline-flex h-6 items-center gap-1 rounded-xs px-1.5 text-11 text-fg-2 shadow-[inset_0_0_0_1px_var(--line)] outline-none hover:bg-hover hover:text-fg focus-visible:shadow-[0_0_0_2px_var(--focus)]',
            className,
          )}
        >
          <HugeiconsIcon icon={Globe} className="size-3" strokeWidth={1.75} aria-hidden="true" />从 {kindLabel[kind]}{' '}
          选择
          {selected.size > 0 && <span className="text-accent-text tabular-nums">{selected.size}</span>}
        </button>
      }
    >
      <div className="flex items-center gap-2 border-b border-line-subtle px-2.5 py-2">
        <HugeiconsIcon icon={Search} className="size-3.5 shrink-0 text-fg-3" strokeWidth={1.75} aria-hidden="true" />
        <input
          ref={searchRef}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && term) {
              event.preventDefault();
              toggle(term);
              setQuery('');
            }
          }}
          placeholder={`搜索 ${kindLabel[kind]} 分类`}
          aria-label={`搜索 ${kindLabel[kind]} 分类`}
          spellCheck={false}
          className="h-6 min-w-0 flex-1 bg-transparent font-mono text-12 text-fg outline-none placeholder:font-sans placeholder:text-fg-3"
        />
      </div>
      <div className="max-h-80 overflow-y-auto overscroll-contain p-1">
        {term && !exact && (
          <button
            type="button"
            onClick={() => {
              toggle(term);
              setQuery('');
            }}
            className="flex h-8 w-full items-center gap-2 rounded-pill px-2 text-left text-12 text-fg-2 outline-none hover:bg-hover focus-visible:bg-hover"
          >
            <HugeiconsIcon icon={Plus} className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
            添加 <span className="font-mono text-fg">{`${prefix}${term}`}</span>
          </button>
        )}
        {presets.length > 0 && (
          <div className="pb-1">
            <p className="px-2 pt-1.5 pb-1 text-11 font-medium text-fg-3">常用</p>
            {presets.map((p) => row(p.code, p.hint))}
          </div>
        )}
        <div>
          <p className="flex items-center justify-between px-2 pt-1.5 pb-1 text-11 font-medium text-fg-3">
            全部分类
            {categories.length > 0 && <span className="font-normal tabular-nums">{categories.length}</span>}
          </p>
          {catalogue.isPending ? (
            <p className="px-2 py-2 text-12 text-fg-3">正在读取 GEO 目录…</p>
          ) : catalogue.isError ? (
            <p className="px-2 py-2 text-12 text-rose">目录读取失败，仍可选择常用分类或直接输入。</p>
          ) : !file?.configured || !categories.length ? (
            <p className="px-2 py-2 text-12 leading-relaxed text-fg-3">
              主控尚未下载 {kindLabel[kind]} 数据库，只能选择常用分类或直接输入。
              <Link to="/system/settings#geodata" className="ml-1 text-accent-text hover:underline">
                前往 GEO 数据库设置
              </Link>
            </p>
          ) : (
            <>
              {matches.slice(0, LIST_LIMIT).map((code) => row(code))}
              {!matches.length && <p className="px-2 py-2 text-12 text-fg-3">没有其他匹配的分类</p>}
              {matches.length > LIST_LIMIT && (
                <p className="px-2 py-1.5 text-11 text-fg-3">
                  还有 {matches.length - LIST_LIMIT} 个，继续输入以缩小范围
                </p>
              )}
            </>
          )}
        </div>
      </div>
      <p className="border-t border-line-subtle px-2.5 py-1.5 text-11 leading-relaxed text-fg-3">
        目录来自主控 GEO 数据库；实际匹配使用客户端 Xray 的数据文件，两者版本不同时分类可能有差异。
      </p>
    </Popover>
  );
}

/**
 * 带 GEO 选择的列表输入：`TokenInput` 手动输入（回车 / 逗号添加），下方为 GEO 选择器与未选的常用分类快捷项。
 * 域名字段用 `geosite`，IP 字段用 `geoip`。
 */
export function GeoTokenField({
  kind,
  label,
  value,
  onChange,
  placeholder,
  quick = 3,
}: {
  kind: GeoPickerKind;
  label: string;
  value: string[];
  onChange: (value: string[]) => void;
  placeholder?: string;
  /** 下方显示的常用分类快捷项数量，0 不显示。 */
  quick?: number;
}) {
  const shortcuts = geoPresets[kind]
    .map((p) => `${kind}:${p.code}`)
    .filter((item) => !value.includes(item))
    .slice(0, quick);
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <TokenInput label={label} value={value} onChange={onChange} placeholder={placeholder} />
      <div className="flex flex-wrap items-center gap-1">
        <GeoPicker kind={kind} value={value} onChange={onChange} />
        {shortcuts.map((item) => (
          <button
            key={item}
            type="button"
            onClick={() => onChange([...value, item])}
            className="h-6 rounded-xs px-1.5 font-mono text-11 text-fg-3 shadow-[inset_0_0_0_1px_var(--line)] outline-none hover:bg-hover hover:text-fg"
          >
            + {item}
          </button>
        ))}
      </div>
    </div>
  );
}
