import { expect, test, type Page } from '@playwright/test';

/**
 * The storefront with data made in the browser only: a brand-new customer signs up, buys,
 * and staff ship the order. No fixture orders are used.
 */
const PASSWORD = 'Sunrise2026';
const email = `meera.${Date.now()}@example.com`;
let codOrder = '';

async function signIn(page: Page, who: string, password = 'Password@123') {
  await page.goto('/login');
  await page.getByLabel('Email').fill(who);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).not.toHaveURL(/\/login$/);
}

test('a new customer signs up, adds an address and places a cash-on-delivery order', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('link', { name: 'Create an account' }).click();

  // Weak and empty input is refused before anything is sent.
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByText('Enter your name.')).toBeVisible();
  // Fields refuse characters that can never be valid, and report a problem as soon as you leave them.
  await page.getByLabel('Full name').fill('M33ra N@ir 7');
  await expect(page.getByLabel('Full name')).toHaveValue('Mra Nir ');
  await page.getByLabel('Mobile number (optional)').fill('abc98x76-5 hello');
  await expect(page.getByLabel('Mobile number (optional)')).toHaveValue('98765');
  await page.getByLabel('Email').fill('not-an-email');
  await page.getByLabel('Password').focus();
  await expect(page.getByText('Enter a 10-digit mobile number starting with 6, 7, 8 or 9, or leave this empty.')).toBeVisible();
  await expect(page.getByText('Enter a valid email address, like you@example.com.')).toBeVisible();
  await page.getByLabel('Mobile number (optional)').fill('1234567890');
  await page.getByLabel('Password').focus();
  await expect(page.getByText('Enter a 10-digit mobile number starting with 6, 7, 8 or 9, or leave this empty.')).toBeVisible();
  await page.getByLabel('Mobile number (optional)').fill('9812345678');
  await page.getByLabel('Full name').fill('Meera Nair');
  await page.getByLabel('Email').fill('asha@example.com');
  await page.getByLabel('Password').fill('password');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByText('Use at least one letter and one number.')).toBeVisible();

  // An email that already has an account is refused by the server.
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByText('An account with this email already exists. Sign in instead.')).toBeVisible();

  await page.getByLabel('Email').fill(email);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('heading', { name: 'Shop' })).toBeVisible();

  // A new account has no orders yet.
  await page.getByRole('link', { name: 'My orders' }).click();
  await expect(page.getByText('No orders yet')).toBeVisible();
  await page.getByRole('link', { name: 'Visit the shop' }).click();

  await page.getByRole('button', { name: 'Add Ceramic Mug to cart' }).click();
  await page.getByRole('button', { name: 'Add one more Ceramic Mug' }).click();
  await expect(page.getByRole('link', { name: 'Cart, 2 items' })).toBeVisible();
  await page.getByRole('link', { name: /Checkout \(2 items\)/ }).click();

  // No saved address yet: the form is shown, and an empty one is refused.
  await expect(page.getByRole('heading', { name: 'New delivery address' })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Pay / })).toBeDisabled();
  await page.getByRole('button', { name: 'Save address' }).click();
  await expect(page.getByText('Enter a 6-digit PIN code.')).toBeVisible();
  await page.getByLabel('Full name').fill('Meera Nair');
  await page.getByLabel('House number and street').fill('12 Lake View Road');
  await page.getByLabel('City').fill('Bengaluru');
  await page.getByLabel('State').fill('Karnataka');
  await page.getByLabel('PIN code').fill('56ab0038999');
  await expect(page.getByLabel('PIN code')).toHaveValue('560038');
  await page.getByLabel('Mobile number').fill('+91 98123-45678');
  await expect(page.getByLabel('Mobile number')).toHaveValue('9812345678');
  await page.getByLabel('City').fill('Bengaluru 560');
  await expect(page.getByLabel('City')).toHaveValue('Bengaluru ');
  await page.getByRole('button', { name: 'Save address' }).click();
  await expect(page.getByRole('radio', { name: /12 Lake View Road/ })).toBeChecked();

  // 2 × ₹499 = ₹998, just under free delivery.
  await expect(page.getByText('Add ₹1.00 more for free delivery.')).toBeVisible();
  await page.getByRole('radio', { name: /Cash on delivery/ }).check();
  await page.getByRole('button', { name: 'Place order' }).click();

  await expect(page.getByRole('heading', { name: /Order ORD-3\d+/ })).toBeVisible();
  codOrder = (await page.getByRole('heading', { name: /Order ORD-3\d+/ }).textContent())!.match(/ORD-\d+/)![0];
  await expect(page.getByText('Cash on delivery: please keep ₹1,047.00 ready when your order arrives.')).toBeVisible();
  await expect(page.getByRole('img', { name: 'Step 2 of 4: Confirmed' })).toBeVisible();
  await expect(page.getByRole('link', { name: /^Cart, 0 items/ })).toBeVisible(); // the cart was emptied
});

