import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { api, ApiError, newKey } from '../../lib/api.js';
import { cartTotals, useCart } from '../../lib/cart.js';
import { formatMoney, plural } from '../../lib/format.js';
import { digits, lettersOnly, mobile, PERSON_NAME } from '../../lib/inputs.js';
import { payWithRazorpay } from '../../lib/razorpay.js';
import type { Address, Catalogue, OrderDetail } from '../../lib/types.js';
import { Button, Empty, ErrorNote, Field, ItemTile, Loading, Money, Note, usePageTitle, useToast } from '../../components/ui.js';

const useCatalogue = () => useQuery({ queryKey: ['me', 'products'], queryFn: () => api<Catalogue>('/me/products'), staleTime: 30_000 });

/** Quantity control: − n +, never below zero or above what can be bought. */
function Stepper({ name, value, max, onChange }: { name: string; value: number; max: number; onChange: (n: number) => void }) {
  return (
    <div className="stepper" role="group" aria-label={`Quantity of ${name}`}>
      <button type="button" aria-label={`Remove one ${name}`} onClick={() => onChange(value - 1)}>−</button>
      <span aria-live="polite">{value}</span>
      <button type="button" aria-label={`Add one more ${name}`} disabled={value >= max} onClick={() => onChange(value + 1)}>+</button>
    </div>
  );
}

