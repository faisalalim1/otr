/**
 * Money helpers. All arithmetic happens in integer paise (BigInt), never floats.
 * Amounts travel as decimal strings with 2 places ("1499.00").
 */
export type Paise = bigint;

export function toPaise(amount: string | number): Paise {
  const s = typeof amount === 'number' ? amount.toFixed(2) : amount.trim();
  const m = /^(-)?(\d+)(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) throw new Error(`Invalid money amount: ${amount}`);
  const [, neg, whole, frac = ''] = m;
  const v = BigInt(whole!) * 100n + BigInt(frac.padEnd(2, '0'));
  return neg ? -v : v;
}

export function fromPaise(p: Paise): string {
  const neg = p < 0n;
  const abs = neg ? -p : p;
  const whole = abs / 100n;
  const frac = (abs % 100n).toString().padStart(2, '0');
  return `${neg ? '-' : ''}${whole}.${frac}`;
}

export function sumMoney(values: Array<string | number>): string {
  return fromPaise(values.reduce<Paise>((acc, v) => acc + toPaise(v), 0n));
}

export function cmpMoney(a: string, b: string): number {
  const d = toPaise(a) - toPaise(b);
  return d === 0n ? 0 : d > 0n ? 1 : -1;
}

export function minMoney(a: string, b: string): string {
  return cmpMoney(a, b) <= 0 ? a : b;
}
