export const AVATAR_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

/** 统一裁切为 256×256 正方形并输出 Base64 WebP，不产生文件 URL。 */
export async function toAvatarDataUrl(file: File): Promise<string> {
  if (!AVATAR_TYPES.includes(file.type)) throw new Error('请选择 PNG、JPEG、WebP 或 GIF 图片');
  if (file.size > 5 * 1024 * 1024) throw new Error('原始图片不能超过 5 MiB');
  const bitmap = await createImageBitmap(file);
  try {
    const side = Math.min(bitmap.width, bitmap.height);
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 256;
    const context = canvas.getContext('2d');
    if (!context || !side) throw new Error('无法读取图片');
    context.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, 256, 256);
    return canvas.toDataURL('image/webp', 0.9);
  } finally {
    bitmap.close();
  }
}

/** Stable hue (0–359) for a name, used for monogram tints. */
export function hueOf(name: string) {
  let hash = 0;
  for (const ch of name) hash = (hash * 31 + (ch.codePointAt(0) ?? 0)) >>> 0;
  return hash % 360;
}

/** Up to two initials: first letters of two words, or the first two characters. */
export function initialsOf(name: string) {
  const trimmed = name.trim();
  if (!trimmed) return '?';
  const words = trimmed.split(/[\s._-]+/).filter(Boolean);
  const letters = words.length > 1 ? `${words[0][0]}${words[1][0]}` : Array.from(trimmed).slice(0, 2).join('');
  return letters.toUpperCase();
}
