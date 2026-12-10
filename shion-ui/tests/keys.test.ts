import { describe, expect, it } from 'vitest';
import {
  generateRealityShortIds,
  generateShadowsocks2022Password,
  generateUuid,
  generateX25519KeyPair,
  randomInteger,
  randomString,
} from '@/services/xray/keys';

const base64 = (hex: string) =>
  btoa(String.fromCharCode(...(hex.match(/../g) ?? []).map((byte) => Number.parseInt(byte, 16))))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
describe('X25519 RFC 7748 section 6.1', () => {
  it.each([
    [
      '77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a',
      '8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a',
    ],
    [
      '5dab087e624a8a4b79e17f8b83800ee66f3bb1292618b6fd1c2f8b27ff88e0eb',
      'de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f',
    ],
  ])('derives the official public key', (privateKey, publicKey) => {
    expect(generateX25519KeyPair(base64(privateKey)).publicKey).toBe(base64(publicKey));
  });
  it('rejects invalid private key lengths', () => expect(() => generateX25519KeyPair('AA')).toThrow('32 bytes'));
});
it('generates credentials with valid sizes and syntax', () => {
  expect(generateUuid()).toMatch(/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/);
  expect(atob(generateShadowsocks2022Password('2022-blake3-aes-128-gcm'))).toHaveLength(16);
  expect(atob(generateShadowsocks2022Password())).toHaveLength(32);
  expect(
    generateRealityShortIds()
      .map((id) => id.length)
      .sort((a, b) => a - b),
  ).toEqual([2, 4, 6, 8, 10, 12, 14, 16]);
  expect(randomString(20, 'ab')).toMatch(/^[ab]{20}$/);
  expect(randomInteger(7, 7)).toBe(7);
  expect(() => randomInteger(2, 1)).toThrow(RangeError);
  expect(() => randomString(-1)).toThrow(RangeError);
});
