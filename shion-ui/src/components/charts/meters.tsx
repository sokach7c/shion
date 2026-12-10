import { type Tint, tintClasses } from '@/constants/tint';
import { cn } from '@/lib/utils';

/** 通用小型度量图：使用率环、分段胶囊、刻度条、速率柱、迷你趋势与细进度条（客户端卡片与仪表盘共用）。 */

/** 折线 + 面积的迷你趋势图，max 为纵轴上限。 */
export function Sparkline({
  values,
  max,
  tint,
  className,
}: {
  values: number[];
  max: number;
  tint: Tint;
  className?: string;
}) {
  const width = 64;
  const height = 24;
  if (!values.length) return <span aria-hidden className={cn('h-6 w-16 shrink-0', className)} />;
  const top = Math.max(max, 1);
  const points = values.map((value, index) => {
    const x = (index / Math.max(values.length - 1, 1)) * width;
    const y = height - 1 - (Math.min(value, top) / top) * (height - 3);
    return [Number(x.toFixed(2)), Number(y.toFixed(2))] as const;
  });
  const line = points.map(([x, y]) => `${x},${y}`).join(' ');
  const last = points[points.length - 1] ?? [width, height];
  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      aria-hidden
      className={cn('h-6 w-16 shrink-0 overflow-visible', tintClasses[tint].text, className)}
    >
      <path
        d={`M0,${height} L${line.replaceAll(' ', ' L')} L${width},${height} Z`}
        className="fill-current opacity-12"
      />
      <polyline
        points={line}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
      />
      <circle cx={last[0]} cy={last[1]} r="1.75" className="fill-current" />
    </svg>
  );
}

/** 细进度条。 */
export function ThinBar({ ratio, tint, className }: { ratio: number; tint: Tint; className?: string }) {
  ratio = Number.isFinite(ratio) ? ratio : 0;
  return (
    <span aria-hidden className={cn('h-1.5 shrink-0 overflow-hidden rounded-full bg-track', className)}>
      <span
        className={cn('block h-full rounded-full transition-[width] duration-500', tintClasses[tint].fill)}
        style={{ width: `${Math.min(100, Math.max(ratio * 100, ratio > 0 ? 3 : 0))}%` }}
      />
    </span>
  );
}

/** 色调对应的 CSS 颜色（用于 SVG 描边与 color-mix）；orange 为主题强调色。 */
export const tintColor = (tint: Tint) => (tint === 'orange' ? 'var(--accent)' : `var(--data-${tint})`);

const clamp01 = (ratio: number) => (Number.isFinite(ratio) ? Math.min(1, Math.max(0, ratio)) : 0);

/** 使用率环（Crew 成功率环同款）：24px，轨道色底，圆头描边按比例。 */
export function UsageRing({ ratio, tint, label }: { ratio: number; tint: Tint; label: string }) {
  const c = 2 * Math.PI * 10.5;
  const value = clamp01(ratio);
  return (
    <span role="img" aria-label={label} className="relative inline-flex size-6 shrink-0 items-center justify-center">
      <svg width="24" height="24" viewBox="0 0 24 24" className="-rotate-90" aria-hidden="true">
        <circle cx="12" cy="12" r="10.5" fill="none" stroke="var(--data-track)" strokeWidth="3" />
        {value > 0 && (
          <circle
            cx="12"
            cy="12"
            r="10.5"
            fill="none"
            stroke={tintColor(tint)}
            strokeWidth="3"
            strokeLinecap="round"
            strokeDasharray={`${(Math.max(value, 0.02) * c).toFixed(2)} ${c.toFixed(2)}`}
            className="transition-[stroke-dasharray] duration-500 motion-reduce:transition-none"
          />
        )}
      </svg>
    </span>
  );
}

