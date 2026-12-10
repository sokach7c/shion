import {
  Location01Icon as Locate,
  MinusSignIcon as Minus,
  PlusSignIcon as Plus,
  Rotate01Icon as Rotate,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon, type IconSvgElement } from '@hugeicons/react';
import { useQuery } from '@tanstack/react-query';
import { useReducedMotion } from 'motion/react';
import { useTheme } from 'next-themes';
import { type PointerEvent as ReactPointerEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { getClientLocationApi } from '@/apis/system-settings';
import { CountryFlag } from '@/components/display/country-flag';
import { IconButton } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { approxLocalTime, type City, regionLabels } from '@/pages/dashboard/cities';
import { type LngLat, timeZoneOrigin } from '@/services/geo/projection';
import { DOT_LEFT, DOT_STEP, DOT_TOP, landRows } from '@/services/geo/world-dots';
import { queryKeys } from '@/services/query-keys';
import { formatBitRate } from '@/utils/format';

const rad = Math.PI / 180;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const wrap = (lng: number) => ((((lng + 180) % 360) + 360) % 360) - 180;
const unit = ([lng, lat]: LngLat): [number, number, number] => [
  Math.cos(lat * rad) * Math.cos(lng * rad),
  Math.cos(lat * rad) * Math.sin(lng * rad),
  Math.sin(lat * rad),
];

/** 画布读不到 CSS 变量：探针挂到文档上解析当前主题的实际颜色。 */
function resolveColors(theme?: string) {
  const probe = document.createElement('span');
  probe.style.display = 'none';
  if (theme === 'light' || theme === 'dark') probe.style.colorScheme = theme;
  document.body.appendChild(probe);
  const read = (value: string, fallback: string) => {
    probe.style.color = value;
    return getComputedStyle(probe).color || fallback;
  };
  const colors = {
    fg: read('var(--fg-1)', '#ededef'),
    dot: read('var(--fg-2)', '#a1a1aa'),
    accent: read('var(--accent)', '#ff6a2b'),
    amber: read('var(--data-amber)', '#f5b53d'),
    rose: read('var(--data-rose)', '#ff5c8a'),
    surface: read('var(--bg-surface)', '#111113'),
    sphere: read('var(--bg-raised)', '#17171a'),
  };
  probe.remove();
  return colors;
}
type Colors = ReturnType<typeof resolveColors>;

/** 为解析出的 CSS 颜色附加透明度，兼容 rgb(...)、rgba(...) 及空格语法颜色函数。 */
function alpha(color: string, value: number) {
  if (color.startsWith('rgb(') && color.includes(','))
    return color.replace('rgb(', 'rgba(').replace(')', `, ${value})`);
  if (color.startsWith('rgba(')) return color.replace(/,\s*[\d.]+\)$/, `, ${value})`);
  if (color.endsWith(')')) return `${color.slice(0, -1)} / ${value})`;
  return color;
}

type View = { lng: number; lat: number; zoom: number };
type Hit = { key: string; x: number; y: number; r: number; visible: boolean };

/** 正射投影：v 为（可带高度的）球面向量，返回屏幕偏移与朝向（>0 朝向观察者）。 */
function projector(view: View, radius: number) {
  const cl = Math.cos(view.lng * rad);
  const sl = Math.sin(view.lng * rad);
  const cp = Math.cos(view.lat * rad);
  const sp = Math.sin(view.lat * rad);
  return (x: number, y: number, z: number) => {
    const across = x * cl + y * sl;
    return { x: radius * (y * cl - x * sl), y: -radius * (cp * z - sp * across), depth: sp * z + cp * across };
  };
}

