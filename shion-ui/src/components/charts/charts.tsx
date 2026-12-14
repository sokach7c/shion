import {
  type KeyboardEvent,
  memo,
  type PointerEvent,
  type ReactNode,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

/**
 * Series fallbacks from the theme's data colours. Client pages override them with the client's
 * colour (`--client-chart-primary` / `--client-chart-secondary`); aggregate charts use these.
 */
const palette = {
  in: 'var(--data-sky)',
  out: 'var(--data-teal)',
  cpu: 'var(--data-violet)',
  memory: 'var(--data-lime)',
} as const;
type PaletteKey = keyof typeof palette;
export const seriesColor = (key: PaletteKey) =>
  `var(--client-chart-${key === 'out' || key === 'memory' ? 'secondary' : 'primary'}, ${palette[key]})`;

export type ChartRow = { label: string; full: string } & Record<string, number | null | string>;
/** `dashed` draws the trend line dashed (e.g. a reference total next to its parts). */
export type ChartSeries = { key: string; label: string; color: string; dashed?: boolean };

type Pad = { top: number; right: number; bottom: number; left: number };
// Value labels sit on the right (the y axis width), x labels in the bottom band (the x axis height).
const BAR_PAD: Pad = { top: 6, right: 44, bottom: 20, left: 2 };
const TREND_PAD: Pad = { top: 16, right: 44, bottom: 22, left: 2 };

/** Monotone cubic (as d3 `curveMonotoneX`): smooth, never overshoots between samples. */
function monotonePath(points: [number, number][]) {
  const n = points.length;
  if (n === 0) return '';
  const [x0, y0] = points[0];
  if (n === 1) return `M${x0},${y0}`;
  if (n === 2) return `M${x0},${y0}L${points[1][0]},${points[1][1]}`;
  const slope = (i: number) => (points[i + 1][1] - points[i][1]) / (points[i + 1][0] - points[i][0] || 1);
  const tangents = new Array<number>(n);
  for (let i = 1; i < n - 1; i++) {
    const h0 = points[i][0] - points[i - 1][0];
    const h1 = points[i + 1][0] - points[i][0];
    const s0 = slope(i - 1);
    const s1 = slope(i);
    const p = (s0 * h1 + s1 * h0) / (h0 + h1 || 1);
    tangents[i] = (Math.sign(s0) + Math.sign(s1)) * Math.min(Math.abs(s0), Math.abs(s1), 0.5 * Math.abs(p)) || 0;
  }
  tangents[0] = (3 * slope(0) - tangents[1]) / 2;
  tangents[n - 1] = (3 * slope(n - 2) - tangents[n - 2]) / 2;
  let d = `M${x0},${y0}`;
  for (let i = 0; i < n - 1; i++) {
    const [xa, ya] = points[i];
    const [xb, yb] = points[i + 1];
    const dx = (xb - xa) / 3;
    d += `C${xa + dx},${ya + dx * tangents[i]} ${xb - dx},${yb - dx * tangents[i + 1]} ${xb},${yb}`;
  }
  return d;
}

function niceMax(value: number) {
  if (value <= 0) return 1;
  const step = 10 ** Math.floor(Math.log10(value));
  const scaled = value / step;
  const nice = scaled <= 1 ? 1 : scaled <= 2 ? 2 : scaled <= 2.5 ? 2.5 : scaled <= 5 ? 5 : 10;
  return nice * step;
}

const numberAt = (row: Record<string, unknown> | undefined, key: string) => {
  const value = row?.[key];
  return typeof value === 'number' ? value : null;
};

/** Evenly spaced x labels that keep at least `gap` px apart; first and last always shown. */
function xTicks(count: number, plotWidth: number, gap: number) {
  if (count <= 1) return [0];
  const every = Math.max(1, Math.ceil((count * gap) / Math.max(plotWidth, 1)));
  const ticks: number[] = [];
  for (let i = 0; i < count; i += every) ticks.push(i);
  if (ticks[ticks.length - 1] !== count - 1) {
    if (count - 1 - ticks[ticks.length - 1] < every / 2) ticks.pop();
    ticks.push(count - 1);
  }
  return ticks;
}

/** Hover / keyboard focus on one sample index. Arrow keys move it, Escape clears it. Optionally controlled. */
function useCursor(count: number, controlled?: { index: number | null; onChange: (index: number | null) => void }) {
  const [own, setOwn] = useState<number | null>(null);
  const index = controlled ? controlled.index : own;
  const setIndex = controlled ? controlled.onChange : setOwn;
  const onKeyDown = (event: KeyboardEvent) => {
    if (!count) return;
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      event.preventDefault();
      const delta = event.key === 'ArrowRight' ? 1 : -1;
      setIndex(Math.min(count - 1, Math.max(0, (index ?? (delta > 0 ? -1 : count)) + delta)));
    } else if (event.key === 'Escape') setIndex(null);
  };
  return { index, setIndex, onKeyDown };
}

