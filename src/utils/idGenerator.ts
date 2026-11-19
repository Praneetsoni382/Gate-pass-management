/**
 * Institutional Login ID and Cryptographically Strong Credential Generator
 * Uses Web Crypto API (crypto.getRandomValues) instead of Math.random.
 */

function randomInt(max: number): number {
  const array = new Uint32Array(1);
  crypto.getRandomValues(array);
  return array[0] % max;
}

function shuffleArray<T>(items: T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export function normalizeNamePrefix(name: string): string {
  const cleaned = name.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
  return cleaned.length > 0 ? cleaned.slice(0, 12) : 'user';
}

export function generateAlphanumericSuffix(length = 4): string {
  const digits = '0123456789';
  const alpha = 'abcdefghijklmnopqrstuvwxyz';
  const all = digits + alpha;

  const chars: string[] = [digits[randomInt(digits.length)]];
  for (let i = 1; i < length; i++) {
    chars.push(all[randomInt(all.length)]);
  }
  return shuffleArray(chars).join('');
}

export function generateStudentLoginId(name: string, suffix?: string): string {
  const prefix = normalizeNamePrefix(name);
  const s = suffix || generateAlphanumericSuffix(4);
  return `${prefix}${s}@sistec.com`;
}

export function generateTGLoginId(name: string, suffix?: string): string {
  const prefix = normalizeNamePrefix(name);
  const s = suffix || generateAlphanumericSuffix(4);
  return `${prefix}${s}@tg.com`;
}

export function generateTemporaryPassword(): string {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const digits = '23456789';
  const symbols = '!@#$%&*';

  const all = upper + lower + digits + symbols;
  const chars: string[] = [
    upper[randomInt(upper.length)],
    lower[randomInt(lower.length)],
    digits[randomInt(digits.length)],
    symbols[randomInt(symbols.length)],
  ];

  for (let i = 0; i < 8; i++) {
    chars.push(all[randomInt(all.length)]);
  }

  return shuffleArray(chars).join('');
}

export function makeSafeDocId(prefix: string, seed: string): string {
  const clean = seed.trim().toLowerCase().replace(/[^a-z0-9]/g, '_').replace(/_+/g, '_');
  return `${prefix}_${clean}`.slice(0, 120);
}
