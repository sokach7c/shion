import { useReducedMotion } from 'motion/react';
import { useTheme } from 'next-themes';
import { type CSSProperties, useEffect, useId, useMemo, useRef, useState } from 'react';
import { cn } from '@/lib/utils';
import { FlowStream } from '@/pages/login/flow-stream';
import { arcPath, chooseCut, MAP_HEIGHT, MAP_TOP, MAP_WIDTH, type MapCut, project } from '@/services/geo/projection';
import { DOT_LEFT, DOT_STEP, DOT_TOP, landRows } from '@/services/geo/world-dots';

/**
 * 登录封面：整面方格网格，陆地格子更亮、偶尔闪烁，世界地图由网格本身"长"出来；
 * 其上叠加与网格逐格对齐的飞线图，浅色流水（FlowStream）从固定的起点流向各模拟节点（本文件末尾 `coverNodes` 等固定装饰数据）。
 * 颜色只取主题变量，明暗切换后重绘；减少动态效果时只画静态网格与飞线。
 */

/** 每格对应的地图单位（度）：2° 点阵合并为 4° 方格。 */
const UNIT = DOT_STEP * 2;
/** 方格覆盖整张投影（360° × 180°），与飞线层的 viewBox 等比，二者逐格对齐。 */
const COLS = MAP_WIDTH / UNIT;
const ROWS = MAP_HEIGHT / UNIT;

const coarseCache = new Map<MapCut, Uint8Array>();

/**
 * 陆地掩码（行优先，1 为陆地）：第 c 列第 r 行对应投影坐标 x ∈ [c·UNIT, (c+1)·UNIT)、
 * y ∈ [r·UNIT, (r+1)·UNIT)，与 project() 一致。每个点阵样本覆盖以其经纬度为中心的 2° 方块，
 * 方格内任一部分是陆地即算陆地，保证日本、英国等小块陆地不丢。
 */
function coarseMask(cut: MapCut) {
  const cached = coarseCache.get(cut);
  if (cached) return cached;
  const mask = new Uint8Array(COLS * ROWS);
  const half = DOT_STEP / 2;
  landRows.forEach((row, rowIndex) => {
    const lat = DOT_TOP - rowIndex * DOT_STEP;
    const top = MAP_TOP - lat - half;
    const first = Math.max(0, Math.floor(top / UNIT));
    const last = Math.min(ROWS - 1, Math.floor((top + DOT_STEP - 1e-6) / UNIT));
    for (let column = 0; column < row.length; column++) {
      if (row[column] !== '#') continue;
      const [x] = project([DOT_LEFT + half + column * DOT_STEP, lat], cut);
      const col = Math.floor(x / UNIT) % COLS;
      for (let r = first; r <= last; r++) mask[r * COLS + col] = 1;
    }
  });
  coarseCache.set(cut, mask);
  return mask;
}

type Layout = { width: number; height: number; cell: number; left: number; top: number };

/** canvas 不认识 light-dark() / var()，借一个探针元素拿到解析后的颜色。 */
function resolveColor(host: HTMLElement, value: string) {
  const probe = document.createElement('span');
  probe.style.color = value;
  probe.style.display = 'none';
  host.appendChild(probe);
  const color = getComputedStyle(probe).color;
  probe.remove();
  return color;
}

function seeded(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) % 4294967296;
    return state / 4294967296;
  };
}

/** 地图放得下时整张居中；放不下时以取景中心居中，但不让地图边缘露出空白。 */
function place(view: number, size: number, focus: number) {
  if (size <= view) return Math.round((view - size) / 2);
  return Math.round(Math.min(0, Math.max(view - size, view / 2 - focus)));
}

/**
 * 格子边长取整像素保证锐利；地图随方格一起缩放，取景范围（coverFocus）约占面板宽度六成。
 * 以封面面板（而非视口）居中，取景中心垂直方向略偏上，给底部标题区留位置；网格铺满面板，不露空白。
 */