/** 分段胶囊（Crew 花费胶囊同款）：每格代表 1/count，满格实心，最后一格按比例部分填充。 */
export function PillMeter({
  ratio,
  tint,
  label,
  count = 10,
}: {
  ratio: number;
  tint: Tint;
  label: string;
  count?: number;
}) {
  const value = clamp01(ratio) * count;
  return (
    <span role="img" aria-label={label} className="flex h-5 w-20 shrink-0 items-end gap-[3px] pb-px">
      {Array.from({ length: count }, (_, i) => {
        const fill = Math.min(1, Math.max(0, value - i));
        const partial = fill > 0 && fill < 1;
        return (
          <span
            // biome-ignore lint/suspicious/noArrayIndexKey: fixed visual slots, not stateful data rows
            key={i}
            aria-hidden="true"
            className="relative h-full max-w-2.5 flex-1 overflow-hidden rounded-full bg-track"
          >
            {fill > 0 && (
              <span
                className="absolute inset-x-0 bottom-0 rounded-full transition-[height] duration-500 motion-reduce:transition-none"
                style={{
                  height: `${partial ? Math.max(18, Math.round(fill * 100)) : 100}%`,
                  background: tintColor(tint),
                  opacity: partial ? 0.9 : 1,
                }}
              />
            )}
          </span>
        );
      })}
    </span>
  );
}

/** 刻度条（Crew 中位区间同款）：0–100% 轴，半透明色带填到当前值，竖线标记当前位置，下方刻度。 */
export function RangeGauge({ ratio, tint, label }: { ratio: number; tint: Tint; label: string }) {
  const pct = `${(clamp01(ratio) * 100).toFixed(2)}%`;
  const color = tintColor(tint);
  return (
    <span role="img" aria-label={label} className="flex w-[76px] shrink-0 flex-col gap-1 pb-px @max-[165px]:hidden">
      <span className="relative h-1.5 w-full rounded-full bg-track" aria-hidden="true">
        <span
          className="absolute inset-y-0 left-0 rounded-full transition-[width] duration-500 motion-reduce:transition-none"
          style={{ width: pct, background: `color-mix(in oklab, ${color} 45%, transparent)` }}
        />
        <span
          className="absolute -top-[3px] h-3 w-[2px] -translate-x-1/2 rounded-full shadow-[0_0_0_1.5px_var(--bg-inset)] transition-[left] duration-500 motion-reduce:transition-none"
          style={{ left: pct, background: color }}
        />
      </span>
      <span className="flex justify-between font-mono text-[8.5px] leading-[9px] text-fg-3" aria-hidden="true">
        <span>0</span>
        <span>50</span>
        <span>100%</span>
      </span>
    </span>
  );
}

/** 速率柱（Crew 周柱同款）：最近 count 个采样，最新一根实心，其余与轨道色混合；以 45% 峰值为底放大差异。 */
export function RateBars({
  values,
  tint,
  label,
  count = 8,
}: {
  values: (number | null)[];
  tint: Tint;
  label: string;
  count?: number;
}) {
  const recent = values.filter((value): value is number => value !== null && Number.isFinite(value)).slice(-count);
  if (!recent.length) return <span aria-hidden className="h-7 w-[80px] shrink-0" />;
  const max = Math.max(...recent);
  const floor = max * 0.45;
  const last = recent.length - 1;
  const color = tintColor(tint);
  return (
    <span role="img" aria-label={label} className="flex h-7 shrink-0 items-end gap-[3px]">
      {recent.map((v, i) => {
        const h = max > 0 ? Math.max(3, (24 * (v - floor)) / (max - floor || 1)) : 3;
        return (
          <span
            // biome-ignore lint/suspicious/noArrayIndexKey: fixed visual slots, not stateful data rows
            key={i}
            aria-hidden="true"
            className="w-[7px] rounded-[2px] transition-[height] duration-500 motion-reduce:transition-none"
            style={{
              height: h,
              background: i === last ? color : `color-mix(in oklab, ${color} 32%, var(--data-track))`,
            }}
          />
        );
      })}
    </span>
  );
}