/** 起点到终点的大圆弧采样，中段抬离球面，距离越远抬得越高。 */
function arcSamples(from: LngLat, to: LngLat, count = 56) {
  const a = unit(from);
  const b = unit(to);
  const omega = Math.acos(clamp(a[0] * b[0] + a[1] * b[1] + a[2] * b[2], -1, 1));
  const lift = Math.min(0.32, 0.06 + omega * 0.16);
  const points: [number, number, number][] = [];
  for (let i = 0; i <= count; i++) {
    const t = i / count;
    let p: [number, number, number];
    if (omega < 1e-6) p = a;
    else {
      const s = Math.sin(omega);
      const wa = Math.sin((1 - t) * omega) / s;
      const wb = Math.sin(t * omega) / s;
      p = [a[0] * wa + b[0] * wb, a[1] * wa + b[1] * wb, a[2] * wa + b[2] * wb];
    }
    const h = 1 + lift * Math.sin(Math.PI * t);
    points.push([p[0] * h, p[1] * h, p[2] * h]);
  }
  return points;
}

function ControlButton({
  icon,
  label,
  active,
  onClick,
}: {
  icon: IconSvgElement;
  label: string;
  active?: boolean;
  onClick: () => void;
}) {
  return (
    <IconButton
      size="md"
      label={label}
      title={label}
      aria-pressed={active}
      onClick={onClick}
      className={cn('focus-visible:ring-2 focus-visible:ring-[var(--focus)]', active && 'bg-active text-fg')}
    >
      <HugeiconsIcon icon={icon} strokeWidth={1.5} />
    </IconButton>
  );
}

