import {
  Activity01Icon as Activity,
  CpuIcon as Cpu,
  HardDriveIcon as HardDrive,
  RamMemoryIcon as Memory,
  WifiDisconnected01Icon as Offline,
  DashboardSpeed01Icon as Speed,
  ArrowDataTransferHorizontalIcon as Transfer,
} from '@hugeicons/core-free-icons';
import type { IconSvgElement } from '@hugeicons/react';
import { cn } from '@/lib/utils';

const metricIcons: Record<string, IconSvgElement> = {
  offline: Offline,
  'cpu.usage': Cpu,
  'memory.usage': Memory,
  'swap.usage': Memory,
  'disk.usage': HardDrive,
  'system.load': Activity,
  'probe.rtt': Speed,
  'probe.loss_rate': Activity,
  'probe.failure_rate': Activity,
};
export const metricIcon = (metric: string) =>
  metricIcons[metric] ?? (metric.includes('rate') || metric.includes('connections') ? Transfer : Activity);

/** 规则分组：按指标类别归类，组内保持排序。 */
export const ruleGroups: { id: string; label: string; match: (metric: string) => boolean }[] = [
  { id: 'availability', label: '可用性', match: (m) => m === 'offline' },
  { id: 'resource', label: '系统资源', match: (m) => m.endsWith('.usage') || m === 'system.load' },
  { id: 'network', label: '网络', match: (m) => m.startsWith('network.') },
  { id: 'probe', label: '三网质量', match: (m) => m.startsWith('probe.') },
  { id: 'xray', label: 'Xray', match: (m) => m.startsWith('xray.') },
];
export const groupOf = (metric: string) => ruleGroups.find((g) => g.match(metric))?.id ?? 'other';

export const durationShort = (seconds: number) => (seconds ? `${seconds / 60} 分钟` : '立即');
export const clock = (value: string) =>
  new Date(value).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });

export function ValueText({ value, unit, className }: { value: string; unit: string; className?: string }) {
  return (
    <span className={cn('tnum', className)}>
      {value}
      {unit && <span className="ml-0.5 text-[0.85em] font-normal opacity-70">{unit}</span>}
    </span>
  );
}
