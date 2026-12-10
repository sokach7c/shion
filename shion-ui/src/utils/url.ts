/** Only HTTP(S) and unambiguous origin-relative paths may open a browser window. */
export function safeExternalUrl(value: string): string | null {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: Reject browser URL normalization bypasses.
  if (!value || value !== value.trim() || /[\\\u0000-\u0020\u007f]/.test(value)) return null;
  if (value.startsWith('/')) return value.startsWith('//') ? null : value;
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

export function openExternalUrl(value: string) {
  const url = safeExternalUrl(value);
  if (url) window.open(url, '_blank', 'noopener,noreferrer');
}
