# Orders & Returns: final steps

The five steps to finish the project, in order. Status as of 16 December 2026.

| # | Step | Status | Document |
| --- | --- | --- | --- |
| 1 | Testing and NFR | Tests done. NFR partly checked. | [TEST-AND-NFR-REPORT.md](TEST-AND-NFR-REPORT.md) |
| 2 | Deployment | Not deployed yet. Hosting choice needed. | [DEPLOYMENT.md](DEPLOYMENT.md) |
| 3 | Documents | Ready, see the list below. | this page |
| 4 | Handover | Draft ready. Fill in after deployment. | [HANDOVER.md](HANDOVER.md) |
| 5 | Closure call | Agenda ready, see below. | this page |

## 1. Testing and NFR

- [x] Automated tests pass (187 API, 21 web)
- [x] Type check clean
- [ ] Browser tests re-run against the deployed site
- [ ] One real Razorpay test payment and refund completed
- [ ] Client does their own test round (UAT) with [TEST-CHECKLIST.md](TEST-CHECKLIST.md)
- [ ] NFR gaps agreed with the client (speed test, backups, monitoring)

## 2. Deployment

- [ ] Choose hosting
- [ ] Put the code in a private Git repository
- [ ] Deploy and open the live URL
- [ ] Run the go-live checklist in [DEPLOYMENT.md](DEPLOYMENT.md)
- [ ] Demo on the live URL

## 3. Documents

| Document | For | What it covers |
| --- | --- | --- |
| [README.md](../README.md) | Developers | Set-up, run, tests, how it works |
| [DEMO-GUIDE.md](DEMO-GUIDE.md) | Presenter | Features and demo flow |
| [TEST-CHECKLIST.md](TEST-CHECKLIST.md) | Testers | Every case to check by hand |
| [TEST-AND-NFR-REPORT.md](TEST-AND-NFR-REPORT.md) | Client | What was tested and the result |
| [DEPLOYMENT.md](DEPLOYMENT.md) | Developers | Hosting options, settings, go-live |
| [HANDOVER.md](HANDOVER.md) | Client | What they receive and what is left |

## 4. Handover

- [ ] Give the client access to the code repository
- [ ] Give the client the hosting, database, Razorpay and email logins
- [ ] Change every demo password and secret
- [ ] Walk the client's team through running and deploying it
- [ ] Agree the support period

## 5. Closure call

About 45 minutes.

1. **Demo on the live URL** (15 min): follow [DEMO-GUIDE.md](DEMO-GUIDE.md).
2. **What was delivered** (5 min): the feature list.
3. **Test results** (5 min): [TEST-AND-NFR-REPORT.md](TEST-AND-NFR-REPORT.md).
4. **What is not included** (5 min): the open items in [HANDOVER.md](HANDOVER.md).
5. **Handover** (5 min): code, logins, documents.
6. **Support and next phase** (5 min): support period, how to report a problem, what to build next.
7. **Sign-off** (5 min): client confirms acceptance in writing (an email is enough).

After the call, send a short email with: live URL, list of documents, open items, support terms, and the acceptance request.
