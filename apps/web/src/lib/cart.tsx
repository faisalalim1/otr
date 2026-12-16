import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useAuth } from './auth.js';

/** The cart: product id → quantity. Kept per customer for the browser session. */
type Lines = Record<string, number>;
interface CartValue {
  lines: Lines;
  count: number;
  set: (productId: string, quantity: number) => void;
  clear: () => void;
}

const CartContext = createContext<CartValue | null>(null);
const keyFor = (userId: string | undefined) => (userId ? `otr.cart.${userId}` : null);

function read(key: string | null): Lines {
  if (!key) return {};
  try {
    const parsed: unknown = JSON.parse(sessionStorage.getItem(key) ?? '{}');
    if (!parsed || typeof parsed !== 'object') return {};
    // Stored data is not trusted: keep only whole, positive quantities.
    return Object.fromEntries(Object.entries(parsed as Record<string, unknown>).filter(([, q]) => Number.isInteger(q) && (q as number) > 0)) as Lines;
  } catch {
    return {};
  }
}

export function CartProvider({ children }: { children: ReactNode }) {
  const { session } = useAuth();
  const key = keyFor(session?.user.id);
  const [lines, setLines] = useState<Lines>(() => read(key));
  // A different customer signing in on the same tab gets their own cart.
  useEffect(() => setLines(read(key)), [key]);

  const persist = useCallback(
    (next: Lines) => {
      setLines(next);
      try {
        if (key) sessionStorage.setItem(key, JSON.stringify(next));
      } catch {
        /* storage unavailable: the cart lasts for this page only */
      }
    },
    [key],
  );
  const set = useCallback(
    (productId: string, quantity: number) => {
      const next = { ...lines };
      if (quantity > 0) next[productId] = Math.floor(quantity);
      else delete next[productId];
      persist(next);
    },
    [lines, persist],
  );
  const clear = useCallback(() => persist({}), [persist]);
  const value = useMemo(() => ({ lines, count: Object.values(lines).reduce((a, b) => a + b, 0), set, clear }), [lines, set, clear]);
  return <CartContext.Provider value={value}>{children}</CartContext.Provider>;
}

export function useCart() {
  const ctx = useContext(CartContext);
  if (!ctx) throw new Error('useCart outside CartProvider');
  return ctx;
}

/** Order totals, in paise so nothing is rounded twice. Mirrors the API's checkout rules. */
export function cartTotals(lines: Array<{ price: string; quantity: number }>, shipping: { fee: string; freeFrom: string }) {
  const paise = (v: string) => Math.round(Number(v) * 100);
  const subtotal = lines.reduce((a, l) => a + paise(l.price) * l.quantity, 0);
  const fee = subtotal === 0 || subtotal >= paise(shipping.freeFrom) ? 0 : paise(shipping.fee);
  const fmt = (p: number) => (p / 100).toFixed(2);
  return { subtotal: fmt(subtotal), shipping: fmt(fee), total: fmt(subtotal + fee), untilFreeShipping: fee === 0 ? null : fmt(paise(shipping.freeFrom) - subtotal) };
}