test('staff ship the new order and the customer sees it delivered and returnable', async ({ page }) => {
  test.skip(!codOrder, 'needs the order from the previous test');
  await signIn(page, 'logistics@otr.local');
  await page.goto(`/admin/orders/${codOrder}`);
  await page.getByLabel('Courier tracking number (optional)').fill('bad');
  await expect(page.getByText('Tracking numbers are 6–30 letters, digits or dashes.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Ship order' })).toBeDisabled();
  await page.getByLabel('Courier tracking number (optional)').fill('');
  await page.getByRole('button', { name: 'Ship order' }).click();
  await expect(page.getByRole('status')).toContainText('created');
  await expect(page.getByRole('button', { name: 'Ship order' })).toHaveCount(0); // nothing left to ship
  await page.getByRole('button', { name: 'Delivered', exact: true }).click();
  await expect(page.getByRole('heading', { name: new RegExp(`Order ${codOrder}`) }).getByText('Delivered')).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: 'Sign out' }).click();

  await signIn(page, email, PASSWORD);
  await page.goto(`/orders/${codOrder}`);
  await expect(page.getByRole('img', { name: 'Complete: Delivered' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Return items' })).toBeVisible();

  // The same order can be followed without signing in.
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.goto('/track');
  await page.getByLabel('Order number').fill(codOrder);
  await page.getByLabel('Email').fill(email);
  await page.getByRole('button', { name: 'Track order' }).click();
  await expect(page.getByRole('heading', { name: new RegExp(`Order ${codOrder}`) })).toBeVisible();
});

test('paying online confirms the order straight away', async ({ page }) => {
  await signIn(page, email, PASSWORD);
  await page.goto('/shop');
  await page.getByRole('button', { name: 'Add Wireless Mouse to cart' }).click();
  await page.getByRole('link', { name: /Checkout \(1 item\)/ }).click();
  await expect(page.getByRole('radio', { name: /12 Lake View Road/ })).toBeChecked(); // the saved address is reused
  await page.getByRole('button', { name: 'Pay ₹798.00' }).click();
  await expect(page.getByRole('status')).toContainText('placed. Thank you!');
  await expect(page.getByRole('img', { name: 'Step 2 of 4: Confirmed' })).toBeVisible();
  await expect(page.getByText("This order hasn't been paid yet.")).toHaveCount(0);
});

test('an admin adds a product and a customer can buy it; a bad price is refused', async ({ page }) => {
  await signIn(page, 'admin@otr.local');
  await page.getByRole('link', { name: 'Products' }).click();
  await page.getByRole('button', { name: 'Add a product' }).click();
  await page.getByLabel('Name').fill('LED Desk Lamp');
  await page.getByLabel('SKU').fill('lamp-desk');
  await page.getByLabel('Category').fill('home');
  await page.getByLabel('Price (₹)').fill('0');
  await page.getByLabel('Units in stock').fill('3');
  await page.getByRole('button', { name: 'Add product' }).click();
  await expect(page.getByText('Enter a price above zero, like 499 or 499.00.')).toBeVisible();
  await page.getByLabel('Price (₹)').fill('1299');
  await page.getByRole('button', { name: 'Add product' }).click();
  await expect(page.getByRole('status')).toContainText('LED Desk Lamp is now on sale.');
  await expect(page.getByRole('row', { name: /LED Desk Lamp/ })).toContainText('₹1,299.00');
  await page.getByRole('button', { name: 'Sign out' }).click();

  await signIn(page, 'support@otr.local');
  await page.goto('/admin/products');
  await expect(page.getByText('Only an admin can add or change products.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add a product' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Sign out' }).click();

  await signIn(page, email, PASSWORD);
  await page.goto('/shop');
  await page.getByRole('button', { name: 'Add LED Desk Lamp to cart' }).click();
  // Only 3 exist, so the shop stops at 3.
  await page.getByRole('button', { name: 'Add one more LED Desk Lamp' }).click();
  await page.getByRole('button', { name: 'Add one more LED Desk Lamp' }).click();
  await expect(page.getByRole('button', { name: 'Add one more LED Desk Lamp' })).toBeDisabled();
});