function computeLayout(width: number, height: number, cut: MapCut): Layout {
  const [x0, y0] = project([coverFocus.west, coverFocus.north], cut);
  const [x1, y1] = project([coverFocus.east, coverFocus.south], cut);
  const spanX = (x1 - x0) / UNIT;
  const spanY = (y1 - y0) / UNIT;
  const cell = Math.min(15, Math.max(9, Math.floor(Math.min((width * 0.62) / spanX, (height * 0.5) / spanY))));
  const focusX = ((x0 + x1) / 2 / UNIT) * cell;
  const focusY = ((y0 + y1) / 2 / UNIT) * cell;
  return {
    width,
    height,
    cell,
    left: place(width, cell * COLS, focusX),
    top: Math.round(height * 0.45 - focusY),
  };
}

type Flicker = { x: number; y: number; phase: number; speed: number; amp: number; accent: boolean };

function SquareGrid({ layout, cut }: { layout: Layout; cut: MapCut }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const reduce = useReducedMotion() ?? false;
  const { resolvedTheme } = useTheme();

  // biome-ignore lint/correctness/useExhaustiveDependencies: resolvedTheme：明暗切换后重新取色并重画底层
  useEffect(() => {
    const canvas = ref.current;
    const host = canvas?.parentElement;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !host || !ctx || !layout.width) return;

    const { width, height, cell, left, top } = layout;
    // 方格之间留 2px 缝，方块在格内居中，使格子中心与投影坐标重合
    const size = Math.max(4, cell - 2);
    const inset = (cell - size) / 2;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);

    const colors = { cell: resolveColor(host, 'var(--fg-3)'), accent: resolveColor(host, 'var(--accent)') };
    const mask = coarseMask(cut);
    const random = seeded(width * 31 + height);
    const flickers: Flicker[] = [];
    const land: { x: number; y: number }[] = [];

    // 底层：整面格子画进离屏画布，每帧直接贴图，只重绘闪烁格
    const base = document.createElement('canvas');
    base.width = canvas.width;
    base.height = canvas.height;
    const baseCtx = base.getContext('2d');
    if (!baseCtx) return;
    baseCtx.setTransform(ratio, 0, 0, ratio, 0, 0);
    baseCtx.fillStyle = colors.cell;
    const firstCol = -Math.ceil(left / cell);
    const firstRow = -Math.ceil(top / cell);
    const lastCol = Math.ceil((width - left) / cell);
    const lastRow = Math.ceil((height - top) / cell);
    for (let row = firstRow; row < lastRow; row++) {
      for (let col = firstCol; col < lastCol; col++) {
        const x = left + col * cell + inset;
        const y = top + row * cell + inset;
        const isLand = col >= 0 && col < COLS && row >= 0 && row < ROWS && mask[row * COLS + col] === 1;
        baseCtx.globalAlpha = isLand ? 0.3 : 0.07;
        baseCtx.fillRect(x, y, size, size);
        if (isLand) land.push({ x, y });
        const chance = isLand ? 0.16 : 0.025;
        if (random() < chance)
          flickers.push({
            x,
            y,
            phase: random() * Math.PI * 2,
            speed: 0.4 + random() * 0.8,
            amp: isLand ? 0.55 + random() * 0.4 : 0.2 + random() * 0.25,
            accent: isLand && random() < 0.12,
          });
      }
    }

    const pointer = { x: -1e4, y: -1e4, strength: 0, target: 0 };
    const draw = (time: number) => {
      ctx.clearRect(0, 0, width, height);
      ctx.globalAlpha = 1;
      ctx.drawImage(base, 0, 0, width, height);
      if (reduce) return;
      pointer.strength += (pointer.target - pointer.strength) * 0.12;
      // 横向扫描带：陆地格子在扫过时短暂提亮
      // 地图比面板宽，扫描带只走可见宽度
      const sweep = ((time * 0.022) % (width * 1.4)) - width * 0.2;
      ctx.fillStyle = colors.cell;
      for (const item of land) {
        const distance = Math.abs(item.x - sweep);
        if (distance > 80) continue;
        ctx.globalAlpha = (1 - distance / 80) ** 2 * 0.4;
        ctx.fillRect(item.x, item.y, size, size);
      }
      for (const item of flickers) {
        const level = Math.max(0, Math.sin(time * 0.0005 * item.speed + item.phase)) ** 6;
        if (level < 0.03) continue;
        ctx.fillStyle = item.accent ? colors.accent : colors.cell;
        ctx.globalAlpha = level * item.amp;
        ctx.fillRect(item.x, item.y, size, size);
      }
      // 指针附近的格子亮起
      if (pointer.strength > 0.02) {
        const radius = 120;
        ctx.fillStyle = colors.cell;
        const c0 = Math.floor((pointer.x - radius - left) / cell);
        const c1 = Math.ceil((pointer.x + radius - left) / cell);
        const r0 = Math.floor((pointer.y - radius - top) / cell);
        const r1 = Math.ceil((pointer.y + radius - top) / cell);
        for (let row = r0; row <= r1; row++) {
          for (let col = c0; col <= c1; col++) {
            const x = left + col * cell + inset;
            const y = top + row * cell + inset;
            const falloff = 1 - Math.hypot(x - pointer.x, y - pointer.y) / radius;
            if (falloff <= 0) continue;
            ctx.globalAlpha = falloff ** 2 * 0.5 * pointer.strength;
            ctx.fillRect(x, y, size, size);
          }
        }
      }
      ctx.globalAlpha = 1;
    };

    let frame = 0;
    let last = 0;
    const loop = (time: number) => {
      frame = requestAnimationFrame(loop);
      // 方格闪烁不需要满帧，30fps 足够
      if (time - last < 33 || document.visibilityState !== 'visible') return;
      last = time;
      draw(time);
    };
    draw(0);
    if (!reduce) frame = requestAnimationFrame(loop);

    const target = host.parentElement ?? host;
    const onMove = (event: PointerEvent) => {
      const box = host.getBoundingClientRect();
      pointer.x = event.clientX - box.left;
      pointer.y = event.clientY - box.top;
      pointer.target = 1;
    };
    const onLeave = () => {
      pointer.target = 0;
    };
    if (!reduce) {
      target.addEventListener('pointermove', onMove);
      target.addEventListener('pointerleave', onLeave);
    }
    return () => {
      cancelAnimationFrame(frame);
      target.removeEventListener('pointermove', onMove);
      target.removeEventListener('pointerleave', onLeave);
    };
  }, [layout, cut, reduce, resolvedTheme]);

  return <canvas ref={ref} className="absolute inset-0" />;
}

