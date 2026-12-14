import {
  ArrowDataTransferHorizontalIcon as ArrowDataTransferHorizontal,
  ArrowDownToLineIcon as ArrowDownToLine,
  ArrowUpFromLineIcon as ArrowUpFromLine,
  SourceCodeIcon as FileJson2,
  LayoutDashboardIcon as LayoutDashboard,
  Route01Icon as Route,
  SlidersHorizontalIcon as SlidersHorizontal,
} from '@hugeicons/core-free-icons';
import type { IconSvgElement } from '@hugeicons/react';

/** 客户端详情分区：概览与 Xray 配置；导航链接共用此目录。 */
export type ServerSection = 'overview' | 'inbounds' | 'outbounds' | 'forwards' | 'routing' | 'settings' | 'config';

export type SectionMeta = { value: ServerSection; label: string; icon: IconSvgElement; hint: string };

export const overviewSection: SectionMeta = {
  value: 'overview',
  label: '概览',
  icon: LayoutDashboard,
  hint: '监控、事件与服务器信息',
};

export const xraySections: SectionMeta[] = [
  { value: 'inbounds', label: '入站', icon: ArrowDownToLine, hint: '协议、端口、客户端与传输' },
  { value: 'outbounds', label: '出站', icon: ArrowUpFromLine, hint: '直连、阻断与上游代理' },
  {
    value: 'forwards',
    label: '端口转发',
    icon: ArrowDataTransferHorizontal,
    hint: '将端口流量透明转发到已有入站或指定地址',
  },
  { value: 'routing', label: '路由', icon: Route, hint: '分流规则与默认出站' },
  {
    value: 'settings',
    label: '高级设置',
    icon: SlidersHorizontal,
    hint: '通用、连接策略、日志、DNS、出站观测与附加 JSON',
  },
  { value: 'config', label: '配置预览', icon: FileJson2, hint: '生成的 config.json 与同步' },
];

export const serverSections: SectionMeta[] = [overviewSection, ...xraySections];

export function serverSectionHref(id: string, section: ServerSection) {
  return section === 'overview' ? `/clients/${id}` : `/clients/${id}?tab=${section}`;
}
