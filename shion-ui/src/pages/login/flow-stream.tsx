/** 飞线流水动画：仪表盘流量走向图与登录封面共用。 */

/** 光带亮度按带宽占比分档（只在跨档时变化）。 */
function streamTone(weight: number) {
  if (weight > 0.66) return { glow: 0.22, body: 0.9 };
  if (weight > 0.33) return { glow: 0.18, body: 0.8 };
  return { glow: 0.14, body: 0.7 };
}

/** 每趟之间的停顿（秒）：同一条飞线上同一时间只有一段光带。 */
const STREAM_PAUSE = 2.6;

/**
 * 流量发送（流水）：每趟一段浅色光带从起点缓缓流到节点，流完停顿片刻再开始下一趟，同一条线上同一时间只有一段。
 * 描边使用起点 → 终点方向的线性渐变（两端透明、pad 延展），光带为「淡尾 → 亮头 → 消隐」；
 * SMIL animateTransform 把渐变从起点之前平移到终点之后，缓入缓出，最后一段时间停在终点之外作为间隔。
 * 外层一条更宽更淡的同色描边作柔光；按 index 错开相位；起终点重合时不绘制。
 */
export function FlowStream({
  id,
  arc,
  start,
  end,
  color,
  width,
  weight,
  index,
}: {
  id: string;
  arc: { d: string; length: number };
  start: [number, number];
  end: [number, number];
  color: string;
  width: number;
  weight: number;
  index: number;
}) {
  const distance = Math.hypot(end[0] - start[0], end[1] - start[1]);
  if (distance < 1) return null;
  const { glow, body } = streamTone(weight);
  const ux = (end[0] - start[0]) / distance;
  const uy = (end[1] - start[1]) / distance;
  const band = Math.min(28, Math.max(10, distance * 0.3));
  // 行程：近处约 3 秒、跨洋约 6 秒，随后停顿
  const travel = 2.4 + distance / 45;
  const total = travel + STREAM_PAUSE;
  const at = (k: number) => `${(ux * k).toFixed(3)} ${(uy * k).toFixed(3)}`;
  const begin = `${(-((index * 0.37) % 1) * total).toFixed(2)}s`;
  const gradient = `${id}-flow`;
  return (
    <g pointerEvents="none">
      <defs>
        <linearGradient
          id={gradient}
          gradientUnits="userSpaceOnUse"
          x1={start[0]}
          y1={start[1]}
          x2={start[0] + ux * band}
          y2={start[1] + uy * band}
        >
          <stop offset="0" style={{ stopColor: color, stopOpacity: 0 }} />
          <stop offset="0.45" style={{ stopColor: color, stopOpacity: 0.15 }} />
          <stop offset="0.8" style={{ stopColor: color, stopOpacity: 0.8 }} />
          <stop offset="0.9" style={{ stopColor: color, stopOpacity: 1 }} />
          <stop offset="1" style={{ stopColor: color, stopOpacity: 0 }} />
          <animateTransform
            attributeName="gradientTransform"
            type="translate"
            values={`${at(-band)};${at(distance + band * 0.2)};${at(distance + band * 0.2)}`}
            keyTimes={`0;${(travel / total).toFixed(3)};1`}
            calcMode="spline"
            keySplines="0.4 0 0.3 1;0 0 1 1"
            dur={`${total.toFixed(2)}s`}
            begin={begin}
            repeatCount="indefinite"
          />
        </linearGradient>
      </defs>
      <path
        d={arc.d}
        fill="none"
        stroke={`url(#${gradient})`}
        strokeWidth={width * 3.4}
        strokeLinecap="round"
        opacity={glow}
      />
      <path
        d={arc.d}
        fill="none"
        stroke={`url(#${gradient})`}
        strokeWidth={width * 1.1}
        strokeLinecap="round"
        opacity={body}
      />
    </g>
  );
}
