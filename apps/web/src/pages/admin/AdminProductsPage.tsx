import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../../lib/api.js';
import { useAuth } from '../../lib/auth.js';
import { amount, categoryCode, code, digits } from '../../lib/inputs.js';
import type { AdminProduct } from '../../lib/types.js';
import { Button, Code, Empty, ErrorNote, Field, Loading, Money, Status, usePageTitle, useToast } from '../../components/ui.js';

const BLANK = { sku: '', name: '', categoryCode: '', price: '', stock: '', description: '' };
type NewProduct = typeof BLANK;
/** What each field will accept as you type. */
const PRODUCT_FILTER: Record<keyof NewProduct, (v: string) => string> = {
  sku: (v) => code(v, 30),
  name: (v) => v.slice(0, 120),
  categoryCode,
  price: amount,
  stock: (v) => digits(v, 6),
  description: (v) => v.slice(0, 500),
};

/** Checks a new product before sending; the API applies the same rules again. */
export function productErrors(p: NewProduct): Partial<Record<keyof NewProduct, string>> {
  const e: Partial<Record<keyof NewProduct, string>> = {};
  if (!/^[A-Za-z0-9-]{3,30}$/.test(p.sku.trim())) e.sku = 'Use 3–30 letters, digits or dashes.';
  if (p.name.trim().length < 2) e.name = 'Enter the product name.';
  if (!/^[A-Za-z_]{2,30}$/.test(p.categoryCode.trim())) e.categoryCode = 'Use letters only, like APPAREL.';
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(p.price.trim()) || Number(p.price) <= 0) e.price = 'Enter a price above zero, like 499 or 499.00.';
  if (!/^\d{1,6}$/.test(p.stock.trim())) e.stock = 'Enter a whole number, 0 or more.';
  return e;
}

/** The catalogue customers buy from. Everyone on staff can see it; an admin can change it. */
export function AdminProductsPage() {
  usePageTitle('Products');
  const { can } = useAuth();
  const canEdit = can('catalog.manage');
  const q = useQuery({ queryKey: ['admin', 'products'], queryFn: () => api<AdminProduct[]>('/admin/products'), refetchInterval: 30_000 });
  return (
    <section>
      <div className="page-head"><h1>Products</h1></div>
      {!canEdit && <p className="small muted">Only an admin can add or change products.</p>}
      {canEdit && <AddProduct />}
      {q.isPending && <Loading />}
      <ErrorNote error={q.error} />
      {q.data && q.data.length === 0 && <Empty title="No products yet"><p>Add the first one above.</p></Empty>}
      {q.data && q.data.length > 0 && (
        <table className="table dense">
          <thead><tr><th>Product</th><th>Category</th><th className="num">Price</th><th className="num">In stock</th><th>On sale</th>{canEdit && <th />}</tr></thead>
          <tbody>{q.data.map((p) => <ProductRow key={p.id} product={p} canEdit={canEdit} />)}</tbody>
        </table>
      )}
    </section>
  );
}

