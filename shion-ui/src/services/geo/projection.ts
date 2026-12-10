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

/** 无法通过 IP 定位时，按浏览器时区估算一个起点。 */
const timeZoneCoords: Record<string, { at: LngLat; label: string }> = {
  'Asia/Shanghai': { at: [121.47, 31.23], label: '上海' },
  'Asia/Chongqing': { at: [106.55, 29.56], label: '重庆' },
  'Asia/Urumqi': { at: [87.62, 43.83], label: '乌鲁木齐' },
  'Asia/Hong_Kong': { at: [114.17, 22.32], label: '香港' },
  'Asia/Macau': { at: [113.54, 22.2], label: '澳门' },
  'Asia/Taipei': { at: [121.56, 25.04], label: '台北' },
  'Asia/Tokyo': { at: [139.69, 35.69], label: '东京' },
  'Asia/Seoul': { at: [126.98, 37.57], label: '首尔' },
  'Asia/Singapore': { at: [103.82, 1.35], label: '新加坡' },
  'Asia/Kuala_Lumpur': { at: [101.69, 3.14], label: '吉隆坡' },
  'Asia/Bangkok': { at: [100.5, 13.75], label: '曼谷' },
  'Asia/Dubai': { at: [55.27, 25.2], label: '迪拜' },
  'Asia/Kolkata': { at: [77.21, 28.61], label: '新德里' },
  'Australia/Sydney': { at: [151.21, -33.87], label: '悉尼' },
  'Europe/London': { at: [-0.13, 51.51], label: '伦敦' },
  'Europe/Paris': { at: [2.35, 48.86], label: '巴黎' },
  'Europe/Berlin': { at: [13.4, 52.52], label: '柏林' },
  'Europe/Amsterdam': { at: [4.9, 52.37], label: '阿姆斯特丹' },
  'Europe/Moscow': { at: [37.62, 55.76], label: '莫斯科' },
  'America/New_York': { at: [-74.0, 40.71], label: '纽约' },
  'America/Chicago': { at: [-87.63, 41.88], label: '芝加哥' },
  'America/Denver': { at: [-104.99, 39.74], label: '丹佛' },
  'America/Los_Angeles': { at: [-118.24, 34.05], label: '洛杉矶' },
  'America/Toronto': { at: [-79.38, 43.65], label: '多伦多' },
  'America/Sao_Paulo': { at: [-46.63, -23.55], label: '圣保罗' },
};

export function timeZoneOrigin(): { at: LngLat; label: string } {
  let zone = '';
  try {
    zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    zone = '';
  }
  return timeZoneCoords[zone] ?? { at: [121.47, 31.23], label: '上海' };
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
