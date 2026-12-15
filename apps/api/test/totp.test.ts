import { describe, expect, it } from 'vitest';
import { base32Decode, base32Encode, hotp, otpauthUrl, verifyTotp } from '../src/modules/auth/totp';

const RFC_SECRET = Buffer.from('12345678901234567890');

describe('TOTP (RFC 6238)', () => {
  it('reproduit les vecteurs de test de la RFC (6 derniers chiffres)', () => {
    // T = 59 s → pas 1 : 94287082 ; T = 1111111109 → 07081804.
    expect(hotp(RFC_SECRET, 1)).toBe('287082');
    expect(hotp(RFC_SECRET, Math.floor(1111111109 / 30))).toBe('081804');
  });

  it('encode et décode la base 32 sans perte', () => {
    const b32 = base32Encode(RFC_SECRET);
    expect(b32).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(base32Decode(b32.toLowerCase())).toEqual(RFC_SECRET);
  });

  it("tolère un pas de décalage d'horloge, pas deux", () => {
    const secret = base32Encode(RFC_SECRET);
    const now = 1_700_000_000_000;
    const step = Math.floor(now / 30_000);
    expect(verifyTotp(secret, hotp(RFC_SECRET, step), now)).toBe(step);
    expect(verifyTotp(secret, hotp(RFC_SECRET, step - 1), now)).toBe(step - 1);
    expect(verifyTotp(secret, hotp(RFC_SECRET, step + 2), now)).toBeNull();
    expect(verifyTotp(secret, '12345', now)).toBeNull();
  });

  it('construit une URI otpauth lisible par Google Authenticator', () => {
    const url = otpauthUrl('Bureau à Distance', 'alice@example.com', 'ABC');
    expect(url).toMatch(/^otpauth:\/\/totp\/Bureau%20%C3%A0%20Distance%3Aalice%40example\.com\?/);
    expect(url).toContain('secret=ABC');
    expect(url).toContain('digits=6');
  });
});
