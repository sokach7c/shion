/** 密钥与凭据生成（移植自原项目 proxy-config/generators），全部使用 Web Crypto。 */
export type NodeShadowsocksMethod = '2022-blake3-aes-128-gcm' | '2022-blake3-aes-256-gcm' | (string & {});

export type GeneratedKeyPair = {
  privateKey: string;
  publicKey: string;
};

const DEFAULT_ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';

const UINT32_RANGE = 0x1_0000_0000;

function randomBytes(length: number): Uint8Array {
  if (!Number.isSafeInteger(length) || length < 0) throw new RangeError('length must be a non-negative integer');
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return bytes;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

export function randomInteger(min: number, max: number): number {
  if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max) || max < min) {
    throw new RangeError('min and max must be safe integers with max >= min');
  }
  const range = max - min + 1;
  if (range > UINT32_RANGE) throw new RangeError('random integer range must not exceed 2^32');

  const limit = UINT32_RANGE - (UINT32_RANGE % range);
  const value = new Uint32Array(1);
  do crypto.getRandomValues(value);
  while (value[0] >= limit);
  return min + (value[0] % range);
}

export function randomString(length: number, alphabet = DEFAULT_ALPHABET): string {
  if (!Number.isSafeInteger(length) || length < 0) throw new RangeError('length must be a non-negative integer');
  if (alphabet.length === 0 || alphabet.length > 256) {
    throw new RangeError('alphabet must contain between 1 and 256 characters');
  }

  const limit = 256 - (256 % alphabet.length);
  let result = '';
  while (result.length < length) {
    for (const value of randomBytes(Math.max(16, length - result.length))) {
      if (value < limit) result += alphabet[value % alphabet.length];
      if (result.length === length) break;
    }
  }
  return result;
}

export function randomHex(byteLength: number): string {
  return Array.from(randomBytes(byteLength), (value) => value.toString(16).padStart(2, '0')).join('');
}

export function randomBase64(byteLength = 16, urlSafe = false): string {
  const encoded = bytesToBase64(randomBytes(byteLength));
  return urlSafe ? encoded.replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '') : encoded;
}

