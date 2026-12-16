import { expect, test, type Page } from '@playwright/test';

/** Screens added after the first release: public tracking, staff overview, notes, policy, form behaviour. */
const PASSWORD = 'Password@123';

async function signIn(page: Page, email: string) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).not.toHaveURL(/\/login$/);
}

test('anyone can track an order with its number and email; a wrong pair is refused', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('link', { name: 'Track an order without signing in' }).click();
  await expect(page.getByRole('heading', { name: 'Track an order' })).toBeVisible();

  // Empty and malformed input is caught before anything is sent.
  await page.getByRole('button', { name: 'Track order' }).click();
  await expect(page.getByText('Enter your order number, like ORD-10001.')).toBeVisible();
  await expect(page.getByText('Enter the email address used for the order.')).toBeVisible();

  await page.getByLabel('Order number').fill('ord-10002');
  await page.getByLabel('Email').fill('ravi@example.com');
  await page.getByRole('button', { name: 'Track order' }).click();
  await expect(page.getByRole('alert')).toContainText("We couldn't find an order with that number and email.");

  await page.getByLabel('Email').fill('asha@example.com');
  await page.getByRole('button', { name: 'Track order' }).click();
  await expect(page.getByRole('heading', { name: /Order ORD-10002/ })).toBeVisible();
  await expect(page.getByText('Package 1 of 2')).toBeVisible();
  await expect(page.getByText('Latest').first()).toBeVisible();
  // Nothing private: no street address, no prices.
  await expect(page.getByText('2nd Cross')).toHaveCount(0);
  await expect(page.getByText('₹')).toHaveCount(0);
});

test('an unpaid order reads as payment pending, and paying it confirms the order', async ({ page }) => {
  await signIn(page, 'asha@example.com');
  const row = page.getByRole('link', { name: /ORD-10008/ });
  await expect(row).toContainText('Wireless Mouse');
  await expect(row).toContainText('Payment pending');
  await row.click();
  await expect(page.getByRole('img', { name: 'Step 1 of 4: Ordered' })).toBeVisible();
  await page.getByRole('button', { name: 'Pay ₹749.00' }).click();
  await expect(page.getByRole('status')).toContainText('Payment received');
  await expect(page.getByText("This order hasn't been paid yet.")).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Pay / })).toHaveCount(0);
});

test('the return form only reports problems after the customer tries to submit', async ({ page }) => {
  await signIn(page, 'asha@example.com');
  await page.goto('/orders/ORD-10009/return');
  await page.getByLabel(/Wired Headphones/).check();
  await expect(page.getByText('Choose a reason for Wired Headphones.')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Request return' })).toBeEnabled();

  await page.getByRole('button', { name: 'Request return' }).click();
  await expect(page.getByRole('alert')).toContainText('Choose a reason for Wired Headphones.');
  await expect(page).toHaveURL(/\/orders\/ORD-10009\/return$/); // nothing was sent

  // A reason that needs a photo is still blocked until one is added.
  await page.getByLabel('Reason').selectOption('DAMAGED');
  await page.getByRole('button', { name: 'Request return' }).click();
  await expect(page.getByRole('alert')).toContainText('Add a photo for Wired Headphones.');

  await page.getByLabel('Reason').selectOption('CHANGED_MIND');
  await page.getByRole('button', { name: 'Request return' }).click();
  await expect(page.getByRole('heading', { name: /Return RMA-/ })).toBeVisible();
  await expect(page.getByRole('status')).toContainText('Return requested.');
});

test('staff overview, queue counts, notes and export', async ({ page }) => {
  await signIn(page, 'support@otr.local');
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
  await expect(page.getByText('Why items come back')).toBeVisible();
  await expect(page.getByText('Returns requested')).toBeVisible();

  await page.getByRole('link', { name: 'Returns', exact: true }).click();
  await expect(page.getByRole('tab', { name: /^All/ })).toBeVisible();
  await page.getByRole('tab', { name: /^All/ }).click();
  await expect(page).toHaveURL(/queue=all/);
  await expect(page.getByRole('columnheader', { name: 'Waiting' })).toBeVisible();

  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export CSV' }).click();
  expect((await download).suggestedFilename()).toMatch(/^returns-\d{4}-\d{2}-\d{2}\.csv$/);

  await page.getByRole('link', { name: /RMA-/ }).first().click();
  await expect(page.getByRole('heading', { name: 'Internal notes' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add note' })).toBeDisabled(); // nothing typed yet
  await page.getByLabel('Add a note').fill('Called the customer; new photos on the way.');
  await page.getByRole('button', { name: 'Add note' }).click();
  await expect(page.locator('.notes-list')).toContainText('Called the customer; new photos on the way.');
  await expect(page.getByLabel('Add a note')).toHaveValue('');
});

test('only an admin can change the return policy, and bad values are refused', async ({ page }) => {
  await signIn(page, 'support@otr.local');
  await page.goto('/admin/tools');
  await expect(page.getByText('Only an admin can change the policy.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Publish new version' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Sign out' }).click();

  await signIn(page, 'admin@otr.local');
  await page.goto('/admin/tools');
  const publish = page.getByRole('button', { name: 'Publish new version' });
  await expect(publish).toBeDisabled(); // nothing changed yet
  await page.getByLabel('Return window (days)').fill('0');
  await publish.click();
  await expect(page.getByText('Enter a whole number of days from 1 to 90.')).toBeVisible();
  await expect(page.getByRole('heading', { name: /Return policy version 1/ })).toBeVisible();

  await page.getByLabel('Return window (days)').fill('10');
  await publish.click();
  await expect(page.getByRole('status')).toContainText('Policy version 2 now applies to new returns.');
  await expect(page.getByRole('heading', { name: /Return policy version 2/ })).toBeVisible();
  await expect(publish).toBeDisabled();
});
