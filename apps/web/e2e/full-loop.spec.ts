import { expect, test, type Page } from '@playwright/test';

const PASSWORD = 'Password@123';
const shots = process.env.E2E_SCREENSHOTS;

async function signIn(page: Page, email: string) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).not.toHaveURL(/\/login$/); // signed in and redirected
}

async function signOut(page: Page) {
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login$/);
}

async function snap(page: Page, name: string) {
  if (shots) await page.screenshot({ path: `${shots}/${name}.png`, fullPage: true });
}

test('customer returns an item; staff take it through pickup, warehouse and refund', async ({ page }) => {
  // ── Customer: find the order and request a return ──
  await signIn(page, 'asha@example.com');
  await expect(page.getByRole('heading', { name: 'My orders' })).toBeVisible();
  await snap(page, '01-my-orders');
  await page.getByRole('link', { name: /ORD-10001/ }).click();
  await expect(page.getByRole('heading', { name: /Order ORD-10001/ })).toBeVisible();
  await expect(page.getByRole('img', { name: 'Complete: Delivered' })).toBeVisible();
  await snap(page, '02-order-detail');

  await page.getByRole('link', { name: 'Return items' }).click();
  await expect(page.getByRole('heading', { name: 'Return items' })).toBeVisible();
  await page.getByLabel(/Slim Denim Jeans/).check();
  await page.getByLabel('Reason').selectOption('SIZE_ISSUE');
  await expect(page.getByText('Estimated refund')).toBeVisible();
  await snap(page, '03-create-return');
  await page.getByRole('button', { name: 'Request return' }).click();

  // Auto-approved (₹1,999 ≤ ₹2,000) and a pickup is booked by the worker.
  await expect(page.getByRole('heading', { name: /Return RMA-/ })).toBeVisible();
  const returnNo = (await page.getByRole('heading', { name: /Return RMA-/ }).textContent())!.match(/RMA-\d+/)![0];
  await expect(page.getByText('Keep the item packed and ready for the courier.')).toBeVisible({ timeout: 30_000 });
  await snap(page, '04-return-pickup-booked');
  await signOut(page);

  // ── Logistics: courier collects it (simulator) ──
  await signIn(page, 'logistics@otr.local');
  await page.goto(`/admin/returns/${returnNo}`);
  await expect(page.getByText('Courier simulator for')).toBeVisible();
  await page.getByRole('button', { name: 'Picked up' }).click();
  await expect(page.getByRole('heading', { name: new RegExp(`Return ${returnNo}`) }).getByText('Picked up')).toBeVisible({ timeout: 30_000 });
  await signOut(page);

  // ── Warehouse: receipt and inspection ──
  await signIn(page, 'warehouse@otr.local');
  await page.goto(`/admin/returns/${returnNo}`);
  await page.getByRole('button', { name: 'Record receipt' }).click();
  await expect(page.getByRole('heading', { name: 'Inspect items' })).toBeVisible();
  await snap(page, '05-inspection');
  await page.getByRole('button', { name: 'Save inspection' }).click();
  await expect(page.getByRole('heading', { name: new RegExp(`Return ${returnNo}`) }).getByText(/Refund pending|Completed/)).toBeVisible({ timeout: 30_000 });
  await signOut(page);

  // ── Finance: refund confirmed by the provider ──
  await signIn(page, 'finance@otr.local');
  await page.goto('/admin/refunds');
  await page.getByRole('link', { name: /REF-/ }).first().click();
  await expect(page.getByRole('heading', { name: /Refund REF-/ }).getByText('Refunded')).toBeVisible({ timeout: 30_000 });
  await snap(page, '06-refund');
  await signOut(page);

  // ── Customer: sees the finished return ──
  await signIn(page, 'asha@example.com');
  await page.goto(`/returns/${returnNo}`);
  await expect(page.getByRole('img', { name: 'Complete: Refund issued' })).toBeVisible();
  await expect(page.locator('.timeline').getByText('Being checked')).toHaveCount(1); // internal warehouse steps collapse to one
  await expect(page.getByText('Your refund is complete.')).toBeVisible();
  await snap(page, '07-return-complete');
});

