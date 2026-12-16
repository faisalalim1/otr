# Test and NFR report

Run on 16 December 2026 on the development laptop (Windows 11, Postgres 18).

## Test results

| Test | What it checks | Result |
| --- | --- | --- |
| API tests | Orders, cancellation, returns, pickup, refunds, tracking, staff tools, storefront, payments, security rules | 187 of 187 passed |
| Web unit tests | Formatting and input rules | 21 of 21 passed |
| Type check | Code is consistent across API, web and shared package | Clean |
| Browser tests | Full journeys in a real browser | 14 of 14 passed on the last run. Not re-run after switching to Razorpay test keys. |
| Integration check | Email server and Razorpay keys | Email reaches the local test inbox. Razorpay accepts the test keys. |

The API tests include the negative cases: wrong sign-in, another customer's order, missing permission, invalid input, double submit, out of stock, return after the window, refund above the paid amount.

Notes:

- API tests pass when each file is run on its own. Running all files together sometimes crashes on this laptop (a Node crash, not a test failure). They should be run once more on the build server.
- A real Razorpay test payment has not been completed yet. Order creation with Razorpay is confirmed. The steps after payment (verify, confirm, refund) are tested with a stand-in for Razorpay.

## Not tested

- Real email delivery (only the local test inbox)
- Shiprocket courier (only the built-in courier simulator)
- Docker set-up and the web server config (Docker is not installed on the laptop)
- Phones, tablets and browsers other than Chrome
- Speed under many users

## NFR (non-functional requirements)

| Area | What is in place | Status |
| --- | --- | --- |
| Security | Sign-in with expiring sessions (8 hours). Role-based permissions. Sign-in and sign-up rate limits. Input validation on web and API. Security headers. Secrets only in the `.env` file. | In place. No outside security review done. |
| Data correctness | Money stored as exact decimals. Double-submit protection. Stock and refund limits enforced in the database. | In place, tested |
| Audit | Every staff action is logged. The log is tamper-evident. | In place, tested |
| Reliability | Emails, refunds and courier updates run in a background worker and retry on failure. | In place, tested |
| Performance | Not measured. No load test done. | Open |
| Availability | Depends on hosting. No uptime monitoring or alerts. | Open |
| Backup and recovery | No automatic database backup yet. | Open |
| Scalability | API and worker can run as more than one copy. Not tested at scale. | Open |
| Usability | Clear error messages, validation on every form, page titles. No accessibility review done. | Partly |
| Maintainability | Typed code, automated tests, build pipeline file, documents. | In place |

## Before going live with real customers

1. Complete one real Razorpay test payment and refund.
2. Run the browser tests against the deployed site.
3. Set up database backups and uptime monitoring.
4. Run a simple load test.
5. Client test round using [TEST-CHECKLIST.md](TEST-CHECKLIST.md).
