# Domain modules

One folder per module, each with the same layout. Modules talk to each other only
through their exported services — never by querying another module's tables.

```
modules/<name>/
  <name>.module.ts       Nest module wiring
  <name>.controller.ts   HTTP routes (customer: /me/*, staff: /admin/*)
  <name>.service.ts      use cases; runs one DB transaction per command
  domain/                pure rules (no I/O), unit-tested
  <name>.test.ts
```

| Module | Backlog items | Owns |
| --- | --- | --- |
| auth | BL-02 | dev sign-in, JWT, roles → permissions, ownership guard |
| orders | BL-03, BL-14 | orders, order items, status history, cancellation |
| tracking | BL-04 | shipments, tracking events, courier webhook, simulator |
| returns | BL-05, BL-07 | eligibility, quantity ledger, returns, review |
| pickups | BL-09, BL-16 | courier port (Shiprocket + simulator), pickups |
| warehouse | BL-10 | receipts, inspections |
| refunds | BL-11, BL-12, BL-15 | refund calc, payment ledger, Razorpay, reconciler |
| notifications | BL-08 | email templates, Mailpit/SMTP sender |
| audit | BL-17 | audit log writer and search |
