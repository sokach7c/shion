/** 部署路径：控制台路由前缀、API 前缀与免密门户入口识别（生产由后端注入 `<meta name="shion-base">`）。 */
export const personalSubscriptionPath = '/my-subscription';
export const isPortalLinkEntry = /^\/portal\/?$/.test(window.location.pathname);

function normalizeBase(raw: string): string {
  const trimmed = raw.trim().replace(/^\/+|\/+$/g, '');
  return trimmed ? `/${trimmed}` : '';
}

function resolveConsoleBase(): string {
  if (typeof document !== 'undefined') {
    const meta = document.querySelector<HTMLMetaElement>('meta[name="shion-base"]');
    if (meta) return normalizeBase(meta.content);
  }
  return normalizeBase(import.meta.env.VITE_APP_BASE_URL || '/');
}

export const consoleBase = resolveConsoleBase();
export const apiBase = import.meta.env.DEV || isPortalLinkEntry ? '/api/v1' : `${consoleBase}/api/v1`;
