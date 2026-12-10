import type { ReactNode } from 'react';
import { type Tint, tintClasses } from '@/constants/tint';
import { cn } from '@/lib/utils';

export function SummaryLabel({ children }: { children: ReactNode }) {
  return <span className="mono-label text-fg-3">{children}</span>;
}

/** Trend line filling the remaining width: soft area, stroke and an end dot. */
export function SummarySparkline({ values, tone = 'teal' }: { values: number[]; tone?: Tint }) {
  const width = 160;
  const height = 28;
  const padding = 2;
  const source = values.length > 1 ? values : [values[0] ?? 0, values[0] ?? 0];
  const min = Math.min(...source);
  const range = Math.max(...source) - min;
  const points = source.map((value, index) => {
    const x = padding + (index / (source.length - 1)) * (width - padding * 2);
    const y = range === 0 ? height / 2 : height - padding - ((value - min) / range) * (height - padding * 2);
    return [x, y] as const;
  });
  const line = points.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  const [lx, ly] = points[points.length - 1];
  return (
    <span className={cn('relative flex h-7 min-w-0 flex-1', tintClasses[tone].text)} aria-hidden="true">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
        aria-hidden="true"
        className="size-full overflow-visible"
      >
        <polygon
          points={`${padding},${height} ${line} ${width - padding},${height}`}
          className="fill-current opacity-12"
        />
        <polyline
          points={line}
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          vectorEffect="non-scaling-stroke"
          strokeLinejoin="round"
        />
      </svg>
      {/* End dot in HTML so the non-uniform SVG scale doesn't squash it */}
      <span
        className="absolute size-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-current"
        style={{ left: `${(lx / width) * 100}%`, top: `${(ly / height) * 100}%` }}
      />
    </span>
  );
}
