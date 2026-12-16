# Order Tracking & Returns — MVP

Internal MVP for a B2C store in India. A customer tracks an order, cancels what hasn't shipped,
returns a delivered item, and gets a refund that the payment provider confirms exactly once.
Staff review returns, book pickups, receive and inspect parcels, and manage refunds.

Planning docs: *Architecture Review, Execution & Test Plan (v3)* and *Day 1 Deliverables*.
Test-case checklist for the tester: [`docs/TEST-CHECKLIST.md`](docs/TEST-CHECKLIST.md).

## Stack

| Part | Choice |
| --- | --- |
| Package manager | **pnpm 12 only** (npm and yarn are blocked) |
| Runtime | Node.js 26 LTS (22.12+ works for local dev) |
| API + worker | NestJS 12, TypeScript 6, Kysely, pg-boss 12, Zod 4, jose |
| Database | PostgreSQL 18 (16+ works locally), plain SQL migrations |
| Web | React 19, Vite 8, TanStack Router + Query, React Hook Form + Zod |
| Shared types | `packages/contracts` (statuses, error codes) |
| Email (dev) | Mailpit |
| Tests | Vitest (unit + API integration on a real Postgres), Playwright (browser) |

## Run everything with Docker

```sh
cp .env.example .env        # optional: the defaults work without it
docker compose up --build
```

The `migrate` service applies migrations and loads the demo data the first time.

| What | URL |
| --- | --- |
| Web app | http://localhost:8080 |
| Track an order (no sign-in) | http://localhost:8080/track |
| API health | http://localhost:3000/api/v1/health |
| Emails (Mailpit) | http://localhost:8025 |

## Run for development (hot reload)

```sh
pnpm install
cp .env.example .env
docker compose up -d postgres mailpit   # or point DATABASE_URL at your own Postgres
pnpm build                              # contracts + API
pnpm db:migrate
pnpm db:seed                            # pnpm db:seed -- --reset to start over
pnpm dev:api        # terminal 1 — http://localhost:3000/api/v1/health
pnpm dev:worker     # terminal 2 — background jobs (refunds, emails, tracking)
pnpm dev:web        # terminal 3 — http://localhost:5173
```

The worker must be running for refunds, pickups, emails and tracking updates to move on.

## Using it with real data

Nothing depends on the demo orders. A new customer can do the whole journey in the browser:

1. **Create an account** at `/signup` (or use *Create an account* on the sign-in page).
2. **Shop** → add items to the cart → **Checkout**: add a delivery address, then pay online
   or choose cash on delivery (offered up to ₹10,000; delivery is free from ₹999).
3. A member of staff with the Logistics or Admin role opens the order and presses **Ship order**.
4. The courier (or the simulator on the order page) reports progress until it is delivered.
5. The customer can then return items and is refunded, exactly as with the demo orders.

Admins manage what is on sale under **Products** (add a product, change price or stock, hide it).
Stock is taken at checkout and put back when an unshipped item is cancelled, and the database
refuses to sell more than is in stock.

## Demo accounts

Every account uses the password `Password@123`. The sign-in page has a quick-pick list.

| Account | Role | Can do |
| --- | --- | --- |
| asha@example.com | Customer | Owns orders ORD-10001 to ORD-10011 |
| ravi@example.com | Customer | Owns ORD-20001 (use to check customers can't see each other's data) |
| support@otr.local | Support | Review, approve, reject returns |
| warehouse@otr.local | Warehouse | Receive and inspect returns |
| logistics@otr.local | Logistics | Pickups, courier simulator |
| finance@otr.local | Finance | Refunds: check status, retry, record COD bank transfers |
| admin@otr.local | Admin | Everything, plus Tools (return policy, payment mode, audit log, emails) |

Staff land on **Overview**: what is waiting in each queue, refunds that need someone, and the
last 30 days. Anyone can track an order at `/track` with the order number and its email.

### Demo orders (all for Asha)

| Order | Use it to test |
| --- | --- |
| ORD-10001 | Happy path: prepaid, delivered, T-shirt ×2 + jeans |
| ORD-10002 | Split shipment: one parcel delivered, one in transit |
| ORD-10003 | Discount rounding: 3 mugs, ₹1,400 after discount (466.66 + 466.66 + 466.68) |
| ORD-10004 | Cash on delivery: refund goes to finance for a bank transfer |
| ORD-10005 | Non-returnable innerwear and a final-sale item |
| ORD-10006 | Return window expired |
| ORD-10007 | Not shipped yet: cancel items |
| ORD-10008 | Unpaid: demo checkout |
| ORD-10009 | Split payment: ₹700 card + ₹300 wallet |
| ORD-10010 | High value (₹4,999): needs staff review |
| ORD-10011 | In transit: drive it with the courier simulator |

PIN 799001 has no courier pickup, so returns there must be sent by the customer.

## Payment and courier without live keys

Both integrations default to local stand-ins, so every flow works without credentials.

- **Fake payments** (`PAYMENT_PROVIDER=fake`). As admin, open **Tools → Test payment provider** to
  pick how the next refunds behave: succeed, stay pending, fail, time out after the
  provider created the refund, or time out before it did. Use this to test the reconciler
  and retries.
- **Courier simulator** (`COURIER_PROVIDER=simulator`). On a return or order page, staff
  can send courier events (picked up, in transit, delivered, failed attempt, delayed).
  Events go through the same signed-webhook path the real courier uses.

### Taking real test payments with Razorpay

