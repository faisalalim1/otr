# Orders & Returns: features and demo flow

Web app: http://localhost:5174 · Demo password for every account: `Password@123`

## Features

**Customer**

- Create an account and sign in
- Shop: browse products, add to cart, change quantity
- Checkout: save a delivery address, pay online or by cash on delivery
- My orders: status, progress strip, tracking history for each package
- Track an order without signing in (order number + email)
- Cancel items that have not shipped
- Return delivered items, with courier pickup or self-ship
- Follow the return and the refund, with an email at every step

**Staff**

- Overview: work waiting in each team's queue, stuck refunds, last 30 days
- Orders: search, view, ship an order
- Returns: review, approve or reject, pickup, receive, inspect
- Refunds: automatic refunds, retry, bank transfer for cash orders
- Internal notes on a return
- Export returns and refunds to a spreadsheet (CSV)
- Products: add, change price or stock, hide
- Return policy: return window and automatic-approval limit
- Audit log of every action
- A separate role for Support, Logistics, Warehouse, Finance and Admin

## Demo flow

### 1. Sign up and sign in

1. Open the web app and click **Create an account**.
2. Fill in name, email, mobile number and password. Click **Create account**.
3. You are signed in and on the **Shop**.

### 2. Shop and place an order

1. Click **Add to cart** on a product. Use **+** to change the quantity.
2. Click **Checkout**.
3. Add a delivery address and click **Save address**.
4. Choose **Cash on delivery** (or **Pay online**) and click **Place order**.
5. The order page shows the order number and the status **Confirmed**.

### 3. Staff ship the order

1. In a second browser window, sign in as `logistics@otr.local`.
2. Open **Orders**, search the order number, open it.
3. Click **Ship order**.
4. In the **Courier simulator**, click **Picked up**, **In transit**, **Out for delivery**, **Delivered**.

### 4. Customer tracks the order

1. In the customer window, open the order from **My orders**. It shows **Delivered** and the tracking history.
2. Sign out, click **Track an order without signing in**, enter the order number and email.

### 5. Customer returns an item

1. Sign in, open the delivered order, click **Return items**.
2. Tick the item, choose quantity and reason, keep **Courier pickup**.
3. Click **Request return**. The return is approved and a pickup is booked.

### 6. Staff complete the return and refund

Sign in as `admin@otr.local`.

1. **Returns** → open the return → Courier simulator → **Picked up**.
2. Click **Record receipt**, then **Pass** → **Save inspection**.
3. Open the refund → enter a bank reference → **Mark as refunded**.
4. The customer's return now shows **Refund issued**.

### 7. Staff tools

Signed in as `admin@otr.local`, open each from the left menu:

1. **Overview**: queues and figures.
2. **Returns**: queue tabs, search, **Export CSV**, notes on a return.
3. **Products**: add or edit a product.
4. **Tools**: return policy, audit log, emails sent.

## Demo accounts

| Sign in as | Role |
| --- | --- |
| asha@example.com | Customer with ready-made orders |
| support@otr.local | Support |
| logistics@otr.local | Logistics |
| warehouse@otr.local | Warehouse |
| finance@otr.local | Finance |
| admin@otr.local | Admin (can do everything) |
