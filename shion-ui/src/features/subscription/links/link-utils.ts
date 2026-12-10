import type { SubscriptionFormat, SubscriptionTarget } from '@/services/subscription';
import { safeExternalUrl } from '@/utils/url';

/** 二维码可容纳的地址长度上限（字节），超出时仅提供复制。 */
export const QR_BYTE_LIMIT = 2000;

export function fitsQrCode(url: string): boolean {
  return Boolean(url && new TextEncoder().encode(url).length <= QR_BYTE_LIMIT);
}

export function withAttachmentParam(url: string): string {
  return `${url}${url.includes('?') ? '&' : '?'}attachment=true`;
}

export function supportsClashImport(target: SubscriptionTarget): boolean {
  return target === 'auto' || target === 'clash';
}

export function supportsSingboxImport(target: SubscriptionTarget): boolean {
  return target === 'singbox';
}

/** sing-box 官方客户端（SFA / SFI / SFM）的远程配置导入 scheme；配置名取订阅域名。 */
export function singboxImportUrl(url: string): string {
  let name = 'subscription';
  try {
    name = new URL(url).hostname || name;
  } catch {
    // 保留默认名称
  }
  return `sing-box://import-remote-profile?url=${encodeURIComponent(url)}#${encodeURIComponent(name)}`;
}

export function clashImportUrl(url: string): string {
  // 固定使用 Clash Verge 文档中的 scheme，不接受接口返回的 scheme。
  return `clash://install-config?url=${encodeURIComponent(url)}`;
}

export function downloadExternalLink(url: string): void {
  const safeUrl = safeExternalUrl(url);
  if (!safeUrl) return;
  const anchor = document.createElement('a');
  anchor.href = withAttachmentParam(safeUrl);
  anchor.referrerPolicy = 'no-referrer';
  anchor.rel = 'noopener noreferrer';
  anchor.download = '';
  anchor.click();
}

export function resolveLinkFormats(
  formats: SubscriptionFormat[] | undefined,
  fallbackUrl: string,
): SubscriptionFormat[] {
  if (formats && formats.length > 0) return formats;
  if (!fallbackUrl) return [];
  return [
    {
      target: 'auto',
      name: '订阅默认格式',
      description: '按订阅保存的默认格式输出配置。',
      url: fallbackUrl,
    },
  ];
}