test('support reviews a high-value return and rejects it with a reason', async ({ page }) => {
  await signIn(page, 'asha@example.com');
  await page.goto('/orders/ORD-10001/return');
  await page.getByLabel(/Cotton T-shirt/).check();
  await page.getByLabel('Quantity').selectOption('2');
  await page.getByLabel('Reason').selectOption('QUALITY_ISSUE');
  // Order still has the jeans in a return from the first test, so only T-shirts here: ₹1,598 → auto.
  await page.getByRole('button', { name: 'Request return' }).click();
  await expect(page.getByRole('heading', { name: /Return RMA-/ })).toBeVisible();
  await signOut(page);

  await signIn(page, 'asha@example.com');
  await page.goto('/orders/ORD-10010/return');
  await page.getByLabel(/Leather Laptop Bag/).check();
  await page.getByLabel('Reason').selectOption('CHANGED_MIND');
  await page.getByRole('button', { name: 'Request return' }).click();
  await expect(page.getByText(/reviewing your request/)).toBeVisible();
  const returnNo = (await page.getByRole('heading', { name: /Return RMA-/ }).textContent())!.match(/RMA-\d+/)![0];
  await signOut(page);

  await signIn(page, 'support@otr.local');
  // Staff land on the overview; the review card shows the waiting return and opens that queue.
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
  await page.getByRole('link', { name: /Needs review/ }).click();
  await expect(page.getByRole('heading', { name: 'Returns' })).toBeVisible();
  await expect(page.getByRole('tab', { name: /Needs review/ })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('link', { name: returnNo })).toBeVisible();
  await snap(page, '08-review-queue');
  await page.getByRole('link', { name: returnNo }).click();
  await snap(page, '09-review');
  await page.getByRole('button', { name: 'Reject…' }).click();
  await page.getByLabel('Message to the customer').fill('Opened items in this category cannot be returned.');
  await page.getByRole('button', { name: 'Reject return' }).click();
  await expect(page.getByRole('heading', { name: new RegExp(`Return ${returnNo}`) }).getByText('Rejected')).toBeVisible();
  await signOut(page);

  await signIn(page, 'asha@example.com');
  await page.goto(`/returns/${returnNo}`);
  await expect(page.getByRole('main').locator('.note')).toContainText('Opened items in this category cannot be returned.');
  await expect(page.getByText(/OUTSIDE_POLICY/)).toHaveCount(0);
  await expect(page.getByRole('img', { name: /Not approved/ })).toBeVisible();
});

test('customer cancels an unshipped item and the refund starts', async ({ page }) => {
  await signIn(page, 'asha@example.com');
  await page.goto('/orders/ORD-10007');
  await page.getByRole('button', { name: 'Cancel items' }).click();
  const dialog = page.getByRole('dialog', { name: 'Cancel items' });
  await dialog.getByLabel(/Notebook Set/).fill('0');
  await dialog.getByLabel('Why are you cancelling?').fill('Ordered by mistake');
  await dialog.getByRole('button', { name: /Cancel 1 item/ }).click();
  await expect(page.getByText('Partly cancelled').first()).toBeVisible();
  await expect(page.getByText('For cancelled items')).toBeVisible();
  await snap(page, '10-cancelled');
});

test('a customer cannot open someone else\'s order', async ({ page }) => {
  await signIn(page, 'asha@example.com');
  await page.goto('/orders/ORD-20001');
  await expect(page.getByRole('alert')).toContainText('Order not found.');
});

test('staff cannot use customer pages and customers cannot use staff pages', async ({ page }) => {
  await signIn(page, 'asha@example.com');
  await page.goto('/admin/refunds');
  await expect(page).toHaveURL(/\/orders$/);
  await signOut(page);
  await signIn(page, 'warehouse@otr.local');
  await page.goto('/orders');
  await expect(page).toHaveURL(/\/admin$/);
});