export function Globe({
  cities,
  visible,
  origin,
  selected,
  onSelect,
  resetSignal,
}: {
  cities: City[];
  /** 搜索筛选下仍显示的城市 */
  visible: Set<string>;
  origin: FlightOrigin;
  selected: string | null;
  onSelect: (key: string | null) => void;
  resetSignal: number;
}) {
  const reduce = useReducedMotion();
  const { resolvedTheme } = useTheme();
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const tip = useRef<HTMLDivElement>(null);
  const [land, setLand] = useState<LandDots | null>(null);
  const [landError, setLandError] = useState('');
  const [hovered, setHovered] = useState<string | null>(null);
  const [spin, setSpin] = useState(true);
  const view = useRef<View>({ lng: origin.at[0], lat: clamp(origin.at[1], -50, 50), zoom: 1 });
  const target = useRef<View>({ ...view.current });
  const hits = useRef<Hit[]>([]);
  const drag = useRef<{ x: number; y: number; lng: number; lat: number; moved: boolean } | null>(null);
  // 用户拖动、缩放或选中后，不再因起点定位结果而自动转向。
  const interacted = useRef(false);
  const colors = useRef<Colors | null>(null);

  // 每帧读取的最新输入，避免为它们重建动画循环。
  const input = useRef({ cities, visible, selected, hovered, spin, origin, reduce });
  useLayoutEffect(() => {
    input.current = { cities, visible, selected, hovered, spin, origin, reduce };
  }, [cities, visible, selected, hovered, spin, origin, reduce]);

  const arcs = useMemo(
    () => new Map(cities.map((city) => [city.key, arcSamples(origin.at, city.at)])),
    [cities, origin.at],
  );
  const arcsRef = useRef(arcs);
  useLayoutEffect(() => {
    arcsRef.current = arcs;
  }, [arcs]);

  useEffect(() => {
    let alive = true;
    loadLandDots()
      .then((dots) => alive && setLand(dots))
      .catch((error: Error) => alive && setLandError(error.message));
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    colors.current = resolveColors(resolvedTheme);
    // next-themes 的父级 effect 可能晚于子组件更新 html[data-theme]，额外监听文档属性与系统配色变化。
    const sync = () => {
      colors.current = resolveColors();
    };
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class', 'style'] });
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    media.addEventListener('change', sync);
    return () => {
      observer.disconnect();
      media.removeEventListener('change', sync);
    };
  }, [resolvedTheme]);

  // 选中城市 / 地区 / 重置时转向目标。
  // biome-ignore lint/correctness/useExhaustiveDependencies: 只在选中变化时转向；城市数据刷新不应打断拖动。
  useEffect(() => {
    const city = cities.find((item) => item.key === selected);
    if (city) target.current = { ...target.current, lng: city.at[0], lat: clamp(city.at[1], -55, 55) };
  }, [selected]);
  // 起点首次定位或位置变化时转向起点（定位结果常晚于首帧到达，且可能位于地球背面）。
  const originKey = `${origin.source}:${origin.at[0]},${origin.at[1]}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: originKey 已概括起点变化；用户操作后不打断视角。
  useEffect(() => {
    if (origin.source === 'pending' || interacted.current) return;
    target.current = { ...target.current, lng: origin.at[0], lat: clamp(origin.at[1], -50, 50) };
  }, [originKey]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 重置信号触发回到原点；原点变化本身不应打断拖动。
  useEffect(() => {
    if (!resetSignal) return;
    target.current = { lng: origin.at[0], lat: clamp(origin.at[1], -50, 50), zoom: 1 };
  }, [resetSignal]);

  useEffect(() => {
    const element = canvas.current;
    const container = box.current;
    if (!element || !container) return;
    const context = element.getContext('2d');
    if (!context) return;
    let width = 0;
    let height = 0;
    let frame = 0;
    let last = performance.now();
    const resize = () => {
      const rect = container.getBoundingClientRect();
      const ratio = Math.min(2, window.devicePixelRatio || 1);
      width = rect.width;
      height = rect.height;
      element.width = Math.round(width * ratio);
      element.height = Math.round(height * ratio);
      element.style.width = `${width}px`;
      element.style.height = `${height}px`;
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
    };
    const observer = new ResizeObserver(resize);
    observer.observe(container);
    resize();

    const render = (now: number) => {
      frame = requestAnimationFrame(render);
      const dt = Math.min(64, now - last);
      last = now;
      const state = input.current;
      colors.current ??= resolveColors();
      const palette = colors.current;
      const v = view.current;
      const goal = target.current;
      const animate = !state.reduce;
      if (animate && state.spin && !state.selected && !drag.current) goal.lng += dt * 0.004;
      if (drag.current) Object.assign(v, goal);
      else {
        const ease = state.reduce ? 1 : 1 - (1 - 0.09) ** (dt / 16);
        let delta = wrap(goal.lng - v.lng);
        if (Math.abs(delta) < 0.001) delta = 0;
        v.lng = wrap(v.lng + delta * ease);
        v.lat += (goal.lat - v.lat) * ease;
        v.zoom += (goal.zoom - v.zoom) * ease;
      }
      goal.lng = wrap(goal.lng);

      const cx = width >= 760 ? width * 0.62 : width / 2;
      const cy = height / 2;
      const radius = Math.min(width * (width >= 760 ? 0.35 : 0.45), height * 0.46) * v.zoom;
      const project = projector(v, radius);
      context.clearRect(0, 0, width, height);

      // 光晕与球体
      const glow = context.createRadialGradient(cx, cy, radius * 0.85, cx, cy, radius * 1.45);
      glow.addColorStop(0, alpha(palette.fg, 0.09));
      glow.addColorStop(1, alpha(palette.fg, 0));
      context.fillStyle = glow;
      context.fillRect(0, 0, width, height);
      const body = context.createRadialGradient(cx - radius * 0.35, cy - radius * 0.4, radius * 0.1, cx, cy, radius);
      body.addColorStop(0, alpha(palette.fg, 0.07));
      body.addColorStop(1, alpha(palette.fg, 0.015));
      context.beginPath();
      context.arc(cx, cy, radius, 0, Math.PI * 2);
      context.fillStyle = palette.surface;
      context.fill();
      context.fillStyle = body;
      context.fill();
      context.strokeStyle = alpha(palette.fg, 0.1);
      context.lineWidth = 1;
      context.stroke();

      // 陆地点阵：按朝向分四档透明度，靠近边缘的点更淡，形成球面感。
      if (land) {
        const size = Math.max(1, Math.min(2.2, radius / 190));
        const levels = [new Path2D(), new Path2D(), new Path2D(), new Path2D()];
        for (let i = 0; i < land.length; i += 5) {
          const p = project(land[i], land[i + 1], land[i + 2]);
          if (p.depth <= 0.02) continue;
          const level = p.depth > 0.75 ? 3 : p.depth > 0.45 ? 2 : p.depth > 0.2 ? 1 : 0;
          levels[level].rect(cx + p.x - size / 2, cy + p.y - size / 2, size, size);
        }
        const opacity = [0.18, 0.32, 0.5, 0.7];
        levels.forEach((path, level) => {
          context.fillStyle = alpha(palette.dot, opacity[level]);
          context.fill(path);
        });
      }

      const shown = state.cities.filter((city) => state.visible.has(city.key));
      const focus = state.selected ?? state.hovered;

      // 飞线：起点到每个城市的大圆弧；选中 / 悬停的城市高亮，其余变淡。
      const time = now / 1000;
      const located = state.origin.source !== 'pending';
      for (const city of located ? shown : []) {
        const samples = arcsRef.current.get(city.key);
        if (!samples) continue;
        const active = focus === city.key;
        const muted = focus !== null && !active;
        context.beginPath();
        let open = false;
        const screen: ({ x: number; y: number } | null)[] = [];
        for (const [x, y, z] of samples) {
          const p = project(x, y, z);
          const outside = Math.hypot(p.x, p.y) > radius;
          const seen = p.depth > 0 || outside;
          screen.push(seen ? { x: cx + p.x, y: cy + p.y } : null);
          if (!seen) {
            open = false;
            continue;
          }
          if (open) context.lineTo(cx + p.x, cy + p.y);
          else context.moveTo(cx + p.x, cy + p.y);
          open = true;
        }
        const offline = city.health.tone === 'down' || city.health.tone === 'idle';
        context.setLineDash(offline ? [3, 4] : []);
        context.strokeStyle = alpha(palette.fg, active ? 0.85 : muted ? 0.1 : 0.32);
        context.lineWidth = active ? 1.6 : 1;
        context.stroke();
        context.setLineDash([]);
        // 流动的光点：只给仍在传输的城市，暂停或减少动态时不画。
        if (animate && !offline && !muted) {
          const speed = 0.28 + Math.min(0.5, city.share);
          const head = (time * speed + city.rank * 0.37) % 1;
          const index = Math.floor(head * (screen.length - 1));
          const tail = Math.max(0, index - 7);
          context.beginPath();
          let started = false;
          for (let i = tail; i <= index; i++) {
            const point = screen[i];
            if (!point) {
              started = false;
              continue;
            }
            if (started) context.lineTo(point.x, point.y);
            else context.moveTo(point.x, point.y);
            started = true;
          }
          context.strokeStyle = alpha(palette.accent, active ? 1 : 0.8);
          context.lineWidth = active ? 2.4 : 1.8;
          context.lineCap = 'round';
          context.stroke();
        }
      }

      // 起点：访问者位置（主题色脉冲）
      const start = project(...unit(state.origin.at));
      if (located && start.depth > 0) {
        const pulse = animate ? (time % 2) / 2 : 0.4;
        context.beginPath();
        context.arc(cx + start.x, cy + start.y, 4 + pulse * 10, 0, Math.PI * 2);
        context.fillStyle = alpha(palette.accent, 0.35 * (1 - pulse));
        context.fill();
        context.beginPath();
        context.arc(cx + start.x, cy + start.y, 4, 0, Math.PI * 2);
        context.fillStyle = palette.accent;
        context.fill();
      }

      // 城市标记：大小按实时带宽；选中带光晕；异常加虚线环。
      const maxRate = Math.max(1, ...shown.map((city) => city.rate));
      const placed: Hit[] = [];
      for (const city of shown) {
        const p = project(...unit(city.at));
        const r = 3.5 + 7 * Math.sqrt(city.rate / maxRate);
        const x = cx + p.x;
        const y = cy + p.y;
        const front = p.depth > 0;
        placed.push({ key: city.key, x, y, r, visible: front });
        if (!front) continue;
        const fade = clamp(p.depth * 2.2, 0.35, 1);
        const active = state.selected === city.key;
        if (active) {
          context.beginPath();
          context.arc(x, y, r * 4.2, 0, Math.PI * 2);
          context.fillStyle = alpha(palette.fg, 0.1);
          context.fill();
          context.beginPath();
          context.arc(x, y, r * 2.4, 0, Math.PI * 2);
          context.fillStyle = alpha(palette.fg, 0.12);
          context.fill();
        }
        if (city.alert) {
          context.beginPath();
          context.arc(x, y, r + 7, 0, Math.PI * 2);
          context.setLineDash([3, 3]);
          context.strokeStyle = alpha(city.health.tone === 'down' ? palette.rose : palette.amber, fade);
          context.lineWidth = 1.5;
          context.stroke();
          context.setLineDash([]);
        }
        const warned = (city.firing ?? 0) > 0;
        // 有进行中告警：红色实线环向外扩散（减少动态时为静止的环）。
        if (warned) {
          const pulse = animate ? (time % 1.6) / 1.6 : 0.35;
          context.beginPath();
          context.arc(x, y, r + 4 + pulse * 12, 0, Math.PI * 2);
          context.strokeStyle = alpha(palette.rose, fade * (animate ? 0.75 * (1 - pulse) : 0.55));
          context.lineWidth = 2;
          context.stroke();
        }
        context.beginPath();
        context.arc(x, y, active ? r * 1.35 : r, 0, Math.PI * 2);
        context.fillStyle = warned ? alpha(palette.rose, fade) : alpha(palette.fg, fade);
        context.fill();
        context.strokeStyle = alpha(palette.surface, fade);
        context.lineWidth = 2;
        context.stroke();
      }
      hits.current = placed;

      // 提示卡跟随标记；标记转到背面时隐藏。
      const card = tip.current;
      if (card) {
        const hit = placed.find((item) => item.key === (state.hovered ?? state.selected));
        if (hit?.visible) {
          const right = hit.x + 260 > width;
          card.style.opacity = '1';
          card.style.transform = `translate(${right ? hit.x - hit.r - 236 : hit.x + hit.r + 16}px, ${clamp(hit.y - 20, 8, height - 140)}px)`;
        } else card.style.opacity = '0';
      }
    };
    frame = requestAnimationFrame(render);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [land]);

  const hitAt = (x: number, y: number) =>
    hits.current
      .filter((hit) => hit.visible && Math.hypot(hit.x - x, hit.y - y) <= hit.r + 8)
      .sort((a, b) => Math.hypot(a.x - x, a.y - y) - Math.hypot(b.x - x, b.y - y))[0]?.key ?? null;
  const local = (event: ReactPointerEvent) => {
    const rect = box.current?.getBoundingClientRect();
    return rect ? { x: event.clientX - rect.left, y: event.clientY - rect.top } : { x: 0, y: 0 };
  };

  const focusKey = hovered ?? selected;
  const focusCity = cities.find((city) => city.key === focusKey);
  const warnedCities = cities.filter((city) => (city.firing ?? 0) > 0).length;

  return (
    <div className="absolute inset-0">
      <div
        ref={box}
        className={cn('absolute inset-0 touch-none', hovered ? 'cursor-pointer' : 'cursor-grab active:cursor-grabbing')}
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = {
            x: event.clientX,
            y: event.clientY,
            lng: target.current.lng,
            lat: target.current.lat,
            moved: false,
          };
        }}
        onPointerMove={(event) => {
          const current = drag.current;
          if (current) {
            const dx = event.clientX - current.x;
            const dy = event.clientY - current.y;
            if (Math.hypot(dx, dy) > 4) current.moved = true;
            interacted.current ||= current.moved;
            const radius = Math.max(120, (box.current?.clientHeight ?? 600) * 0.46 * view.current.zoom);
            target.current.lng = current.lng - (dx / radius) * 57;
            target.current.lat = clamp(current.lat + (dy / radius) * 57, -70, 70);
            return;
          }
          const { x, y } = local(event);
          const key = hitAt(x, y);
          if (key !== hovered) setHovered(key);
        }}
        onPointerUp={(event) => {
          const current = drag.current;
          drag.current = null;
          if (current && !current.moved) {
            const { x, y } = local(event);
            const key = hitAt(x, y);
            if (key) {
              interacted.current = true;
              onSelect(key === selected ? null : key);
            }
          }
        }}
        onPointerLeave={() => setHovered(null)}
      >
        <canvas
          ref={canvas}
          role="img"
          aria-label={`点阵地球：从${origin.label}到 ${cities.length} 个城市的飞线${
            warnedCities ? `，${warnedCities} 个城市有进行中告警` : ''
          }`}
          className="block"
        />
      </div>

      <div
        ref={tip}
        aria-hidden={!focusCity}
        className="pointer-events-none absolute top-0 left-0 w-56 rounded-control bg-overlay p-2.5 opacity-0 shadow-popover ring-1 ring-line transition-opacity duration-150"
      >
        {focusCity && (
          <>
            <p className="flex items-center gap-1.5 text-13 font-medium text-fg">
              <CountryFlag country={focusCity.country} className="size-3.5" />
              <span className="truncate">{focusCity.city}</span>
            </p>
            <p className="mt-0.5 text-11 text-fg-3 tnum">
              {regionLabels[focusCity.region]} · 当地约 {approxLocalTime(focusCity.at)}
            </p>
            {(focusCity.firing ?? 0) > 0 && (
              <p className="mt-1.5 flex items-center gap-1.5 rounded-xs bg-rose/10 px-1.5 py-1 text-11 font-medium text-rose">
                <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-rose" />
                有进行中告警
              </p>
            )}
            <dl className="mt-2 grid grid-cols-3 gap-2 border-t border-line-subtle pt-2">
              <div>
                <dt className="mono-label text-fg-3">实时</dt>
                <dd className="mt-0.5 truncate text-13 font-medium figure text-fg">{formatBitRate(focusCity.rate)}</dd>
              </div>
              <div>
                <dt className="mono-label text-fg-3">节点</dt>
                <dd className="mt-0.5 text-13 font-medium figure text-fg">
                  {focusCity.online}/{focusCity.servers.length}
                </dd>
              </div>
              <div>
                <dt className="mono-label text-fg-3">占比</dt>
                <dd className="mt-0.5 text-13 font-medium figure text-fg">{(focusCity.share * 100).toFixed(1)}%</dd>
              </div>
            </dl>
          </>
        )}
      </div>

      {!land && (
        <p className="pointer-events-none absolute inset-x-0 top-1/2 text-center text-12 text-fg-3">
          {landError || '正在加载地球…'}
        </p>
      )}

      <p
        className="absolute bottom-4 left-4 flex max-w-[min(70%,360px)] items-center gap-2 rounded-control bg-raised/85 px-2.5 py-1.5 text-12 shadow-[inset_0_0_0_1px_var(--line-subtle)] backdrop-blur"
        title={[originSourceLabels[origin.source], origin.ip && `IP ${origin.ip}`, origin.reason]
          .filter(Boolean)
          .join(' · ')}
      >
        <span
          aria-hidden="true"
          className={cn(
            'size-2 shrink-0 rounded-full',
            origin.source === 'ip' || origin.source === 'egress' ? 'bg-accent' : 'bg-fg-4',
          )}
        />
        <span className="shrink-0 text-fg-3">起点</span>
        <span className="truncate text-fg">{origin.source === 'pending' ? '正在定位…' : origin.label}</span>
        {(origin.source === 'timezone' || origin.source === 'egress') && (
          <span className="shrink-0 text-fg-3">{origin.source === 'timezone' ? '时区估算' : '出口 IP'}</span>
        )}
      </p>

      <div className="absolute right-4 bottom-4 flex flex-col items-center gap-0.5 rounded-control bg-raised/85 p-1 shadow-[inset_0_0_0_1px_var(--line-subtle)] backdrop-blur">
        <ControlButton
          icon={Plus}
          label="放大"
          onClick={() => {
            interacted.current = true;
            target.current.zoom = clamp(target.current.zoom * 1.25, 0.6, 2.6);
          }}
        />
        <ControlButton
          icon={Minus}
          label="缩小"
          onClick={() => {
            interacted.current = true;
            target.current.zoom = clamp(target.current.zoom / 1.25, 0.6, 2.6);
          }}
        />
        <ControlButton
          icon={Locate}
          label={`回到起点：${origin.label}`}
          onClick={() => {
            target.current = { ...target.current, lng: origin.at[0], lat: clamp(origin.at[1], -50, 50) };
          }}
        />
        <ControlButton
          icon={Rotate}
          label={spin ? '停止自转' : '开始自转'}
          active={spin}
          onClick={() => setSpin((value) => !value)}
        />
      </div>
    </div>
  );
}

type LandDots = Float32Array;
let pending: Promise<LandDots> | null = null;

function loadLandDots(): Promise<LandDots> {
  if (!pending) {
    const values: number[] = [];
    const rad = Math.PI / 180;
    landRows.forEach((row, rowIndex) => {
      const lat = DOT_TOP - rowIndex * DOT_STEP;
      const phi = lat * rad;
      const step = DOT_STEP / Math.max(Math.cos(phi), 0.18);
      for (let lng = DOT_LEFT + step / 2; lng < 180; lng += step) {
        const column = Math.floor((lng - DOT_LEFT) / DOT_STEP);
        if (row[column] !== '#') continue;
        const lambda = lng * rad;
        values.push(Math.cos(phi) * Math.cos(lambda), Math.cos(phi) * Math.sin(lambda), Math.sin(phi), lng, lat);
      }
    });
    pending = Promise.resolve(new Float32Array(values));
  }
  return pending;
}

type FlightOrigin = {
  at: LngLat;
  /** 展示用位置名 */
  label: string;
  ip: string;
  /**
   * ip：后端 City MMDB 按请求 IP 定位；egress：请求来自主控所在网络，按主控公网出口 IP 定位；
   * timezone：定位失败时按浏览器时区估算；pending：定位中（不绘制起点与飞线）。
   */
  source: 'ip' | 'egress' | 'timezone' | 'pending';
  /** 退回时区估算的原因 */
  reason: string;
};

const originSourceLabels: Record<FlightOrigin['source'], string> = {
  ip: '按访问 IP 定位',
  egress: '按主控公网出口 IP 定位（本机或内网访问）',
  timezone: '按浏览器时区估算',
  pending: '正在定位…',
};

/** 飞线起点：当前访问者的 IP 位置，失败时退回浏览器时区。 */
export function useClientLocation() {
  const query = useQuery({
    queryKey: queryKeys.settings.location,
    queryFn: ({ signal }) => getClientLocationApi(signal),
    staleTime: 10 * 60_000,
    retry: 1,
    refetchOnWindowFocus: false,
  });
  const data = query.data;
  let origin: FlightOrigin;
  if (data && data.latitude !== null && data.longitude !== null) {
    origin = {
      at: [data.longitude, data.latitude],
      label: [data.country, data.city].filter(Boolean).join(' · ') || '未知位置',
      ip: data.ip,
      source: data.source === 'egress' ? 'egress' : 'ip',
      reason: '',
    };
  } else {
    // 定位中也先用时区位置计算城市距离，但不绘制起点与飞线，避免把估算位置当作真实起点。
    const fallback = timeZoneOrigin();
    origin = {
      at: fallback.at,
      label: fallback.label,
      ip: data?.ip ?? '',
      source: query.isPending ? 'pending' : 'timezone',
      reason: data?.error || query.error?.message || (query.isPending ? '' : '无法定位访问来源'),
    };
  }
  return { origin, query };
}