export function generateUuid(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = randomBytes(16);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (value) => value.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function generateShadowsocks2022Password(method: NodeShadowsocksMethod = '2022-blake3-aes-256-gcm'): string {
  return randomBase64(method === '2022-blake3-aes-128-gcm' ? 16 : 32);
}

function field(init?: ArrayLike<number>): Float64Array {
  const result = new Float64Array(16);
  if (init) {
    for (let index = 0; index < init.length; index += 1) result[index] = init[index];
  }
  return result;
}

function carry(output: Float64Array): void {
  for (let index = 0; index < 16; index += 1) {
    output[(index + 1) % 16] += (index < 15 ? 1 : 38) * Math.floor(output[index] / 65536);
    output[index] &= 0xffff;
  }
}

function conditionalSwap(left: Float64Array, right: Float64Array, bit: number): void {
  const mask = ~(bit - 1);
  for (let index = 0; index < 16; index += 1) {
    const value = mask & (left[index] ^ right[index]);
    left[index] ^= value;
    right[index] ^= value;
  }
}

function add(output: Float64Array, left: Float64Array, right: Float64Array): void {
  for (let index = 0; index < 16; index += 1) output[index] = (left[index] + right[index]) | 0;
}

function subtract(output: Float64Array, left: Float64Array, right: Float64Array): void {
  for (let index = 0; index < 16; index += 1) output[index] = (left[index] - right[index]) | 0;
}

function multiplyMod(output: Float64Array, left: Float64Array, right: Float64Array): void {
  const product = new Float64Array(31);
  for (let leftIndex = 0; leftIndex < 16; leftIndex += 1) {
    for (let rightIndex = 0; rightIndex < 16; rightIndex += 1) {
      product[leftIndex + rightIndex] += left[leftIndex] * right[rightIndex];
    }
  }
  for (let index = 0; index < 15; index += 1) product[index] += 38 * product[index + 16];
  for (let index = 0; index < 16; index += 1) output[index] = product[index];
  carry(output);
  carry(output);
}

function invert(output: Float64Array, input: Float64Array): void {
  const value = field(input);
  for (let power = 253; power >= 0; power -= 1) {
    multiplyMod(value, value, value);
    if (power !== 2 && power !== 4) multiplyMod(value, value, input);
  }
  output.set(value);
}

function clamp(key: Uint8Array): void {
  key[31] = (key[31] & 127) | 64;
  key[0] &= 248;
}

function pack(output: Uint8Array, input: Float64Array): void {
  const candidate = field();
  const value = field(input);
  carry(value);
  carry(value);
  carry(value);
  for (let pass = 0; pass < 2; pass += 1) {
    candidate[0] = value[0] - 0xffed;
    for (let index = 1; index < 15; index += 1) {
      candidate[index] = value[index] - 0xffff - ((candidate[index - 1] >> 16) & 1);
      candidate[index - 1] &= 0xffff;
    }
    candidate[15] = value[15] - 0x7fff - ((candidate[14] >> 16) & 1);
    const bit = (candidate[15] >> 16) & 1;
    candidate[14] &= 0xffff;
    conditionalSwap(value, candidate, 1 - bit);
  }
  for (let index = 0; index < 16; index += 1) {
    output[index * 2] = value[index] & 0xff;
    output[index * 2 + 1] = value[index] >> 8;
  }
}

function deriveX25519PublicKey(privateKey: Uint8Array): Uint8Array {
  const scalar = new Uint8Array(privateKey);
  clamp(scalar);
  const left = field([1]);
  const right = field([9]);
  const leftNext = field();
  const rightNext = field([1]);
  const sum = field();
  const difference = field();
  const constant121665 = field([0xdb41, 1]);
  const nine = field([9]);

  for (let index = 254; index >= 0; index -= 1) {
    const bit = (scalar[index >>> 3] >>> (index & 7)) & 1;
    conditionalSwap(left, right, bit);
    conditionalSwap(leftNext, rightNext, bit);
    add(sum, left, leftNext);
    subtract(left, left, leftNext);
    add(leftNext, right, rightNext);
    subtract(right, right, rightNext);
    multiplyMod(rightNext, sum, sum);
    multiplyMod(difference, left, left);
    multiplyMod(left, leftNext, left);
    multiplyMod(leftNext, right, sum);
    add(sum, left, leftNext);
    subtract(left, left, leftNext);
    multiplyMod(right, left, left);
    subtract(leftNext, rightNext, difference);
    multiplyMod(left, leftNext, constant121665);
    add(left, left, rightNext);
    multiplyMod(leftNext, leftNext, left);
    multiplyMod(left, rightNext, difference);
    multiplyMod(rightNext, right, nine);
    multiplyMod(right, sum, sum);
    conditionalSwap(left, right, bit);
    conditionalSwap(leftNext, rightNext, bit);
  }

  invert(leftNext, leftNext);
  multiplyMod(left, left, leftNext);
  const publicKey = new Uint8Array(32);
  pack(publicKey, left);
  return publicKey;
}

function generatePrivateKey(): Uint8Array {
  const privateKey = randomBytes(32);
  clamp(privateKey);
  return privateKey;
}

export function generateX25519KeyPair(privateKey?: string): GeneratedKeyPair {
  const decodeUrlSafe = (value: string) => {
    const normalized = value.replaceAll('-', '+').replaceAll('_', '/');
    return base64ToBytes(normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '='));
  };
  const privateBytes = privateKey ? decodeUrlSafe(privateKey) : generatePrivateKey();
  if (privateBytes.length !== 32) throw new Error('X25519 private key must contain 32 bytes');
  const encode = (bytes: Uint8Array) =>
    bytesToBase64(bytes).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
  return {
    privateKey: privateKey || encode(privateBytes),
    publicKey: encode(deriveX25519PublicKey(privateBytes)),
  };
}

export function generateRealityShortIds(): string[] {
  const lengths = [1, 2, 3, 4, 5, 6, 7, 8];
  for (let index = lengths.length - 1; index > 0; index -= 1) {
    const swapIndex = randomInteger(0, index);
    [lengths[index], lengths[swapIndex]] = [lengths[swapIndex], lengths[index]];
  }
  return lengths.map((byteLength) => randomHex(byteLength));
}
