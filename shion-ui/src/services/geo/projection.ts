/** 经纬度：[经度, 纬度] */
export type LngLat = [number, number];

/** 等距圆柱投影，1° = 1 单位，覆盖所有有效经纬度。 */
export const MAP_WIDTH = 360;
export const MAP_TOP = 90;
export const MAP_HEIGHT = 180;

/** Only finite, complete GEO coordinates place a node; 0 is a valid coordinate. */
export function clientCoordinates(client: { longitude: number | null; latitude: number | null }): LngLat | null {
  const { longitude, latitude } = client;
  return typeof longitude === 'number' &&
    typeof latitude === 'number' &&
    Number.isFinite(longitude) &&
    Number.isFinite(latitude) &&
    longitude >= -180 &&
    longitude <= 180 &&
    latitude >= -90 &&
    latitude <= 90
    ? [longitude, latitude]
    : null;
}

const mod = (value: number, base: number) => ((value % base) + base) % base;

/** 地图左边缘所在经度：大西洋切开（亚太居中）或白令海峡切开（欧美居中），均为 DOT_STEP 的偶数倍。 */
const CUTS = [-26, -170] as const;
export type MapCut = (typeof CUTS)[number];

/** 两点之间较短的经度方向是否跨过切线。 */
function crosses(from: number, to: number, cut: number) {
  let delta = mod(to - from + 180, 360) - 180;
  if (delta === -180) delta = 180;
  const start = mod(from - cut, 360);
  const end = start + delta;
  return end < 0 || end > 360;
}

/** 选一条不切断任何飞线（按经度较短方向）的切线；都切断时取切断最少者。 */
export function chooseCut(origin: LngLat, targets: LngLat[]): MapCut {
  let best: MapCut = CUTS[0];
  let fewest = Number.POSITIVE_INFINITY;
  for (const cut of CUTS) {
    const count = targets.filter((target) => crosses(origin[0], target[0], cut)).length;
    if (count < fewest) {
      fewest = count;
      best = cut;
    }
  }
  return best;
}

export function project([lng, lat]: LngLat, cut: MapCut): [number, number] {
  return [mod(lng - cut, 360), MAP_TOP - lat];
}

/** 起点到终点的上拱二次曲线；距离越远拱得越高。 */
export function arcPath(from: [number, number], to: [number, number]) {
  const [x1, y1] = from;
  const [x2, y2] = to;
  const distance = Math.hypot(x2 - x1, y2 - y1);
  const cx = (x1 + x2) / 2;
  const cy = Math.min(y1, y2) - Math.min(48, distance * 0.28);
  // 二次贝塞尔曲线长度：分段采样累加，供虚线动画计算行程
  let length = 0;
  let prev: [number, number] = [x1, y1];
  for (let step = 1; step <= 24; step++) {
    const t = step / 24;
    const point: [number, number] = [
      (1 - t) ** 2 * x1 + 2 * (1 - t) * t * cx + t ** 2 * x2,
      (1 - t) ** 2 * y1 + 2 * (1 - t) * t * cy + t ** 2 * y2,
    ];
    length += Math.hypot(point[0] - prev[0], point[1] - prev[1]);
    prev = point;
  }
  return { d: `M${x1} ${y1}Q${cx.toFixed(2)} ${cy.toFixed(2)} ${x2} ${y2}`, length };
}

/** 大圆距离（公里），用于估算链路远近。 */
export function distanceKm([lng1, lat1]: LngLat, [lng2, lat2]: LngLat) {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLng = (lng2 - lng1) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLng / 2) ** 2;
  return Math.round(6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}
