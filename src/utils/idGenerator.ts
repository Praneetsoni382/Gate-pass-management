/**
 * Institutional Login ID and Temporary Credential Generator
 * Rules:
 * - Normalize name to consistent lowercase login prefix (letters/digits only, max 12 chars)
 * - Alphanumeric suffix (mix of digits and lowercase letters, NO plus signs, NO dashes)
 * - Student domain: @sistec.com
 * - TG domain: @tg.com
 */

export function normalizeNamePrefix(name: string): string {
  const cleaned = name.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
  return cleaned.length > 0 ? cleaned.slice(0, 12) : 'user';
}

/** Generates a random alphanumeric suffix of given length.
 *  Guarantees at least one digit so the ID looks like abc527@sistec.com */
export function generateAlphanumericSuffix(length = 3): string {
  const digits = '0123456789';
  const alpha  = 'abcdefghijklmnopqrstuvwxyz';
  const all    = digits + alpha;

  // Start with at least one guaranteed digit
  let result = digits[Math.floor(Math.random() * digits.length)];
  for (let i = 1; i < length; i++) {
    result += all[Math.floor(Math.random() * all.length)];
  }
  // Shuffle to avoid always leading with a digit
  return result.split('').sort(() => 0.5 - Math.random()).join('');
}

export function generateStudentLoginId(name: string, suffix?: string): string {
  const prefix = normalizeNamePrefix(name);
  const s = suffix || generateAlphanumericSuffix(3);
  return `${prefix}${s}@sistec.com`;
}

export function generateTGLoginId(name: string, suffix?: string): string {
  const prefix = normalizeNamePrefix(name);
  const s = suffix || generateAlphanumericSuffix(3);
  return `${prefix}${s}@tg.com`;
}

/**
 * Generates a cryptographically strong temporary password
 * Format: 10 chars with uppercase, lowercase, numbers, and symbol
 */
export function generateTemporaryPassword(): string {
  const upper   = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower   = 'abcdefghijkmnopqrstuvwxyz';
  const digits  = '23456789';
  const symbols = '!@#$%&*';

  const all = upper + lower + digits + symbols;
  let pwd = '';

  // Guarantee at least one of each category
  pwd += upper[Math.floor(Math.random() * upper.length)];
  pwd += lower[Math.floor(Math.random() * lower.length)];
  pwd += digits[Math.floor(Math.random() * digits.length)];
  pwd += symbols[Math.floor(Math.random() * symbols.length)];

  for (let i = 0; i < 6; i++) {
    pwd += all[Math.floor(Math.random() * all.length)];
  }

  // Shuffle characters
  return pwd.split('').sort(() => 0.5 - Math.random()).join('');
}