function Flights({ layout, cut }: { layout: Layout; cut: MapCut }) {
  const reduce = useReducedMotion() ?? false;
  const uid = `cover${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  const start = project(coverOrigin.at, cut);
  const flights = coverNodes.map((node, index) => {
    const end = project(node.at, cut);
    return { ...node, index, end, arc: arcPath(start, end) };
  });
  const color = 'var(--accent)';
  const pct = (x: number, y: number) => ({ left: `${(x / MAP_WIDTH) * 100}%`, top: `${(y / MAP_HEIGHT) * 100}%` });

  return (
    <div
      className="absolute"
      style={{
        left: layout.left,
        top: layout.top,
        width: layout.cell * COLS,
        height: layout.cell * ROWS,
      }}
    >
      <svg
        viewBox={`0 0 ${MAP_WIDTH} ${MAP_HEIGHT}`}
        aria-hidden="true"
        className="absolute inset-0 size-full overflow-visible"
      >
        {flights.map((flight) => {
          const width = 0.3 + flight.weight * 0.45;
          return (
            <g key={flight.code}>
              <path
                d={flight.arc.d}
                fill="none"
                stroke={color}
                strokeWidth={width}
                strokeLinecap="round"
                opacity={reduce ? 0.3 : 0.18}
              />
              {!reduce && (
                <FlowStream
                  id={`${uid}-arc-${flight.index}`}
                  arc={flight.arc}
                  start={start}
                  end={flight.end}
                  color={color}
                  width={width}
                  weight={flight.weight}
                  index={flight.index}
                />
              )}
            </g>
          );
        })}
        {flights.map((flight) => (
          <g key={flight.code}>
            {!reduce && (
              <circle
                cx={flight.end[0]}
                cy={flight.end[1]}
                r={1.3}
                fill={color}
                className="map-ping"
                style={{ '--delay': `${(flight.index * 0.35).toFixed(2)}s` } as CSSProperties}
              />
            )}
            <circle
              cx={flight.end[0]}
              cy={flight.end[1]}
              r={1.4}
              fill={color}
              stroke="var(--bg-inset)"
              strokeWidth={0.6}
            />
          </g>
        ))}
        {!reduce && <circle cx={start[0]} cy={start[1]} r={2} fill={color} className="map-ping" />}
        <circle cx={start[0]} cy={start[1]} r={2.4} fill="var(--bg-inset)" stroke={color} strokeWidth={0.9} />
        <circle cx={start[0]} cy={start[1]} r={1} fill={color} />
      </svg>
      {flights.map((flight) => (
        <span
          key={flight.code}
          className="absolute translate-x-2 -translate-y-1/2 font-mono text-10 tracking-wider text-fg-3"
          style={pct(flight.end[0], flight.end[1])}
        >
          {flight.code}
        </span>
      ))}
      <span
        className="absolute -translate-x-1/2 translate-y-3 rounded-pill bg-overlay px-1.5 py-0.5 text-11 whitespace-nowrap text-fg-2 shadow-popover ring-1 ring-line"
        style={pct(start[0], start[1])}
      >
        {coverOrigin.code} · {coverOrigin.name}
      </span>
    </div>
  );
}

export function FlightCover({ className }: { className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState<Layout>({ width: 0, height: 0, cell: 9, left: 0, top: 0 });
  const cut = useMemo(
    () =>
      chooseCut(
        coverOrigin.at,
        coverNodes.map((node) => node.at),
      ),
    [],
  );

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const measure = () => {
      const next = computeLayout(node.clientWidth, node.clientHeight, cut);
      // 逐项比较：只比宽高会在算法变化（热更新）后沿用旧的格子尺寸与偏移
      setLayout((prev) =>
        prev.width === next.width &&
        prev.height === next.height &&
        prev.cell === next.cell &&
        prev.left === next.left &&
        prev.top === next.top
          ? prev
          : next,
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [cut]);

  return (
    <div ref={ref} aria-hidden="true" className={cn('absolute inset-0 overflow-hidden', className)}>
      <div
        className="absolute inset-0"
        style={{ maskImage: 'radial-gradient(ellipse 85% 80% at 50% 45%, #000 45%, transparent 92%)' }}
      >
        <SquareGrid layout={layout} cut={cut} />
      </div>
      {layout.width > 0 && <Flights layout={layout} cut={cut} />}
    </div>
  );
}

/**
 * 登录封面飞线图的固定模拟数据：一个起点与若干服务区节点（经纬度、三字代码、带宽占比）。
 * 仅作装饰，不对应真实服务器；登录前也无法查询访问者位置，因此起点固定。
 */
type CoverNode = {
  code: string;
  name: string;
  /** [经度, 纬度] */
  at: [number, number];
  /** 0–1，决定线宽与数据包密度 */
  weight: number;
};

const coverOrigin: CoverNode = { code: 'SHA', name: '上海', at: [121.47, 31.23], weight: 1 };

/** 只保留几条跨洲的长距离线路，画面更干净。 */
const coverNodes: CoverNode[] = [
  { code: 'LAX', name: '洛杉矶', at: [-118.24, 34.05], weight: 0.8 },
  { code: 'LON', name: '伦敦', at: [-0.13, 51.51], weight: 0.6 },
  { code: 'SIN', name: '新加坡', at: [103.82, 1.35], weight: 0.65 },
  { code: 'SYD', name: '悉尼', at: [151.21, -33.87], weight: 0.45 },
];

/** 封面取景范围（经纬度）：决定方格大小；面板窄、地图放不下时以它的中心居中。 */
const coverFocus = { west: -18, east: 178, north: 70, south: -42 };