function Tooltip({
  row,
  series,
  format,
  x,
  width,
}: {
  row: ChartRow;
  series: ChartSeries[];
  format: (value: number) => string;
  x: number;
  width: number;
}) {
  const left = x > width / 2;
  return (
    <div
      role="status"
      className="pointer-events-none absolute top-1 z-10 min-w-36 rounded-control bg-overlay px-2.5 py-2 text-12 shadow-popover"
      style={left ? { right: width - x + 10 } : { left: x + 10 }}
    >
      <p className="mb-1 text-11 text-fg-3 tnum">{row.full}</p>
      <ul className="flex flex-col gap-0.5">
        {series.map((item) => {
          const value = numberAt(row, item.key);
          return (
            <li key={item.key} className="flex items-center gap-2">
              <span
                aria-hidden="true"
                className="size-2 shrink-0 rounded-[2px]"
                style={{ backgroundColor: item.color }}
              />
              <span className="text-fg-3">{item.label}</span>
              <span className="ml-auto pl-3 font-mono font-medium text-fg tnum">
                {value === null ? '无数据' : format(value)}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/**
 * Chart frame: owns the measured width, keyboard focus and pointer tracking. The pointer position is
 * reported as a 0–1 ratio across the plot area (inside `pad`); the static plots are memoized, so hover
 * only re-renders the overlays.
 */
function Frame({
  height,
  pad,
  summary,
  onKeyDown,
  onRatio,
  onLeave,
  children,
}: {
  height: number;
  pad: Pad;
  summary: string;
  onKeyDown: (event: KeyboardEvent) => void;
  onRatio: (ratio: number) => void;
  onLeave: () => void;
  children: (width: number) => ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    const measure = () => setWidth(Math.floor(element.getBoundingClientRect().width));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const pick = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const plot = Math.max(box.width - pad.left - pad.right, 1);
    onRatio(Math.min(1, Math.max(0, (event.clientX - box.left - pad.left) / plot)));
  };
  return (
    <figure className="m-0 w-full min-w-0">
      <div
        ref={box}
        role="img"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: the chart is explorable with the arrow keys
        tabIndex={0}
        aria-label={`${summary}。按左右方向键查看各时段数值。`}
        onKeyDown={onKeyDown}
        onBlur={onLeave}
        onPointerMove={pick}
        onPointerDown={pick}
        onPointerLeave={onLeave}
        className="relative w-full min-w-0 touch-pan-y rounded-control outline-none focus-visible:shadow-[0_0_0_2px_var(--focus)]"
        style={{ height }}
      >
        {width > 0 && children(width)}
      </div>
      <figcaption className="sr-only">{summary}</figcaption>
    </figure>
  );
}

/**
 * Shared grid and axes: four y ticks right-aligned at the chart edge (the zero line stronger), x labels
 * spaced by `xGap` px with the first / last anchored to the plot edges.
 */
function Axes({
  width,
  height,
  pad,
  max,
  format,
  rows,
  xGap,
  xOf,
}: {
  width: number;
  height: number;
  pad: Pad;
  max: number;
  format: (value: number) => string;
  rows: ChartRow[];
  xGap: number;
  xOf: (index: number) => number;
}) {
  const box = plotBox(width, height, pad);
  const yOf = (value: number) => box.bottom - (value / max) * (box.bottom - box.top);
  const last = rows.length - 1;
  return (
    <>
      {[0, 1, 2, 3].map((step) => {
        const value = (max * step) / 3;
        const y = yOf(value);
        return (
          <g key={step}>
            <line
              x1={box.left}
              x2={box.left + box.width}
              y1={y}
              y2={y}
              stroke={step === 0 ? 'var(--line)' : 'var(--line-subtle)'}
            />
            <text x={width} y={y} dy="0.32em" textAnchor="end" className="text-10 tnum" fill="var(--fg-3)">
              {format(value)}
            </text>
          </g>
        );
      })}
      {xTicks(rows.length, box.width, xGap).map((index) => (
        <text
          key={index}
          x={xOf(index)}
          y={height - 6}
          textAnchor={index === 0 && last > 0 ? 'start' : index === last && last > 0 ? 'end' : 'middle'}
          className="text-10 tnum"
          fill="var(--fg-3)"
        >
          {rows[index]?.label}
        </text>
      ))}
    </>
  );
}

/** Plot geometry shared by the static plots and the hover overlays. */
function plotBox(width: number, height: number, pad: Pad) {
  return {
    left: pad.left,
    top: pad.top,
    width: Math.max(width - pad.left - pad.right, 0),
    bottom: height - pad.bottom,
  };
}

type TrendPlotProps = {
  rows: ChartRow[];
  series: ChartSeries[];
  format: (value: number) => string;
  max: number;
  height: number;
  width: number;
  gradient: string;
  pointRadius: number;
  connectGap: number;
  areas: boolean;
};

/** x position of a sample on the trend plot (a single sample sits in the middle). */
const trendX = (box: ReturnType<typeof plotBox>, count: number) => (index: number) =>
  box.left + (count > 1 ? (index / (count - 1)) * box.width : box.width / 2);

/**
 * Static trend plot (grid, axes, gradient areas, lines). Memoized on its data so hovering, which only
 * moves the overlay, never redraws the paths. Missing samples break the line into segments unless the
 * gap is within `connectGap` consecutive empty buckets; isolated single-point segments always render a dot.
 */
const TrendPlot = memo(function TrendPlot({
  rows,
  series,
  format,
  max,
  height,
  width,
  gradient,
  pointRadius,
  connectGap,
  areas,
}: TrendPlotProps) {
  const box = plotBox(width, height, TREND_PAD);
  const xOf = trendX(box, rows.length);
  const yOf = (value: number) => box.bottom - (Math.min(value, max) / max) * (box.bottom - box.top);
  const paths = series.map((item) => {
    const segments: [number, number][][] = [];
    let current: [number, number][] = [];
    let nullRun = 0;
    rows.forEach((row, index) => {
      const value = numberAt(row, item.key);
      if (value === null) {
        if (current.length) nullRun += 1;
      } else {
        if (current.length && nullRun > connectGap) {
          segments.push(current);
          current = [];
        }
        nullRun = 0;
        current.push([xOf(index), yOf(value)]);
      }
    });
    if (current.length) segments.push(current);
    const multiSegments = segments.filter((points) => points.length > 1);
    const isolated = segments.filter((points) => points.length === 1).map((points) => points[0]);
    const line = multiSegments.map(monotonePath).join('');
    const area = multiSegments
      .map(
        (points) =>
          `${monotonePath(points)}L${points[points.length - 1][0]},${box.bottom}L${points[0][0]},${box.bottom}Z`,
      )
      .join('');
    return { item, line, area, points: segments.flat(), isolated };
  });
  return (
    <svg
      aria-hidden="true"
      width={width}
      height={height}
      className="pointer-events-none absolute inset-0 overflow-visible"
    >
      <defs>
        {/* 渐变按序号取 ID：系列键可能含有 URL 片段中不安全的字符。 */}
        {series.map((item, index) => (
          <linearGradient key={item.key} id={`${gradient}-${index}`} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" stopColor={item.color} stopOpacity={0.2} />
            <stop offset="100%" stopColor={item.color} stopOpacity={0} />
          </linearGradient>
        ))}
      </defs>
      <Axes width={width} height={height} pad={TREND_PAD} max={max} format={format} rows={rows} xGap={80} xOf={xOf} />
      {areas &&
        paths.map(({ item, area }, index) =>
          area ? (
            <path
              key={`${item.key}-area`}
              d={area}
              fill={`url(#${gradient}-${index})`}
              stroke="none"
              className="fade-in motion-reduce:animate-none"
            />
          ) : null,
        )}
      {paths.map(({ item, line, points, isolated }) => (
        <g key={item.key}>
          {/* 新出现的曲线从左向右描出；虚线改为淡入（描线动画会覆盖虚线样式）。 */}
          {line && (
            <path
              d={line}
              fill="none"
              stroke={item.color}
              strokeWidth={item.dashed ? 1.5 : 2}
              strokeDasharray={item.dashed ? '4 4' : undefined}
              pathLength={item.dashed ? undefined : 1}
              className={item.dashed ? 'fade-in motion-reduce:animate-none' : 'line-draw'}
              strokeLinejoin="round"
              strokeLinecap="round"
            />
          )}
          {pointRadius > 0
            ? points.map(([x, y]) => (
                <circle
                  key={x}
                  cx={x}
                  cy={y}
                  r={pointRadius}
                  fill="var(--bg-raised)"
                  stroke={item.color}
                  strokeWidth={1.5}
                />
              ))
            : isolated.map(([x, y]) => (
                <circle key={x} cx={x} cy={y} r={2.5} fill={item.color} stroke="var(--bg-raised)" strokeWidth={1.5} />
              ))}
        </g>
      ))}
    </svg>
  );
});

/** Hover layer over the trend plot: peak marker (hidden while a sample is focused), crosshair and dots. */
function TrendOverlay({
  rows,
  series,
  format,
  max,
  width,
  height,
  index,
  peak,
}: {
  rows: ChartRow[];
  series: ChartSeries[];
  format: (value: number) => string;
  max: number;
  width: number;
  height: number;
  index: number | null;
  peak: { index: number; value: number } | null;
}) {
  if (width <= 0) return null;
  const box = plotBox(width, height, TREND_PAD);
  const xOf = trendX(box, rows.length);
  const yOf = (value: number) => box.bottom - (Math.min(value, max) / max) * (box.bottom - box.top);
  const lead = series[0];
  const hovered = index === null ? null : rows[index];
  return (
    <svg
      aria-hidden="true"
      width={width}
      height={height}
      className="pointer-events-none absolute inset-0 overflow-visible will-change-transform"
    >
      {peak && index === null && lead && (
        <>
          <circle
            cx={xOf(peak.index)}
            cy={yOf(peak.value)}
            r={3}
            fill="var(--bg-raised)"
            stroke={lead.color}
            strokeWidth={2}
          />
          <text
            x={Math.min(Math.max(xOf(peak.index), box.left + 24), box.left + box.width - 24)}
            y={yOf(peak.value) - 8}
            textAnchor="middle"
            className="text-10 font-medium tnum"
            fill="var(--fg-2)"
          >
            {series.length > 1 ? `${lead.label}峰值` : '峰值'} {format(peak.value)}
          </text>
        </>
      )}
      {hovered && index !== null && (
        <>
          <line x1={xOf(index)} x2={xOf(index)} y1={box.top - 6} y2={box.bottom} stroke="var(--line-strong)" />
          {series.map((item) => {
            const value = numberAt(hovered, item.key);
            return value === null ? null : (
              <circle
                key={item.key}
                cx={xOf(index)}
                cy={yOf(value)}
                r={4}
                fill={item.color}
                stroke="var(--bg-raised)"
                strokeWidth={2}
              />
            );
          })}
        </>
      )}
    </svg>
  );
}

/**
 * Trend chart: smooth lines over gradient areas, gaps where samples are missing, right-hand
 * y labels and a peak marker on the first series. Hover or arrow keys move a crosshair;
 * pass `cursor` / `onCursor` to drive readouts outside the chart.
 */
export function TrendChart({
  rows,
  series,
  format,
  height = 200,
  pointRadius = 0,
  connectGap = 0,
  areas = true,
  summary,
  cursor: cursorIndex,
  onCursor,
}: {
  rows: ChartRow[];
  series: ChartSeries[];
  format: (value: number) => string;
  height?: number;
  pointRadius?: number;
  /** Max consecutive empty buckets to bridge visually (e.g. discrete probe cadence). */
  connectGap?: number;
  /** Gradient areas under the lines; turn off when many lines overlap. */
  areas?: boolean;
  summary: string;
  cursor?: number | null;
  onCursor?: (index: number | null) => void;
}) {
  const gradient = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const cursor = useCursor(rows.length, onCursor ? { index: cursorIndex ?? null, onChange: onCursor } : undefined);
  const { max, peak } = useMemo(() => {
    const values = rows.flatMap((row) => series.map((item) => numberAt(row, item.key) ?? 0));
    // Peak of the first series, labelled above its point.
    let top: { index: number; value: number } | null = null;
    const lead = series[0];
    if (lead)
      rows.forEach((row, index) => {
        const value = numberAt(row, lead.key);
        if (value !== null && (!top || value > top.value)) top = { index, value };
      });
    return {
      max: niceMax(Math.max(...values, 0) * 1.15),
      peak: top as { index: number; value: number } | null,
    };
  }, [rows, series]);

  return (
    <Frame
      height={height}
      pad={TREND_PAD}
      summary={summary}
      onKeyDown={cursor.onKeyDown}
      onRatio={(ratio) => cursor.setIndex(Math.round(ratio * (rows.length - 1)))}
      onLeave={() => cursor.setIndex(null)}
    >
      {(width) => {
        const box = plotBox(width, height, TREND_PAD);
        const xOf = trendX(box, rows.length);
        const hovered = cursor.index === null ? null : rows[cursor.index];
        return (
          <>
            <TrendPlot
              rows={rows}
              series={series}
              format={format}
              max={max}
              height={height}
              width={width}
              gradient={gradient}
              pointRadius={pointRadius}
              connectGap={connectGap}
              areas={areas}
            />
            <TrendOverlay
              rows={rows}
              series={series}
              format={format}
              max={max}
              width={width}
              height={height}
              index={cursor.index}
              peak={peak}
            />
            {hovered && cursor.index !== null && (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute bottom-0 -translate-x-1/2 rounded-xs bg-strong px-1.5 py-px text-10 whitespace-nowrap text-fg-on-strong tnum"
                style={{ left: Math.min(Math.max(xOf(cursor.index), 40), box.left + box.width - 40) }}
              >
                {hovered.full}
              </span>
            )}
            {hovered && cursor.index !== null && !onCursor && (
              <Tooltip row={hovered} series={series} format={format} x={xOf(cursor.index)} width={width} />
            )}
          </>
        );
      }}
    </Frame>
  );
}

/** Rounded top path: 4px data end, flat base. */
const roundedTop = (x: number, y: number, width: number, height: number) => {
  const radius = Math.min(4, width / 2, height);
  return `M${x},${y + height}V${y + radius}Q${x},${y} ${x + radius},${y}H${x + width - radius}Q${x + width},${y} ${x + width},${y + radius}V${y + height}Z`;
};

type BarPlotProps = {
  rows: ChartRow[];
  series: [ChartSeries, ChartSeries];
  format: (value: number) => string;
  max: number;
  height: number;
  width: number;
  maxBar: number;
};

/** Static stacked bars, memoized on their data so hovering never redraws the bars. */
const BarPlot = memo(function BarPlot({ rows, series, format, max, height, width, maxBar }: BarPlotProps) {
  const [lower, upper] = series;
  const box = plotBox(width, height, BAR_PAD);
  const band = box.width / Math.max(rows.length, 1);
  const barSize = Math.max(2, Math.min(maxBar, band * 0.8));
  const xOf = (index: number) => box.left + band * index + band / 2;
  const scale = (value: number) => (Math.min(value, max) / max) * (box.bottom - box.top);
  return (
    <svg
      aria-hidden="true"
      width={width}
      height={height}
      className="pointer-events-none absolute inset-0 overflow-visible"
    >
      <Axes width={width} height={height} pad={BAR_PAD} max={max} format={format} rows={rows} xGap={76} xOf={xOf} />
      {rows.map((row, index) => {
        // Missing samples draw as empty columns; the tooltip still reads the rows and says “无数据”.
        const low = scale(numberAt(row, lower.key) ?? 0);
        const high = Math.min(scale(numberAt(row, upper.key) ?? 0), box.bottom - box.top - low);
        const x = xOf(index) - barSize / 2;
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: columns are positional samples
          <g key={index}>
            {low > 0 && (
              <rect
                x={x}
                y={box.bottom - low}
                width={barSize}
                height={low}
                fill={lower.color}
                rx={high > 0 ? 0 : Math.min(2, low)}
              />
            )}
            {high > 0 && (
              <path d={roundedTop(x, box.bottom - low - high - (low > 0 ? 2 : 0), barSize, high)} fill={upper.color} />
            )}
          </g>
        );
      })}
    </svg>
  );
});

/**
 * Stacked bars (two series): 4px rounded data end, 2px surface gap between segments. While a column
 * is focused the others dim (an overlay, so the bars themselves don't re-render). Pass `cursor` /
 * `onCursor` to drive readouts outside the chart (the tooltip is then left to the caller).
 */
export function StackedBars({
  rows,
  series,
  format,
  height = 176,
  maxBar = 18,
  summary,
  cursor: cursorIndex,
  onCursor,
}: {
  rows: ChartRow[];
  /** Bottom segment first. */
  series: [ChartSeries, ChartSeries];
  format: (value: number) => string;
  height?: number;
  maxBar?: number;
  summary: string;
  cursor?: number | null;
  onCursor?: (index: number | null) => void;
}) {
  const cursor = useCursor(rows.length, onCursor ? { index: cursorIndex ?? null, onChange: onCursor } : undefined);
  const max = useMemo(() => {
    const totals = rows.map((row) => series.reduce((sum, item) => sum + (numberAt(row, item.key) ?? 0), 0));
    return niceMax(Math.max(...totals, 0) * 1.1);
  }, [rows, series]);

  return (
    <Frame
      height={height}
      pad={BAR_PAD}
      summary={summary}
      onKeyDown={cursor.onKeyDown}
      onRatio={(ratio) => cursor.setIndex(Math.min(rows.length - 1, Math.floor(ratio * rows.length)))}
      onLeave={() => cursor.setIndex(null)}
    >
      {(width) => {
        const box = plotBox(width, height, BAR_PAD);
        const band = box.width / Math.max(rows.length, 1);
        const xOf = (index: number) => box.left + band * index + band / 2;
        const hovered = cursor.index === null ? null : rows[cursor.index];
        return (
          <>
            <BarPlot
              rows={rows}
              series={series}
              format={format}
              max={max}
              height={height}
              width={width}
              maxBar={maxBar}
            />
            {hovered && cursor.index !== null && (
              <svg
                aria-hidden="true"
                width={width}
                height={height}
                className="pointer-events-none absolute inset-0 will-change-transform"
              >
                {/* Dim everything but the focused column. */}
                <rect
                  x={box.left}
                  y={box.top}
                  width={band * cursor.index}
                  height={box.bottom - box.top}
                  fill="var(--bg-raised)"
                  fillOpacity={0.55}
                />
                <rect
                  x={box.left + band * (cursor.index + 1)}
                  y={box.top}
                  width={Math.max(0, box.width - band * (cursor.index + 1))}
                  height={box.bottom - box.top}
                  fill="var(--bg-raised)"
                  fillOpacity={0.55}
                />
              </svg>
            )}
            {hovered && cursor.index !== null && !onCursor && (
              <Tooltip
                row={hovered}
                series={[...series].reverse()}
                format={format}
                x={xOf(cursor.index)}
                width={width}
              />
            )}
          </>
        );
      }}
    </Frame>
  );
}
