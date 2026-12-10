import type { CSSProperties } from 'react';
import { cn } from '@/lib/utils';
import { DOT_LEFT, DOT_STEP, DOT_TOP, landRows } from '@/services/geo/world-dots';

const glow = (color: string, strength: number): CSSProperties => ({
  background: `radial-gradient(circle, color-mix(in oklab, var(${color}) ${strength}%, transparent), transparent 68%)`,
});

const HEIGHT = landRows.length * DOT_STEP;

/** 陆地点阵合成一条 path（每个点一段小圆弧），模块加载时生成一次。 */
const landPath = landRows
  .flatMap((row, y) =>
    [...row].map((cell, x) =>
      cell === '#' ? `M${x * DOT_STEP + 0.4} ${y * DOT_STEP + 1}a0.6 0.6 0 1 0 1.2 0a0.6 0.6 0 1 0 -1.2 0` : '',
    ),
  )
  .join('');

/** 示意的节点地区（香港、东京、新加坡、洛杉矶、法兰克福），仅作装饰光点，不代表真实数据。 */
const hubs: [number, number][] = [
  [114.2, 22.3],
  [139.7, 35.7],
  [103.8, 1.35],
  [-118.2, 34],
  [8.7, 50.1],
];
const toPoint = ([lng, lat]: [number, number]) => [lng - DOT_LEFT, DOT_TOP - lat] as const;

/** 虚化世界点阵：陆地点 + 几处发光节点，四周渐隐。 */
function WorldDots({ className }: { className?: string }) {
  return (
    <svg viewBox={`0 0 360 ${HEIGHT}`} aria-hidden="true" className={cn('absolute h-auto', className)}>
      <path d={landPath} fill="var(--accent)" />
      {hubs.map((hub) => {
        const [x, y] = toPoint(hub);
        return (
          <g key={hub.join()}>
            <circle cx={x} cy={y} r={5} fill="var(--accent)" opacity={0.25} />
            <circle cx={x} cy={y} r={1.6} fill="var(--accent)" />
          </g>
        );
      })}
    </svg>
  );
}

/**
 * 订阅门户背景的虚化层：三团缓慢漂移的大面积模糊光斑（accent / violet / teal）
 * + 顶部虚化的世界陆地点阵（复用仪表盘 `model/world-dots.ts`）。纯装饰，不响应指针；减少动态效果时光斑静止。
 */
export function PortalBackdrop() {
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
      <span
        className="absolute -top-48 -left-40 size-[560px] aurora-drift rounded-full blur-[80px]"
        style={glow('--accent', 34)}
      />
      <span
        className="absolute top-20 -right-48 size-[520px] aurora-drift rounded-full blur-[90px] [--drift-delay:-8s]"
        style={glow('--data-violet', 28)}
      />
      <span
        className="absolute -bottom-56 left-1/4 size-[620px] aurora-drift rounded-full blur-[100px] [--drift-delay:-16s]"
        style={glow('--data-teal', 18)}
      />
      <WorldDots className="top-6 left-1/2 w-[1120px] max-w-none -translate-x-1/2 [mask-image:radial-gradient(ellipse_at_center,black_25%,transparent_70%)] opacity-30 blur-[1px] max-sm:top-24 max-sm:w-[720px]" />
    </div>
  );
}
