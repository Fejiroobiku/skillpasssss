# Changelog

## Changes after the defence panel feedback (27 November 2026)

- **Assessment fees for assessors.** Each credential that becomes valid pays the assessor a fee set by the administrator (₦3,000 in the demo data). A sponsor pays it from a budget; when no sponsor has budget left, the artisan pays before confirming. The money is held until the credential is valid and refunded (or returned to the sponsor) if it is revoked. New: `backend/database/migrations/007_assessment_fees.sql`, `backend/src/lib/assessmentFees.js`, `backend/src/routes/assessmentFees.js`, `backend/tests/fees.test.js` (7 tests).
- **Simpler confirmation for artisans.** A numbered step guide in English and Pidgin on the confirmation page; the fee is explained in one sentence and the confirm button waits until it is settled.
- **Assessor and administrator screens.** Fee summary and payout account on the assessor dashboard; assessment fee setting and sponsor budgets on the administrator settings page. Assessors can now save a payout account.
- **Diagrams.** New ERD (all 36 tables, four parts) and class diagrams (three parts) in draw.io, generated from `schema.sql` and the code: `docs/diagrams/`.
- **README.** Code map showing which route, business-rule file and screen implement each feature.
- Backend tests: 173 passing (97.4% line coverage).

## Updates to the current app (17 November 2026)

Made after facilitator feedback on the submitted version (commit 247ebe3). The submitted version is unchanged in the
history; these commits come after it.

- **Job matching:** each weight must now be a number from 0 to 1, so a match score can never leave 0 to 100
  (weights of -0.2 and 1.2 used to give 110). Equal scores are broken by skills held, then distance. New tests cover
  invalid settings, the boundaries, 2,000 random settings and realistic Lagos jobs.
- **Provider failures:** `backend/tests/providers.test.js` runs the app on PostgreSQL with Termii, Brevo and Paystack
  switched on and makes each one unreachable or refuse, checking both the message the user sees and the database.
- **Security fix found by those tests:** when the email provider failed, "forgot password" gave an error for real
  accounts and the normal answer for unknown emails, revealing which emails had accounts. It now gives the same
  answer and logs the failure.
- **Versioned test runs:** `npm run test:record` saves each full run with its commit, Node, OS and PostgreSQL versions,
  results per file and coverage, in `backend/test-results/`.
- **Real-device testing:** `docs/evidence/device-tests.md` is the sheet for results from physical phones and other
  browsers.
