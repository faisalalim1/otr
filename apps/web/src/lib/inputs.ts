/**
 * Input filters: applied on every keystroke so a field can't hold characters that could
 * never be valid (letters in a phone number, symbols in a name). They don't replace
 * validation: a filtered value can still be incomplete, and the API checks everything again.
 */

/** Digits only, up to `max` characters: mobile numbers, PIN codes, whole-number counts. */
export const digits = (v: string, max: number) => v.replace(/\D/g, '').slice(0, max);

/**
 * An Indian mobile number as 10 digits. A pasted "+91 98765 43210" or "098765 43210" loses its
 * prefix instead of being cut off in the middle.
 */
export function mobile(v: string): string {
  let d = v.replace(/\D/g, '');
  if (d.length > 10 && d.startsWith('91')) d = d.slice(2);
  if (d.length > 10 && d.startsWith('0')) d = d.slice(1);
  return d.slice(0, 10);
}

/** A rupee amount: up to 7 digits, then optionally a point and 2 decimals. */
export function amount(v: string): string {
  const clean = v.replace(/[^\d.]/g, '');
  const [whole = '', ...rest] = clean.split('.');
  return rest.length ? `${whole.slice(0, 7)}.${rest.join('').slice(0, 2)}` : whole.slice(0, 7);
}

/** Names of people and places: letters (any language), spaces, dots, apostrophes and hyphens. */
export const lettersOnly = (v: string, max: number) => v.replace(/[^\p{L}\p{M} .'-]/gu, '').replace(/^\s+/, '').slice(0, max);
// \p{M} keeps combining marks, which Indian scripts use for vowels (मीरा, not मर).
export const PERSON_NAME = /^\p{L}[\p{L}\p{M} .'-]*$/u;

/** Codes such as order numbers, SKUs and tracking numbers: capitals, digits and dashes. */
export const code = (v: string, max: number) => v.toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, max);

/** Category codes: capitals and underscores. */
export const categoryCode = (v: string) => v.toUpperCase().replace(/[^A-Z_]/g, '').slice(0, 30);

/** Bank references: letters, digits, dashes and underscores. */
export const reference = (v: string, max: number) => v.replace(/[^\w-]/g, '').slice(0, max);
