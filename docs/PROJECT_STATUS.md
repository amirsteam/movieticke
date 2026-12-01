# Project Status

**Updated:** 2026-12-01, after Milestone 11 of [IMPLEMENTATION_PLAN.md](./IMPLEMENTATION_PLAN.md).

All twelve milestones (0–11) are implemented. Each is on its own branch, stacked on the previous one (`milestone-0-tooling` … `milestone-11-production`). The test suite has 500+ tests (unit and integration, on an in-memory MongoDB replica set) and runs on Node 24 and 26.

## Done

| Area | State |
| --- | --- |
| Tooling | Jest + supertest + mongodb-memory-server, ESLint, CI (lint, production audit, tests on Node 24/26, Docker smoke test) |
| Data layer | atomic seat locking (all-or-nothing, race-tested), consistent counters, no TTL deletes, indexes declared once |
| Auth | typed access/refresh tokens, hashed rotating sessions, email verification, password reset, rate limits, admin user management with audit log |
| Catalogue | movies (search, lifecycle, slugs), cinemas (geo search, manager scope), halls (layouts) |
| Shows | race-safe scheduling with overlap checks, Nepal-day listings and showtimes, seat maps |
| Bookings | seat holds, pending bookings, cancellations with a refund policy, show-cancel cascade, QR tickets, check-in |
| Payments | Khalti and eSewa gateways, mock gateway, server-to-server verification, exactly-once confirmation, late-payment handling, manual refunds |
| Operations | background jobs, pino logging with request ids, OpenAPI spec + Swagger UI, health checks, Docker image and compose stack, seed data, load test |

## Known limitations and follow-ups

- **eSewa is not verified against eSewa's own documentation.** The developer site couldn't be read when it was built, so it follows consistent third-party guides, ships with no built-in URLs or keys, and stays disabled until `ESEWA_*` is configured. Verify the form/status URLs, field names and the signature example, and run the sandbox flow before going live. Khalti follows its official docs.
- **Gateway refunds are manual.** No refund API is wired (Khalti's refund page doesn't state the HTTP method; eSewa's wasn't readable), so refunds wait for an admin (`PATCH /admin/refunds/:paymentId`).
- **Seat-lock throughput.** Correct under heavy contention, but each lock request hydrates the whole show document; see [LOAD_TEST.md](./LOAD_TEST.md) for the profile and the recommended lean read path. Run several API processes in production.
- **Docker stack verified by CI only.** The `docker compose` stack was written without Docker available locally; the CI job builds and smoke-tests it.
- **Bookings created before Milestone 10** have no `movie`/`cinema`/`confirmedAt` and are left out of reports (a one-off backfill from `show` would fix that if such data exists).
- **Existing databases** need `npm run db:sync-indexes` once (old booking TTL, changed text indexes, new report indexes).
- Out of scope (see the plan): a frontend, promocodes, SMS, seat-gap rules, multi-region deployment.