1. Create a free account at razorpay.com and stay in **Test mode** (no KYC needed).
2. *Account & Settings → API keys → Generate test key*. Copy the key ID and secret.
3. In `.env` set `PAYMENT_PROVIDER=razorpay`, `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET`, then
   restart the API and the worker.
4. Check out and choose *Pay online*. Razorpay's test window opens: pay with UPI ID
   `success@razorpay` or any test card from Razorpay's docs. Refunds then go to Razorpay too.
5. Optional, for refund status webhooks: add a webhook to `/api/v1/webhooks/razorpay` and set
   `RAZORPAY_WEBHOOK_SECRET`.

### Sending real email

Emails go to Mailpit until you point the API at a real SMTP provider (Brevo, Resend, Amazon SES
or a Gmail app password all work). In `.env` set `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`,
`SMTP_PASS`, `SMTP_SECURE` (`true` for port 465, otherwise `false`), `MAIL_FROM` (an address your
provider lets you send from) and `APP_URL` (where customers open the site, used for the links).
Restart the worker: it is the worker that sends email.

### Checking both in one go

```sh
pnpm check:integrations                           # tests the email login and the Razorpay keys
pnpm check:integrations -- --send-to=you@example.com   # also sends one test email
```

It only reads: no order, payment or refund is created, and secrets are never printed. If a
customer pays in Razorpay and closes the tab before returning, pressing **Pay** again finds that
payment and confirms the order instead of charging twice.

To switch to the real sandboxes, put the keys in `.env` (never in git) and restart:

| Provider | Settings |
| --- | --- |
| Razorpay test mode | `PAYMENT_PROVIDER=razorpay`, `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` |
| Shiprocket | `COURIER_PROVIDER=shiprocket`, `SHIPROCKET_EMAIL`, `SHIPROCKET_PASSWORD`, `SHIPROCKET_WEBHOOK_TOKEN` |

Webhook URLs: `POST /api/v1/webhooks/razorpay` and `POST /api/v1/webhooks/shiprocket`.
To reach them from the provider during local testing, expose port 3000 with a tunnel.

## Tests

| Command | Runs | Needs |
| --- | --- | --- |
| `pnpm test` | Unit tests plus API integration tests | Postgres at `DATABASE_URL` (uses a separate `otr_test` database) |
| `pnpm typecheck` | Type checks every package | — |
| `pnpm --filter @otr/web e2e` | 14 browser tests: the whole loop, the staff tools and the storefront, in Chrome | API, worker and web running, with freshly seeded data |
| `pnpm --filter @otr/web e2e:screens` | Same, saving screenshots to `apps/web/e2e-screens` | Same |
| `pnpm check:lockfiles` | Fails if an npm or yarn lockfile appears | — |

Current results: 187 API tests (41 domain unit/property tests + 146 integration tests), 21 web
unit tests, 14 browser tests. All pass.

Before a browser run, reseed: `pnpm db:seed -- --reset`. Install Chrome for Playwright once
with `pnpm --filter @otr/web exec playwright install chrome`.

## Layout

```
apps/
  api/
    migrations/        plain SQL, applied in name order
    src/domain/        pure rules: money, refunds, eligibility, state machine, tracking
    src/modules/       orders, returns, pickups, warehouse, refunds, tracking, jobs, …
    src/integrations/  Razorpay, fake payments, Shiprocket, courier simulator
    src/main.ts        HTTP API
    src/worker.ts      background jobs (pg-boss) and outbox relay
    test/              integration tests against a real Postgres
  web/
    src/pages/customer customer area (/orders, /returns)
    src/pages/admin    staff area (/admin/…)
    e2e/               Playwright browser tests
packages/
  contracts/           statuses and error codes shared by API and web
docs/
  TEST-CHECKLIST.md    manual test cases mapped to the plan's test IDs
```

## How the important parts stay correct

- **Money** is `NUMERIC(18,2)` in the database and a decimal string in the API, and it is
  calculated in whole paise. The database refuses refunds above what was paid.
- **Quantities** live in a per-item ledger with database checks, so an item can't be
  cancelled, returned or refunded twice, even by two requests at the same moment.
- **Retries are safe.** Every side-effecting request needs an `Idempotency-Key`, and every
  state change needs `If-Match` with the current version (stale → `412`).
- **Refunds are sent once.** Each attempt is saved before the provider call. A timeout is
  marked unknown, then the reconciler asks the provider whether the refund exists.
- **Webhooks** are verified, stored once per provider event, then processed by the worker.
  A late tracking event never moves a status backwards.
- **Audit log** entries are hash-chained. *Tools → Audit log* shows whether the chain is intact.
- **Return policy** is versioned. *Tools → Return policy* publishes a new version for new
  returns; a return keeps the version it started under.
- **Rate limits** (failed sign-ins, failed tracking lookups) are counted in Postgres, so they
  survive a restart and hold across several API instances.
- **Exports** (*Returns* and *Refunds* → Export CSV) are audited, and cells that a spreadsheet
  would run as a formula are neutralised.

## Rules of the road

- **pnpm only.** Use `pnpm` and `pnpm dlx`; never `npm`, `npx` or `yarn`.
- New dependencies wait 3 days after release (`minimumReleaseAge`) and may not run install scripts.
- Secrets live in `.env` only.

## Not verified yet

- `docker compose up` was not run in the build environment (it had no Docker daemon). The
  services were run directly against Postgres instead.
- The Razorpay adapter is covered by tests with a mocked HTTP layer only. It has not yet run
  against live Razorpay test keys.
- The Shiprocket adapter follows Shiprocket's public API docs but has not run against a live
  account.
