import type { Dto } from '@/apis/dto';

export type CdnPreset = Dto<'CdnPreset'>;

export const DEFAULT_CDN_PREFIX = 'https://gh-proxy.org/';

export function normalizeCdnPrefix(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  return `${trimmed.replace(/\/+$/, '')}/`;
}

export function validateCdnPrefix(raw: string, required = true): string {
  const trimmed = raw.trim();
  if (!trimmed) return required ? '开启 CDN 加速时必须填写加速地址前缀。' : '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return 'CDN 加速地址必须使用 HTTPS 协议。';
    if (parsed.username || parsed.password) return 'CDN 加速地址不能包含账号或密码。';
    if (parsed.search || parsed.hash) return 'CDN 加速地址不能包含查询参数或锚点。';
    return '';
  } catch {
    return '请输入有效的 HTTPS 加速地址前缀（如 https://gh-proxy.org/）。';
  }
}

export function cdnDisplayLabel(baseUrl: string, presets?: readonly CdnPreset[]): string {
  const normalized = normalizeCdnPrefix(baseUrl);
  const preset = presets?.find((item) => item.prefix.toLowerCase() === normalized.toLowerCase());
  if (preset) return preset.label;
  try {
    return new URL(normalized || baseUrl).host;
  } catch {
    return baseUrl;
  }
}
