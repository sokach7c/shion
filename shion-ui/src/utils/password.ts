/**
 * 前端随机密码生成：使用 Web Crypto 的安全随机数，按拒绝采样避免取模偏差。
 * 字符集去掉易混淆的 0/O、1/l/I 等，保证大写、小写、数字和符号各至少一个。
 */

const UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const LOWER = 'abcdefghijkmnopqrstuvwxyz';
const DIGITS = '23456789';
const SYMBOLS = '!@#$%^&*-_=+?';
const ALL = UPPER + LOWER + DIGITS + SYMBOLS;

/** Uniform random integer in [0, max). */
function randomIndex(max: number) {
  const limit = Math.floor(0x1_0000_0000 / max) * max;
  const buffer = new Uint32Array(1);
  let value: number;
  do {
    crypto.getRandomValues(buffer);
    value = buffer[0];
  } while (value >= limit);
  return value % max;
}

function pick(chars: string) {
  return chars[randomIndex(chars.length)];
}

export const GENERATED_PASSWORD_LENGTH = 20;

/** Random password with at least one upper, lower, digit and symbol character. */
export function generatePassword(length = GENERATED_PASSWORD_LENGTH) {
  const size = Math.max(length, 8);
  const chars = [pick(UPPER), pick(LOWER), pick(DIGITS), pick(SYMBOLS)];
  while (chars.length < size) chars.push(pick(ALL));
  // Fisher–Yates so the guaranteed characters don't sit at the start.
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomIndex(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

/** 校验 .shionbak 备份口令强度：12–256 个字符，至少含 6 种不同字符。 */
export function validBackupPassphrase(value: string): boolean {
  const length = Array.from(value).length;
  return length >= 12 && length <= 256 && new Set(value.trim()).size >= 6;
}

/** 生成符合 .shionbak 校验规则（12–256 位、至少含 6 种不同字符）的随机强口令。 */
export function generateBackupPassphrase(length = GENERATED_PASSWORD_LENGTH): string {
  const targetLength = Math.min(Math.max(length, 12), 256);
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const candidate = generatePassword(targetLength);
    if (validBackupPassphrase(candidate)) return candidate;
  }
  return generatePassword(targetLength);
}
