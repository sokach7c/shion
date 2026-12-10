import { useId } from 'react';
import { SegmentFilter } from '@/components/ui/segmented';
import { GeoPicker } from '@/features/geo/geo-picker';
import type { IPFilter } from '@/services/plans/model';

export const disabledFilter: IPFilter = { mode: 'off', entries: [] };
const labels = { off: '关闭名单', allow: '白名单', deny: '黑名单' };

/** 提交前去掉编辑名单时留下的空行。 */
export function cleanFilter(filter: IPFilter): IPFilter {
  return { ...filter, entries: filter.entries.map((entry) => entry.trim()).filter(Boolean) };
}

/** 与后端一致的来源 IP 校验；单条地址格式由后端按行报告。 */
export function sourceIPError(limit: number, filter: IPFilter) {
  if (!Number.isInteger(limit) || limit < 0 || limit > 1000000) return '历史 IP 上限需为 0–1000000 的整数。';
  const { entries } = cleanFilter(filter);
  if (entries.length > 256) return '来源名单最多 256 条。';
  if (filter.mode === 'allow' && !entries.length) return '白名单至少需要一个地址。';
  return null;
}

/** 来源名单：关闭 / 白名单 / 黑名单，支持混填 IP、CIDR 与 GeoIP 分类；传入 `inherited` 时可继承套餐。 */
export function SourceFilterField({
  filter,
  inherited,
  onFilter,
}: {
  filter: IPFilter | null;
  inherited?: IPFilter;
  onFilter: (filter: IPFilter | null) => void;
}) {
  const id = useId();
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <SegmentFilter<IPFilter['mode'] | 'inherit'>
        label="来源名单模式"
        value={filter?.mode ?? 'inherit'}
        onChange={(mode) =>
          onFilter(mode === 'inherit' ? null : { mode, entries: mode === 'off' ? [] : (filter?.entries ?? []) })
        }
        options={[
          ...(inherited ? [{ value: 'inherit' as const, label: `继承 · ${labels[inherited.mode]}` }] : []),
          { value: 'off', label: labels.off },
          { value: 'allow', label: labels.allow },
          { value: 'deny', label: labels.deny },
        ]}
      />
      {filter && filter.mode !== 'off' && (
        <div className="flex min-w-0 flex-col gap-1.5">
          <label htmlFor={`${id}-entries`} className="text-12 text-fg-3">
            每行一个 IP、CIDR 或 GeoIP 分类
          </label>
          <textarea
            id={`${id}-entries`}
            className="w-full resize-y rounded-control bg-inset px-2.5 py-2 font-mono text-12 text-fg shadow-[inset_0_0_0_1px_var(--line)] outline-none placeholder:text-fg-4 focus:shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--accent)_70%,transparent),0_0_0_3px_var(--accent-soft)]"
            rows={3}
            spellCheck={false}
            placeholder={'203.0.113.10\n2001:db8::/32\ngeoip:cn'}
            value={filter.entries.join('\n')}
            onChange={(event) => onFilter({ ...filter, entries: event.target.value.split('\n') })}
          />
          <GeoPicker kind="geoip" value={filter.entries} onChange={(entries) => onFilter({ ...filter, entries })} />
        </div>
      )}
    </div>
  );
}
