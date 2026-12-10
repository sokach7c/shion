import { hashTints, type Tint } from '@/constants/tint';

/** Stable tint for a key (names, ids). */
export function tintOf(key: string): Tint {
  let hash = 0;
  for (const char of key) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return hashTints[hash % hashTints.length];
}
