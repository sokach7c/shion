import { FieldCell, FieldStrip } from '@/components/form/compose';
import { SegmentFilter } from '@/components/ui/segmented';
import { InboundFieldRow } from '@/features/subscription/inbound-form';
import { SourceFilterField } from '@/features/subscription/source-ip-fields';
import { fieldInvalid, limitFields, limitPattern, type OverrideDraft, toOverrides } from '@/services/plans/limits';
import { directionLabels, limitSource, type PlanInbound, type PlanLimits, resolveLimits } from '@/services/plans/model';

type Direction = PlanLimits['traffic_direction'];

export function LimitFields({
  submitted = false,
  draft,
  plan,
  rule,
  onChange,
}: {
  submitted?: boolean;
  draft: OverrideDraft;
  plan?: PlanLimits;
  rule?: PlanInbound;
  onChange: (patch: Partial<OverrideDraft>) => void;
}) {
  const inherited = plan && rule ? resolveLimits(plan, rule) : plan;
  const values = toOverrides(draft);
  const source = (key: keyof PlanLimits) => {
    if (!plan) return '';
    return rule ? limitSource(key, rule, values) : limitSource(key, values);
  };
  const direction = draft.traffic_direction ?? inherited?.traffic_direction ?? 'total';
  const filter = draft.ip_filter ?? inherited?.ip_filter;
  const entries = filter?.entries.map((line) => line.trim()).filter(Boolean) ?? [];
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <FieldStrip className="grid-cols-2 sm:grid-cols-3">
        {limitFields.map((field) => {
          const text = draft[field.key];
          const fallback = inherited?.[field.key];
          const value = text === '' ? fallback : Number(text);
          return (
            <FieldCell
              key={field.key}
              label={plan ? `${field.label} · ${source(field.key)}` : field.label}
              value={text}
              placeholder={plan ? `继承 ${fallback || '不限'}` : '必填'}
              unit={value === 0 && field.key !== 'multiplier' ? (text === '' ? undefined : '不限') : field.unit}
              inputMode={field.decimal ? 'decimal' : 'numeric'}
              aria-label={field.label}
              aria-invalid={(!plan && text === '') || fieldInvalid(field, text) || undefined}
              onChange={(event) => {
                const raw = event.target.value.trim();
                if (limitPattern[field.decimal ? 'decimal' : 'integer'].test(raw)) onChange({ [field.key]: raw });
              }}
            />
          );
        })}
      </FieldStrip>
      <InboundFieldRow label="统计方向">
        <SegmentFilter<Direction | 'inherit'>
          label="计费统计方向"
          value={draft.traffic_direction ?? 'inherit'}
          onChange={(value) => onChange({ traffic_direction: value === 'inherit' ? null : value })}
          options={[
            ...(inherited ? [{ value: 'inherit' as const, label: '继承' }] : []),
            ...(Object.keys(directionLabels) as Direction[]).map((value) => ({ value, label: directionLabels[value] })),
          ]}
        />
        {plan && (
          <span className="text-11 text-fg-3">
            {directionLabels[direction]} · {source('traffic_direction')}
          </span>
        )}
      </InboundFieldRow>
      <InboundFieldRow label="来源名单">
        <SourceFilterField
          submitted={submitted}
          filter={draft.ip_filter}
          inherited={inherited?.ip_filter}
          onFilter={(ip_filter) => onChange({ ip_filter })}
        />
        {plan && filter && (
          <span className="text-11 break-all text-fg-3">
            {source('ip_filter')} · {{ allow: '白名单', deny: '黑名单', off: '关闭名单' }[filter.mode]}{' '}
            {entries.slice(0, 3).join('、')}
            {entries.length > 3 && ` 等 ${entries.length} 项`}
          </span>
        )}
      </InboundFieldRow>
    </div>
  );
}