function ProductRow({ product: p, canEdit }: { product: AdminProduct; canEdit: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [price, setPrice] = useState(p.price);
  const [stock, setStock] = useState(String(p.stock));
  const save = useMutation({
    mutationFn: (body: Record<string, unknown>) => api<AdminProduct>(`/admin/products/${p.id}`, { method: 'PUT', body }),
    onSuccess: async (saved) => {
      await qc.invalidateQueries({ queryKey: ['admin', 'products'] });
      setEditing(false);
      toast(`${saved.name} updated.`);
    },
  });
  const priceOk = /^\d{1,7}(\.\d{1,2})?$/.test(price.trim()) && Number(price) > 0;
  const stockOk = /^\d{1,6}$/.test(stock.trim());
  return (
    <tr>
      <td>{p.name}<br /><span className="small muted"><Code>{p.sku}</Code>{p.isReturnable ? '' : ' · final sale'}</span></td>
      <td className="small">{p.category}</td>
      <td className="num">
        {editing ? <input className="cell-input" aria-label={`Price of ${p.name}`} inputMode="decimal" value={price} onChange={(e) => setPrice(amount(e.target.value))} /> : <Money value={p.price} />}
      </td>
      <td className="num">
        {editing ? <input className="cell-input" aria-label={`Stock of ${p.name}`} inputMode="numeric" value={stock} onChange={(e) => setStock(digits(e.target.value, 6))} /> : p.stock === 0 ? <Status value="FAILED" label="Out of stock" /> : p.stock}
      </td>
      <td><Status value={p.isActive ? 'SENT' : 'CANCELLED'} label={p.isActive ? 'On sale' : 'Hidden'} /></td>
      {canEdit && (
        <td className="row-actions">
          {editing ? (
            <>
              <Button variant="secondary" className="btn-sm" busy={save.isPending} disabled={!priceOk || !stockOk} onClick={() => save.mutate({ price: price.trim(), stock: Number(stock) })}>Save</Button>
              <Button variant="quiet" className="btn-sm" onClick={() => { setEditing(false); setPrice(p.price); setStock(String(p.stock)); }}>Cancel</Button>
              {(!priceOk || !stockOk) && <p className="small field-error">{!priceOk ? 'Price must be above zero.' : 'Stock must be a whole number.'}</p>}
            </>
          ) : (
            <>
              <Button variant="quiet" className="btn-sm" aria-label={`Edit ${p.name}`} onClick={() => setEditing(true)}>Edit</Button>
              <Button variant="quiet" className="btn-sm" aria-label={`${p.isActive ? 'Hide' : 'Put on sale'} ${p.name}`} busy={save.isPending} onClick={() => save.mutate({ isActive: !p.isActive })}>{p.isActive ? 'Hide' : 'Put on sale'}</Button>
            </>
          )}
          <ErrorNote error={save.error} />
        </td>
      )}
    </tr>
  );
}

function AddProduct() {
  const qc = useQueryClient();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<NewProduct>(BLANK);
  const [tried, setTried] = useState(false);
  const [touched, setTouched] = useState<Partial<Record<keyof NewProduct, boolean>>>({});
  const add = useMutation({
    mutationFn: () => api<AdminProduct>('/admin/products', { method: 'POST', body: { sku: form.sku.trim(), name: form.name.trim(), categoryCode: form.categoryCode.trim(), price: form.price.trim(), stock: Number(form.stock), ...(form.description.trim() ? { description: form.description.trim() } : {}) } }),
    onSuccess: async (p) => {
      await qc.invalidateQueries({ queryKey: ['admin', 'products'] });
      setForm(BLANK);
      setTried(false);
      setTouched({});
      setOpen(false);
      toast(`${p.name} is now on sale.`);
    },
  });
  const local = productErrors(form);
  const server = add.error instanceof ApiError ? add.error.fields : {};
  const field = (f: keyof NewProduct, label: string, extra: Record<string, string> = {}) => (
    <Field label={label} htmlFor={`np-${f}`} error={(tried || touched[f] ? local[f] : undefined) ?? server[f]}>
      <input id={`np-${f}`} value={form[f]} onChange={(e) => setForm({ ...form, [f]: PRODUCT_FILTER[f](e.target.value) })} onBlur={() => setTouched((t) => ({ ...t, [f]: true }))} {...extra} />
    </Field>
  );
  if (!open) return <div className="actions"><Button variant="secondary" onClick={() => setOpen(true)}>Add a product</Button></div>;
  return (
    <form className="panel" noValidate onSubmit={(e) => { e.preventDefault(); setTried(true); if (Object.keys(local).length === 0) add.mutate(); }}>
      <h2>New product</h2>
      <div className="grid-3">
        {field('name', 'Name')}
        {field('sku', 'SKU', { placeholder: 'LAMP-DESK' })}
        {field('categoryCode', 'Category', { placeholder: 'HOME' })}
        {field('price', 'Price (₹)', { inputMode: 'decimal' })}
        {field('stock', 'Units in stock', { inputMode: 'numeric' })}
      </div>
      {field('description', 'Short description (optional)')}
      {add.error && Object.keys(server).length === 0 && <ErrorNote error={add.error} />}
      <div className="actions">
        <Button type="submit" busy={add.isPending}>Add product</Button>
        <Button type="button" variant="quiet" onClick={() => { setOpen(false); setTried(false); }}>Cancel</Button>
      </div>
    </form>
  );
}