export function ShopPage() {
  usePageTitle('Shop');
  const q = useCatalogue();
  const cart = useCart();
  if (q.isPending) return <Loading />;
  if (q.isError) return <ErrorNote error={q.error} />;
  const { items, shipping } = q.data;
  return (
    <section>
      <div className="page-head">
        <h1>Shop</h1>
        {cart.count > 0 && <Link to="/checkout" className="btn btn-primary">Checkout ({plural(cart.count, 'item')})</Link>}
      </div>
      <p className="muted">Free delivery on orders of {formatMoney(shipping.freeFrom)} or more. Most items can be returned within 7 days.</p>
      {items.length === 0 && <Empty title="Nothing on sale right now"><p>Please check back soon.</p></Empty>}
      <ul className="products">
        {items.map((p) => {
          const inCart = cart.lines[p.id] ?? 0;
          return (
            <li key={p.id} className="product">
              <ItemTile name={p.name} />
              <div className="product-main">
                <h2>{p.name}</h2>
                {p.description && <p className="small muted">{p.description}</p>}
                {!p.isReturnable && <p className="small muted">Final sale: can't be returned.</p>}
              </div>
              <div className="product-buy">
                <Money value={p.price} strong />
                {!p.inStock ? (
                  <span className="status tone-neutral">Out of stock</span>
                ) : inCart === 0 ? (
                  <Button variant="secondary" onClick={() => cart.set(p.id, 1)} aria-label={`Add ${p.name} to cart`}>Add to cart</Button>
                ) : (
                  <Stepper name={p.name} value={inCart} max={p.maxQuantity} onChange={(n) => cart.set(p.id, n)} />
                )}
                {p.inStock && inCart >= p.maxQuantity && <span className="small muted">That's the most you can order.</span>}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

const EMPTY_ADDRESS = { name: '', line1: '', line2: '', city: '', state: '', pincode: '', phone: '' };
type AddressForm = typeof EMPTY_ADDRESS;
/** What each address field will accept as you type. */
const ADDRESS_FILTER: Record<keyof AddressForm, (v: string) => string> = {
  name: (v) => lettersOnly(v, 80),
  line1: (v) => v.slice(0, 120),
  line2: (v) => v.slice(0, 120),
  city: (v) => lettersOnly(v, 60),
  state: (v) => lettersOnly(v, 60),
  pincode: (v) => digits(v, 6),
  phone: mobile,
};

/** Checks the address before sending; the API applies the same rules again. */
export function addressErrors(a: AddressForm): Partial<Record<keyof AddressForm, string>> {
  const e: Partial<Record<keyof AddressForm, string>> = {};
  if (a.name.trim().length < 2) e.name = 'Enter the name of the person receiving the order.';
  else if (!PERSON_NAME.test(a.name.trim())) e.name = 'Use letters only in the name.';
  if (a.line1.trim().length < 3) e.line1 = 'Enter the house number and street.';
  if (a.city.trim().length < 2) e.city = 'Enter the city.';
  else if (!PERSON_NAME.test(a.city.trim())) e.city = 'Use letters only in the city.';
  if (a.state.trim().length < 2) e.state = 'Enter the state.';
  else if (!PERSON_NAME.test(a.state.trim())) e.state = 'Use letters only in the state.';
  if (!/^[1-9]\d{5}$/.test(a.pincode.trim())) e.pincode = 'Enter a 6-digit PIN code.';
  if (!/^[6-9]\d{9}$/.test(a.phone.trim())) e.phone = 'Enter a 10-digit mobile number starting with 6, 7, 8 or 9.';
  return e;
}

function NewAddress({ onSaved, onCancel }: { onSaved: (list: Address[]) => void; onCancel?: () => void }) {
  const [form, setForm] = useState<AddressForm>(EMPTY_ADDRESS);
  const [tried, setTried] = useState(false);
  // A field's error shows once you leave it (or after you press Save), not while you are still typing the first time.
  const [touched, setTouched] = useState<Partial<Record<keyof AddressForm, boolean>>>({});
  const key = useMemo(() => newKey(), []);
  const save = useMutation({
    mutationFn: () => api<Address[]>('/me/addresses', { method: 'POST', idempotencyKey: key, body: { ...form, line2: form.line2.trim() || undefined } }),
    onSuccess: onSaved,
  });
  const local = addressErrors(form);
  const server = save.error instanceof ApiError ? save.error.fields : {};
  const err = (f: keyof AddressForm) => (tried || touched[f] ? local[f] : undefined) ?? server[f];
  const input = (f: keyof AddressForm, label: string, extra: Record<string, string> = {}) => (
    <Field label={label} htmlFor={`ad-${f}`} error={err(f)}>
      <input id={`ad-${f}`} value={form[f]} onChange={(e) => setForm({ ...form, [f]: ADDRESS_FILTER[f](e.target.value) })} onBlur={() => setTouched((t) => ({ ...t, [f]: true }))} {...extra} />
    </Field>
  );
  return (
    <div className="panel">
      <h3>New delivery address</h3>
      {input('name', 'Full name', { autoComplete: 'name' })}
      {input('line1', 'House number and street', { autoComplete: 'address-line1' })}
      {input('line2', 'Area or landmark (optional)', { autoComplete: 'address-line2' })}
      <div className="grid-2">
        {input('city', 'City', { autoComplete: 'address-level2' })}
        {input('state', 'State', { autoComplete: 'address-level1' })}
        {input('pincode', 'PIN code', { inputMode: 'numeric', autoComplete: 'postal-code' })}
        {input('phone', 'Mobile number', { type: 'tel', inputMode: 'numeric', autoComplete: 'tel-national' })}
      </div>
      {save.error && Object.keys(server).length === 0 && <ErrorNote error={save.error} />}
      <div className="actions">
        <Button type="button" busy={save.isPending} onClick={() => { setTried(true); if (Object.keys(local).length === 0) save.mutate(); }}>Save address</Button>
        {onCancel && <Button type="button" variant="quiet" onClick={onCancel}>Cancel</Button>}
      </div>
    </div>
  );
}

export function CheckoutPage() {
  usePageTitle('Checkout');
  const cart = useCart();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const catalogue = useCatalogue();
  const addresses = useQuery({ queryKey: ['me', 'addresses'], queryFn: () => api<Address[]>('/me/addresses') });
  const [addressId, setAddressId] = useState('');
  const [adding, setAdding] = useState(false);
  const [method, setMethod] = useState<'ONLINE' | 'COD'>('ONLINE');
  // One key per cart: pressing Place order twice, or retrying after a network error, places one order.
  const cartSignature = JSON.stringify(cart.lines);
  const idempotencyKey = useMemo(() => newKey(), [cartSignature, addressId, method]);

  const place = useMutation({
    mutationFn: async () => {
      const order = await api<OrderDetail>('/me/orders', { method: 'POST', idempotencyKey, body: { items: Object.entries(cart.lines).map(([productId, quantity]) => ({ productId, quantity })), addressId: chosen!.id, paymentMethod: method } });
      // The order now exists. Payment is a second step: if it fails, the order waits as "Payment pending".
      let paid = method === 'COD';
      let payError: string | null = null;
      if (method === 'ONLINE') {
        try {
          const start = await api<{ provider: string; paid: boolean; keyId?: string; razorpayOrderId?: string; amountPaise?: number; prefill?: { name: string; email: string } }>(`/me/orders/${order.orderNo}/pay`, { method: 'POST' });
          if (start.provider === 'RAZORPAY' && !start.paid) {
            const result = await payWithRazorpay({ keyId: start.keyId!, orderId: start.razorpayOrderId!, amountPaise: start.amountPaise!, orderNo: order.orderNo, prefill: start.prefill! });
            await api(`/me/orders/${order.orderNo}/pay/verify`, { method: 'POST', body: result });
          }
          paid = true;
        } catch (e) {
          payError = e instanceof Error ? e.message : 'Payment was not completed.';
        }
      }
      return { orderNo: order.orderNo, paid, payError };
    },
    onSuccess: async (r) => {
      cart.clear();
      await qc.invalidateQueries({ queryKey: ['me'] });
      toast(r.paid ? `Order ${r.orderNo} placed. Thank you!` : `Order ${r.orderNo} is saved, but the payment didn't go through. You can pay from the order page.`, r.paid ? 'good' : 'bad');
      await navigate({ to: '/orders/$orderNo', params: { orderNo: r.orderNo } });
    },
    onError: (e) => {
      // Stock or prices changed under us: refresh what's on sale so the cart shows the truth.
      if (e instanceof ApiError && e.code === 'OUT_OF_STOCK') void qc.invalidateQueries({ queryKey: ['me', 'products'] });
    },
  });

  if (catalogue.isPending || addresses.isPending) return <Loading />;
  if (catalogue.isError) return <ErrorNote error={catalogue.error} />;
  if (addresses.isError) return <ErrorNote error={addresses.error} />;

  const { items, shipping } = catalogue.data;
  const lines = Object.entries(cart.lines).map(([id, quantity]) => ({ product: items.find((p) => p.id === id), id, quantity }));
  const gone = lines.filter((l) => !l.product || !l.product.inStock || l.quantity > l.product.maxQuantity);
  const priced = lines.filter((l) => l.product).map((l) => ({ price: l.product!.price, quantity: l.quantity }));
  const totals = cartTotals(priced, shipping);
  const list = addresses.data;
  const chosen = list.find((a) => a.id === addressId) ?? list.find((a) => a.isDefault) ?? list[0];
  const codAllowed = Number(totals.total) <= Number(shipping.codLimit);
  const fieldErrors = place.error instanceof ApiError ? place.error.fields : {};

  if (lines.length === 0) {
    return (
      <section>
        <h1>Checkout</h1>
        <Empty title="Your cart is empty"><p><Link to="/shop">Browse the shop</Link></p></Empty>
      </section>
    );
  }

  return (
    <section className="checkout">
      <p className="crumb"><Link to="/shop">Shop</Link></p>
      <h1>Checkout</h1>

      <h2>Your items</h2>
      <ul className="rows">
        {lines.map((l) => (
          <li key={l.id} className="row-static cart-row">
            <ItemTile name={l.product?.name} />
            <span className="row-main">
              <span className="row-title">{l.product?.name ?? 'This item is no longer available'}</span>
              {l.product && !l.product.inStock && <span className="small field-error">Out of stock</span>}
              {l.product && l.product.inStock && l.quantity > l.product.maxQuantity && <span className="small field-error">Only {l.product.maxQuantity} available</span>}
              {l.product && <span className="small muted">{formatMoney(l.product.price)} each</span>}
            </span>
            {l.product && l.product.inStock ? (
              <div className="stepper" role="group" aria-label={`Quantity of ${l.product.name}`}>
                <button type="button" aria-label={`Remove one ${l.product.name}`} onClick={() => cart.set(l.id, l.quantity - 1)}>−</button>
                <span>{l.quantity}</span>
                <button type="button" aria-label={`Add one more ${l.product.name}`} disabled={l.quantity >= l.product.maxQuantity} onClick={() => cart.set(l.id, l.quantity + 1)}>+</button>
              </div>
            ) : (
              <Button variant="quiet" onClick={() => cart.set(l.id, 0)}>Remove</Button>
            )}
            <Money value={l.product ? cartTotals([{ price: l.product.price, quantity: l.quantity }], { fee: '0', freeFrom: '0' }).subtotal : '0.00'} />
          </li>
        ))}
      </ul>
      {gone.length > 0 && <Note tone="warn"><p>Some items can't be bought as they are. Change the quantity or remove them to continue.</p></Note>}

      <h2>Deliver to</h2>
      {list.length === 0 || adding ? (
        <NewAddress
          onCancel={list.length ? () => setAdding(false) : undefined}
          onSaved={(saved) => {
            qc.setQueryData(['me', 'addresses'], saved);
            const added = saved.find((a) => !list.some((x) => x.id === a.id));
            if (added) setAddressId(added.id);
            setAdding(false);
          }}
        />
      ) : (
        <>
          <div role="radiogroup" aria-label="Delivery address">
            {list.map((a) => (
              <label key={a.id} className="radio">
                <input type="radio" name="address" checked={chosen?.id === a.id} onChange={() => setAddressId(a.id)} />
                <span><strong>{a.name}</strong><span className="small muted">{a.line1}{a.line2 ? `, ${a.line2}` : ''}, {a.city}, {a.state} {a.pincode} · {a.phone}</span></span>
              </label>
            ))}
          </div>
          <Button variant="quiet" onClick={() => setAdding(true)}>Add another address</Button>
          {fieldErrors.addressId && <p className="small field-error">{fieldErrors.addressId}</p>}
        </>
      )}

      <h2>Payment</h2>
      <div role="radiogroup" aria-label="Payment method">
        <label className="radio">
          <input type="radio" name="pay" checked={method === 'ONLINE'} onChange={() => setMethod('ONLINE')} />
          <span><strong>Pay online</strong><span className="small muted">UPI, card, net banking or wallet.</span></span>
        </label>
        <label className="radio">
          <input type="radio" name="pay" checked={method === 'COD'} disabled={!codAllowed} onChange={() => setMethod('COD')} />
          <span><strong>Cash on delivery</strong><span className="small muted">{codAllowed ? 'Pay in cash when your order arrives.' : `Available for orders up to ${formatMoney(shipping.codLimit)}.`}</span></span>
        </label>
      </div>
      {fieldErrors.paymentMethod && <p className="small field-error">{fieldErrors.paymentMethod}</p>}

      <div className="summary">
        <dl className="totals">
          <div><dt>Items</dt><dd><Money value={totals.subtotal} /></dd></div>
          <div><dt>Delivery</dt><dd>{totals.shipping === '0.00' ? 'Free' : <Money value={totals.shipping} />}</dd></div>
          <div className="total"><dt>Total</dt><dd><Money value={totals.total} strong /></dd></div>
        </dl>
        {totals.untilFreeShipping && <p className="small muted">Add {formatMoney(totals.untilFreeShipping)} more for free delivery.</p>}
      </div>

      {place.error && Object.keys(fieldErrors).length === 0 && <ErrorNote error={place.error} />}
      <div className="actions">
        <Button onClick={() => place.mutate()} busy={place.isPending} disabled={!chosen || adding || gone.length > 0 || (method === 'COD' && !codAllowed)}>
          {method === 'COD' ? 'Place order' : `Pay ${formatMoney(totals.total)}`}
        </Button>
        <Link to="/shop" className="btn btn-quiet">Keep shopping</Link>
      </div>
    </section>
  );
}
