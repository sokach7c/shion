import type { UserInfo } from '@/apis/clash';
import type { Dto } from '@/apis/dto';
import type { PlanInbound, ProxyPlan, UsageSnapshot, UserPlan } from '@/services/plans/model';
import { formatBytes } from '@/utils/format';

export type SubscriptionNode = {
  key: string;
  name: string;
  protocol: string;
  /** 节点所在地区说明（机房、线路），为空时显示协议。 */
  region?: string;
  /** 节点启用状态；false 表示管理员暂停。 */
  enabled?: boolean;
  /** 节点 Agent 是否在线；false 时保留最近上报的用量。 */
  connected?: boolean;
};

export type SubscriptionFormat = Dto<'SubscriptionFormat'>;
export type SubscriptionTarget = SubscriptionFormat['target'];

/** `/my/subscription` 响应。 */
export type SubscriptionOverview = {
  direct_bindings?: (PlanInbound & {
    id: string;
    enabled: boolean;
    starts_at: string;
    expires_at: string;
    is_reset: boolean;
    reset_day: number;
    usage: UsageSnapshot | null;
  })[];
  plan: ProxyPlan | null;
  assignment: UserPlan | null;
  nodes: SubscriptionNode[];
  formats: SubscriptionFormat[];
  /** 订阅外链到期时间；null 表示尚无有效外链。 */
  links_expires_at: string | null;
  /** 管理员是否配置了应用公共地址；未配置时链接来自当前访问域名。 */
  public_url_configured: boolean;
  warnings: string[];
};

/** `/my/subscription/export` 响应：一次性导出的原始节点分享链接。 */
export type SubscriptionExport = {
  nodes: { key: string; name: string; protocol: string; link: string }[];
  warnings: string[];
};

export const AUTO_UPDATE_MIN_HOURS = 0.1;
export const AUTO_UPDATE_DEFAULT_HOURS = 12;

const INFO_NODE_RE =
  /^(剩余流量|剩余订阅流量|距离下次重置剩余|套餐到期|订阅到期|到期时间|过期时间)\s*[:：]|^(余额|会员)\s*\||(版本太旧|请更新|更新软件|去官网更新)/;

/** 机场常把流量、到期等信息写成节点名，这类节点不参与自动测速与分流 */
export function isInfoNode(name: string) {
  return INFO_NODE_RE.test(name.trim());
}

export function formatExpire(expire: number | undefined) {
  if (!expire) return null;
  return new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(
    new Date(expire * 1000),
  );
}

export function userInfoSummary(info: UserInfo | undefined) {
  if (!info) return null;
  const used = (info.upload ?? 0) + (info.download ?? 0);
  const hasTraffic = info.total !== undefined || info.upload !== undefined || info.download !== undefined;
  if (!hasTraffic && !info.expire) return null;
  const ratio = info.total ? Math.min(1, used / info.total) : null;
  return {
    used,
    total: info.total,
    ratio,
    expire: formatExpire(info.expire),
    expired: info.expire ? info.expire * 1000 < Date.now() : false,
    label: info.total
      ? `${formatBytes(used)} / ${formatBytes(info.total)}`
      : hasTraffic
        ? `已用 ${formatBytes(used)}`
        : null,
  };
}

export function formatInterval(seconds: number | null) {
  if (!seconds) return '未开启';
  const hours = seconds / 3600;
  return `每 ${Number.isInteger(hours) ? hours : Number(hours.toFixed(2))} 小时`;
}

/** 输入的小时数转换为秒；不合法时返回错误提示 */
export function parseIntervalHours(text: string): { seconds: number } | { error: string } {
  const hours = Number(text);
  if (!text.trim() || !Number.isFinite(hours)) return { error: '请输入小时数' };
  if (hours < AUTO_UPDATE_MIN_HOURS) return { error: `最小间隔为 ${AUTO_UPDATE_MIN_HOURS} 小时` };
  return { seconds: Math.round(hours * 3600) };
}

/** 自动更新间隔的常用预设（小时）。 */
export const INTERVAL_PRESETS = [6, 12, 24, 72];

/** 小时数最多保留两位小数，不补零。 */
export function formatHours(hours: number) {
  return String(Math.round(hours * 100) / 100);
}
