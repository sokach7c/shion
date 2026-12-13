import { describe, expect, it } from 'vitest';
import { GENERATED_PASSWORD_LENGTH, generateBackupPassphrase, validBackupPassphrase } from '@/utils/password';

describe('backup passphrase validation', () => {
  it('requires 12-256 characters with at least 6 distinct characters', () => {
    expect(validBackupPassphrase('short')).toBe(false);
    expect(validBackupPassphrase('x'.repeat(16))).toBe(false);
    expect(validBackupPassphrase('a'.repeat(257))).toBe(false);
    expect(validBackupPassphrase('Backup-Long-Secret-123')).toBe(true);
  });

  it('generates strong backup passphrases satisfying validation rules', () => {
    const generated = generateBackupPassphrase();
    expect(generated.length).toBe(GENERATED_PASSWORD_LENGTH);
    expect(validBackupPassphrase(generated)).toBe(true);

    const clamped = generateBackupPassphrase(4);
    expect(clamped.length).toBe(12);
    expect(validBackupPassphrase(clamped)).toBe(true);
  });
});
