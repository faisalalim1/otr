# Handover

What the client receives at the end of the project. Fill in the blanks after deployment.

## What is delivered

- **Customer site:** sign up, shop, checkout (online payment or cash on delivery), order tracking, cancel, return, refund status, emails.
- **Staff site:** overview, orders, shipping, returns, refunds, notes, exports, products, return policy, audit log, five staff roles.
- **Source code:** web app, API, background worker, database scripts, automated tests.
- **Documents:** listed in [PROJECT-CLOSURE.md](PROJECT-CLOSURE.md).

Full feature list and flow: [DEMO-GUIDE.md](DEMO-GUIDE.md).

## Access to hand over

Share logins through a password manager, never by email or chat.

| Item | Where | Owner after handover |
| --- | --- | --- |
| Live site | _URL_ | Client |
| Code repository | _URL_ | Client |
| Hosting account | _provider_ | Client |
| Database | _provider_ | Client |
| Razorpay account | razorpay.com | Client |
| Email provider | _provider_ | Client |
| Admin login for the site | _email_ | Client |

Before handover: change all demo passwords, create a new `JWT_SECRET`, and replace the Razorpay test keys with the client's own keys.

## Running it

- Set up and run: [README.md](../README.md)
- Deploy and settings: [DEPLOYMENT.md](DEPLOYMENT.md)
- Test: `pnpm test`, `pnpm typecheck`, and [TEST-CHECKLIST.md](TEST-CHECKLIST.md)

Day-to-day jobs for the client's team:

- Add products and change prices or stock: **Products**
- Change the return window: **Tools → Return policy**
- Check a stuck refund: **Overview** and **Refunds**
- See who did what: **Tools → Audit log**

## Not included

- Password reset and email verification
- Product photos
- Exchange or store credit instead of refund
- SMS or WhatsApp messages
- Live courier (Shiprocket) connection: built but not tested with a real account
- Razorpay webhook
- Automatic database backups and monitoring
- Load test and outside security review

## Support

| Item | Agreed |
| --- | --- |
| Support period | _e.g. 30 days from sign-off_ |
| What is covered | _bug fixes in delivered features_ |
| How to report a problem | _email or channel_ |
| Response time | _e.g. one working day_ |

## Sign-off

| | Name | Date |
| --- | --- | --- |
| Delivered by | | |
| Accepted by | | |
