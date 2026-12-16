# Deployment

Status: not deployed yet. This page lists the options, what must be set, and the go-live checks.

## What has to run

| Part | What it is |
| --- | --- |
| Web | The website. Static files plus a forwarder for `/api`. |
| API | The back end. |
| Worker | Background jobs: emails, refunds, courier updates. Must always be running. |
| Database | Postgres 18. |
| File storage | A folder for return photos. |
| Email | Any SMTP provider. |

The project already has a Docker set-up for all of these ([docker-compose.yml](../docker-compose.yml)). It has not been run yet, because Docker is not installed on the development laptop.

## Hosting options

| Option | Cost | Good for | Limits |
| --- | --- | --- | --- |
| A. Temporary link from the laptop | Free | A demo today | Works only while the laptop is on. The link changes each time. |
| B. Free cloud hosting (for example Render) | Free | A demo link that stays up | Sleeps when idle, so the first visit takes about a minute. Free database is time-limited. Needs a GitHub account. |
| C. One small cloud server with Docker | About ₹500 to ₹1,000 a month | Client testing and a first production | Someone must look after the server. |
| D. Managed cloud (separate services, managed database) | Higher | Production with many users | More set-up. |

Recommended: **B for the demo, C for client testing and the first production release.**

## Demo deployment on Render (option B)

One free web service runs the site, the API and the worker together. One free Postgres database holds the data. Files: [render.yaml](../render.yaml) and [deploy/render/Dockerfile](../deploy/render/Dockerfile).

1. Push the code to a private GitHub repository.
2. In Render: **New → Blueprint**, connect GitHub, pick the repository.
3. When asked, paste `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET` from the local `.env` file.
4. Click **Apply**. The first build takes several minutes.
5. Open the service URL. The starter products and demo accounts are loaded on the first start.

Limits of the free plan:

- The site sleeps after 15 minutes without visitors. The next visit takes about a minute. Open it a few minutes before a demo.
- The free database is deleted 30 days after it is created.
- Emails are not sent: the free plan blocks the usual email ports.
- Uploaded return photos are lost on every restart.
- Every push to the `main` branch deploys again.

## Environments

| Environment | Purpose | Payments | Email |
| --- | --- | --- | --- |
| Demo | Show the client | Razorpay test keys | Test inbox |
| UAT | Client tests | Razorpay test keys | Real email to testers |
| Production | Real customers | Razorpay live keys | Real email |

## Settings for a deployed site

Set these on the host, never in the code. Full list in [.env.example](../.env.example).

| Setting | Value |
| --- | --- |
| `NODE_ENV` | `production` |
| `DATABASE_URL` | The hosted database address |
| `JWT_SECRET` | A new random string, 32 characters or more |
| `APP_URL` | The live web address (used in email links) |
| `CORS_ORIGIN` | The live web address |
| `PAYMENT_PROVIDER`, `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` | `razorpay` and the keys |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM` | The email provider's details |
| `SIMULATOR_WEBHOOK_SECRET` | A new random string |
| `UPLOAD_DIR` | A folder that survives restarts |

## Release steps

1. Run tests and type check.
2. Build the API and web.
3. Run database migrations (`pnpm db:migrate`). They only add; they do not delete data.
4. Start API, worker and web.
5. Open `/api/v1/health`, then sign in and place one test order.

Rollback: start the previous build again. Take a database backup before every release.

## Go-live checklist

- [ ] Site opens on HTTPS
- [ ] New `JWT_SECRET`, not the development one
- [ ] Database is not open to the internet and does not use the default password
- [ ] Demo accounts removed or passwords changed. The sign-in page currently shows the demo accounts.
- [ ] Never run `pnpm db:seed -- --reset` on a live database. It deletes all data.
- [ ] Worker is running (place an order and check the email arrives)
- [ ] Email test inbox (Mailpit) is not public
- [ ] One test payment and one refund completed
- [ ] Database backup set up
- [ ] Health check monitored

## Known work before production

- The Docker set-up is written for a local machine. It needs a production version: HTTPS, a private database, real email settings.
- Razorpay payment confirmation relies on the customer returning to the site. A Razorpay webhook should be added.
- Unpaid online orders hold stock until cancelled.
- Return photos are stored on the server disk. Use cloud storage for production.
