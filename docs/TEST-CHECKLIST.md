# Tester checklist — Order Tracking & Returns MVP

Test IDs match §12 of *Architecture Review, Execution & Test Plan (v3)*.

**Before each session:** reseed with `pnpm db:seed -- --reset`. Start the API, the worker and the web
app. Sign in with any demo account (password `Password@123`). Emails appear in Mailpit
(http://localhost:8025) or under *Tools → Emails sent*.

**Automated** = an API, unit or browser test already proves this case on every run
(`pnpm test`, `pnpm --filter @otr/web e2e`). Still do the manual steps once to check the screens.

## 1. Order tracking and cancellation

| ID | Scenario | Steps (data) | Expected | Automated |
| --- | --- | --- | --- | --- |
| TC-OT-004 | Split shipment | Asha → ORD-10002 | Two packages, each with its own items, status and tracking history | Yes |
| TC-OT-015 | Late event after delivery | Logistics → ORD-10011 → simulator: Delivered, then In transit | Status stays Delivered; the late event shows in history only | Yes |
| TC-OT-016 | Duplicate courier event | Send the same simulator event twice | One history entry | Yes |
| TC-OT-017 | No webhook for hours | Worker polls the courier every 30 min | "Last updated" refreshes. Implemented, **not automated** — check by leaving the worker running | No |
| TC-OT-018 | Cancel whole unshipped order | Asha → ORD-10007 → Cancel all | Cancellation + one refund, shipping included; refund reaches Refunded | Yes |
| TC-OT-019 | Cancel one item | Asha → ORD-10007 → cancel one line | Only that line cancelled; refund = that line's amount | Yes + browser |
| — | Cancel a shipped item | Asha → ORD-10001 | No cancel option; API refuses with ORDER_NOT_CANCELLABLE | Yes |
| — | Same cancel sent twice | Double-click Cancel | One cancellation, one refund | Yes |
| — | Delay exception | Simulator: Delayed, then In transit | "Delayed" shows beside the status, then clears | Yes |

## 2. Returns

| ID | Scenario | Steps (data) | Expected | Automated |
| --- | --- | --- | --- | --- |
| TC-RT-001 / 019 | Low value auto-approve | Asha → ORD-10001 → return jeans (₹1,999), Size | Approved straight away by "system"; pickup booked; audit entry | Yes + browser |
| TC-RT-020 | Needs review | ORD-10010 (₹4,999), or any return with reason Damaged / Wrong item | Waits in Pending review | Yes + browser |
| TC-RT-003 | Window expired | ORD-10006 | Item shown as not returnable with the date it closed | Yes |
| TC-RT-004 | Non-returnable / final sale | ORD-10005 | Innerwear and final-sale item can't be selected | Yes |
| TC-RT-005 | Two returns race for the last unit | Two tabs, return the same last unit at once | Exactly one succeeds; the other gets a clear error | Yes |
| TC-RT-006 | More units than delivered | Edit quantity via API | Refused | Yes |
| TC-RT-007 | Damaged needs a photo | Reason Damaged with no photo, then with one | Refused without; goes to review with one | Yes |
| — | Bad uploads | Upload a PDF renamed .jpg; a 6 MB image | Refused (not an image; over 5 MB) | Yes |
| TC-RT-012 / 024 | Idempotency | Resend the same request; resend the key with a different body | Same result replayed; different body → 422 | Yes |
| TC-RT-016 / 018 | Customer cancels before pickup | Asha → a scheduled return → Cancel | Cancelled; pickup cancelled; units can be returned again | Yes + browser |
| TC-RT-017 | Cancel after pickup | Return that is Picked up | No cancel option; API refuses | Yes |
| TC-RT-021 | Partial approval | Support → return of 2 T-shirts → approve 1 | 1 approved; the other unit released | Yes |
| — | Reject | Support → ORD-10010 return → Reject with a reason | Customer sees the reason with no internal code; unit released | Yes + browser |
| TC-RT-022 | Policy changes later | Admin → Tools → Return policy → publish a change after creating a return | Return keeps its original policy; new returns use the new version | Yes + browser |
| TC-RT-023 | Business-day window | Unit test with a weekend | Deadline skips the weekend | Yes (unit) |
| TC-RT-025 | Photo still being virus-scanned | — | **Not in this MVP**: photos are checked by file type and size only, with no virus scan | — |
| TC-SM-001 | Invalid transitions | Approve an approved return; inspect before receipt | 409 INVALID_STATE_TRANSITION; nothing recorded | Yes |
| TC-SM-002 | Stale version | Two staff tabs on one return; approve in both | Second gets "changed by someone else" (412) | Yes |

## 3. Pickup and warehouse

| ID | Scenario | Steps (data) | Expected | Automated |
| --- | --- | --- | --- | --- |
| TC-PK-003 | PIN not serviceable | Asha → return with the 799001 address | Pickup not offered; self-ship available | Yes |
| TC-PK-004 | Three failed pickups | Simulator: Failed attempt ×3 | Re-booked twice, then return cancelled; customer emailed | Yes |
| TC-WH-003 | Receive twice | Warehouse → Receive the same return twice | Counted once | Yes |
| TC-WH-009 | Short receipt | Approved 2, receive 1 | Refund only for the unit received and passed | Yes |
| TC-WH-007 | Inspection fail | Warehouse → Fail | Closed as Sent back, no refund. A return shipment to the customer is **not** created automatically in this MVP | Yes |
| — | Self-ship | Self-ship return → Receive from Approved | Accepted without a pickup | Yes |
| TC-WH-008 | Parcel for an unknown RMA | — | **Not in this MVP**: no exception queue yet | — |

## 4. Refunds

Use *Tools → Test payment provider* (admin) to choose how the next refund behaves.

| ID | Scenario | Steps (data) | Expected | Automated |
| --- | --- | --- | --- | --- |
| TC-RF-013 | Discount rounding | ORD-10003: return 1 mug three times | 466.66, 466.66, 466.68 = ₹1,400.00 | Yes |
| TC-RF-009 | Split payment | ORD-10009, full return | Two refund lines: ₹700 card, ₹300 wallet | Yes |
| TC-RF-010 | COD | ORD-10004 return | Refund waits for Finance; Finance records the UTR; paid once. (MVP: finance records a bank transfer — no bank-account verification step) | Yes |
| TC-RF-012 | Retry after failure | Mode = Fail, then Finance → Retry with mode = Success | New attempt, old one kept, one success | Yes |
| — | Provider pending | Mode = Pending → Check status | Moves to Refunded when the provider confirms | Yes |
| — | Timeout, refund created | Mode = Timeout (created) | Shows Unknown, then reconciler confirms; paid once | Yes |
| — | Timeout, not created | Mode = Timeout (not created) | Resolved as Failed after ~60 s; retry pays once | Yes |
| TC-RF-014 | Webhook after reconciler | Razorpay `refund.processed` sent after success | No change; one email, one audit entry | Yes |
| — | Refund above amount paid | Attempt via SQL | Database refuses | Yes |
| TC-RF-011 | Second approver over threshold | — | **Not in this MVP**: no maker-checker yet | — |

## 5. Security, notifications, audit, operations

| ID | Scenario | Steps (data) | Expected | Automated |
| --- | --- | --- | --- | --- |
| TC-SEC-001 | Another customer's data | Ravi opens `/orders/ORD-10001` | "Not found" (no hint it exists) | Yes + browser |
| TC-SEC-002 | Wrong role | Customer opens `/admin/returns`; Warehouse tries to approve | Redirected / refused | Yes + browser |
| — | Sign-in | Wrong password ×10; then many correct sign-ins | Same error message; locked after repeated failures; correct sign-ins never locked | Yes |
| TC-NT-001 | Emails per event | Walk the happy path | One email per event (requested, approved, pickup, received, refunded) | Yes (sent once) |
| TC-NT-002 | SMS opt-out | — | **Not in this MVP**: email only, no SMS | — |
| TC-AU-001 | Tampered audit row | `UPDATE audit_logs SET … WHERE id = …`; *Tools → Verify* | Chain reported broken at that row | Yes |
| TC-AD-001 | Overlapping policy | Admin → Tools → Return policy | One active version at a time; a stale save gets 412; only Admin can publish | Yes + browser |
| TC-OPS-001 | Replay a failed job twice | — | **Partly**: failed jobs go to a `.dlq` queue after 5 retries; there is no replay screen yet | — |

## 6. Staff tools, public tracking and hardening

| ID | Scenario | Steps (data) | Expected | Automated |
| --- | --- | --- | --- | --- |
| — | Track without sign-in | `/track` → ORD-10002 + asha@example.com | Status, packages and history. No address, phone or prices | Yes + browser |
| — | Wrong tracking details | Right order, wrong email; unknown order | Same "couldn't find" message for both | Yes + browser |
| — | Tracking guesses | 10 wrong lookups in a minute | 11th is refused (429) even with correct details; sign-in still works | Yes |
| — | Unpaid order | Asha → ORD-10008 | Reads "Payment pending" at step 1 until paid | Yes + browser |
| — | Return form errors | Tick an item, don't choose a reason | No error until Request return is pressed; then a clear message | Browser |
| — | Staff overview | Any staff account | Queue counts with oldest wait, stuck refunds, 30-day figures, top reasons | Yes + browser |
| — | Queue tabs | Returns | Each tab shows a count; opens on the first queue with work | Yes + browser |
| — | Export CSV | Returns / Refunds → Export CSV | File downloads; export is in the audit log; a name starting with `=` is not run as a formula | Yes + browser |
| — | Internal notes | Staff → a return → add a note | Other staff see it; the customer never does; blank or over 1,000 characters refused | Yes + browser |
| — | Sign-in limit survives restart | 10 wrong passwords, restart the API | Still limited until the minute ends | Yes (stored in the database) |
| — | Response headers | Any API response | nosniff, frame DENY, no-store, no `X-Powered-By` | Yes |
| — | Emails | Walk the happy path, open Mailpit | HTML email with a button to the order or return; typed text is escaped | Yes |

## 7. Storefront: real orders, no demo data

| ID | Scenario | Steps (data) | Expected | Automated |
| --- | --- | --- | --- | --- |
| — | Sign up | `/signup` with a new email | Signed in, lands on Shop, no orders yet | Yes + browser |
| — | Sign-up refusals | Existing email; password `password`; 7-character password | Clear message; no account created; a "role" sent in the request is ignored | Yes + browser |
| — | Add an address | Checkout with no address → Save empty, then a bad PIN | Each field says what is wrong; first address becomes the default | Yes + browser |
| — | Online order | Cart → Checkout → Pay online | Order ORD-3xxxx, Confirmed, confirmation email, stock reduced | Yes + browser |
| — | Payment not completed | Close the Razorpay window (real keys) | Order stays "Payment pending" with a Pay button; not shippable | Yes (API) |
| — | Cash on delivery | Checkout → Cash on delivery | Confirmed at once; cash recorded when delivered; refund goes to Finance as a bank transfer | Yes + browser |
| — | COD limit | Cart above ₹10,000 | Cash on delivery is disabled; API refuses it | Yes |
| — | Out of stock | Order more than is left; two customers buy the last unit at once | "Only N left"; exactly one order succeeds; no stock is lost | Yes |
| — | Double click on Place order | Press twice / resend the request | One order | Yes |
| — | Cancel before paying | Cancel part or all of an unpaid order | Stock returns; amount due drops; a cancelled order can't be paid or shipped | Yes |
| — | Ship an order | Logistics → order → Ship order | Shipment and tracking number created; customer emailed; unpaid orders refused | Yes + browser |
| — | Ship refusals | Warehouse or Support tries; more units than left; tracking number already used | Refused; nothing recorded | Yes |
| — | Products | Admin → Products → add, edit price/stock, hide | Shop updates; price 0 or negative stock refused; other roles read-only | Yes + browser |
| — | Real email | Set SMTP settings, place an order | Email arrives in a real inbox | No (needs your SMTP account) |
| — | Real test payment | Set Razorpay test keys, pay with `success@razorpay` | Payment captured; refund reaches Razorpay | No (needs your Razorpay test keys) |

## 8. Look and feel (manual only)

- [ ] Every screen works at 375 px wide (phone) and 1280 px.
- [ ] Keyboard only: you can reach and use every button and form; the focus ring is visible.
- [ ] Money always shows as ₹1,234.00; dates in India time.
- [ ] Error messages say what went wrong and what to do; no raw codes reach customers.
- [ ] Customers see plain status names; staff see the full detail.
