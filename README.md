# Nepali Cinema Booking System: Backend API

REST API for booking cinema tickets in Nepal: movies, cinemas and halls, shows with live seat maps, seat holds, bookings, payments through Khalti and eSewa, cancellations and refunds, QR tickets with check-in, and reports for admins and cinema managers. Amounts are in NPR, days follow Nepal time (UTC+05:45), and phone numbers use the Nepali `98/97XXXXXXXX` format.

Node.js (CommonJS) + Express + MongoDB (Mongoose). Backend only; there is no frontend in this repository.

## Quick start

### With Docker

```bash
docker compose up --build
```

This starts MongoDB (as a single-node replica set), seeds demo data, and runs the API on <http://localhost:5000>, with:

- API docs (Swagger UI) at <http://localhost:5000/api-docs>
- readiness at <http://localhost:5000/health/ready>

Seed logins (password `Password123`):

| Role | Email |
| --- | --- |
| admin | `admin@cinema.local` |
| cinema manager (Kathmandu) | `manager.kathmandu@cinema.local` |
| cinema manager (Pokhara) | `manager.pokhara@cinema.local` |
| customer | `customer@cinema.local` |

Payments use the mock gateway, so `POST /api/v1/payments/verify` completes a payment. Emails are written to the API log.

### Without Docker

Requirements: Node.js 24 or newer (26 LTS recommended, see `.nvmrc`), and MongoDB 6+ running **as a replica set** (transactions are used). MongoDB Atlas is one; locally, start `mongod --replSet rs0` once and run `rs.initiate()`.

```bash
npm install
cp .env.example .env    # set MONGODB_URI and three different secrets: JWT_SECRET, JWT_REFRESH_SECRET, TICKET_SECRET
npm run seed            # optional demo data (same logins as above)
npm run dev             # node --watch src/server.js
```

## Scripts

```bash
npm run dev               # development server with reload
npm start                 # production server
npm test                  # Jest: unit + integration tests on an in-memory MongoDB replica set (no setup)
npm test -- tests/integration/bookings.test.js -t "race"   # one file / matching tests
npm run test:coverage
npm run lint              # ESLint
npm run seed              # demo data (-- --reset to start over; refuses in production)
npm run db:sync-indexes   # make a real database's indexes match the schemas (after deploys that change indexes)
npm run loadtest:seats    # seat-lock race test with database checks (see docs/LOAD_TEST.md)
```

## What it does

| Area | Highlights | Docs |
| --- | --- | --- |
| Auth | access + rotating refresh tokens (hashed sessions), email verification, password reset, rate limits | [AUTH_API.md](docs/AUTH_API.md) |
| Admin | user management with safety rules, audit log, refunds, dashboard, sales reports (CSV), lookup | [AUTH_API.md](docs/AUTH_API.md), [ADMIN_API.md](docs/ADMIN_API.md) |
| Movies | catalogue, filters, text search, status lifecycle, slugs | [MOVIES_API.md](docs/MOVIES_API.md) |
| Cinemas and halls | geo search, manager scope, seat layouts | [CINEMAS_API.md](docs/CINEMAS_API.md) |
| Shows | race-safe scheduling, Nepal-day listings, showtimes, seat maps | [SHOWS_API.md](docs/SHOWS_API.md) |
| Bookings | atomic all-or-nothing seat holds, pending bookings, cancellations with a refund policy, QR tickets, check-in | [BOOKINGS_API.md](docs/BOOKINGS_API.md) |
| Payments | Khalti (KPG-2), eSewa (ePay v2), mock; server-to-server verification; exactly-once confirmation | [PAYMENTS_API.md](docs/PAYMENTS_API.md) |
| Background jobs | lock and booking expiry, payment reconciliation, show completion, movie status | [DATABASE_DESIGN.md](docs/DATABASE_DESIGN.md#-maintenance-jobs-cron) |

The full OpenAPI 3 description is [docs/openapi.yaml](docs/openapi.yaml), served at `/api-docs` outside production.

## Architecture

```text
routes → Joi validators → controllers → services (business rules) → repositories → Mongoose models
```

- `src/app.js` builds the Express app (no I/O), and `src/server.js` connects MongoDB, listens, runs the background jobs when `JOBS_ENABLED=true` (on one instance only), and shuts down gracefully.
- Seat state lives inside each show document and changes only through single atomic, conditional updates, which keep the counters consistent. Payments confirm a booking in one MongoDB transaction.
- Logs are JSON (pino) with a request id on every line and in error responses (`X-Request-Id`), and secrets are redacted. The health endpoints are `/health/live` and `/health/ready`.

[CLAUDE.md](CLAUDE.md) is the developer guide: conventions, model behaviour that is easy to trip over, and testing. Database design: [DATABASE_DESIGN.md](docs/DATABASE_DESIGN.md), [SCHEMA_QUICK_REFERENCE.md](docs/SCHEMA_QUICK_REFERENCE.md), [BOOKING_FLOW.md](docs/BOOKING_FLOW.md). Status and known limitations: [PROJECT_STATUS.md](docs/PROJECT_STATUS.md).

## Configuration

Everything is configured through environment variables; [.env.example](.env.example) lists them all with defaults and comments. Required: `NODE_ENV`, `PORT`, `MONGODB_URI`, `JWT_SECRET`, `JWT_REFRESH_SECRET`, `TICKET_SECRET` (all three secrets different). For production, also set:

- `CORS_ORIGIN` (an explicit list if `CORS_CREDENTIALS=true`) and `TRUST_PROXY` behind a load balancer;
- `MAIL_TRANSPORT=smtp` with `SMTP_*`, and `CLIENT_URL`;
- `PAYMENT_MODE=live`, `API_PUBLIC_URL`, and the Khalti key and/or all `ESEWA_*` settings (eSewa must be checked against eSewa's docs first; see [PAYMENTS_API.md](docs/PAYMENTS_API.md#gateways-and-their-status));
- `JOBS_ENABLED=true` on exactly one instance.

## Deployment

The `Dockerfile` builds a production image: multi-stage, production dependencies only, non-root `node` user, `tini` as PID 1, healthcheck on `/health/live`. Run it against a MongoDB replica set. After a deploy that changes indexes, run `node scripts/sync-indexes.js` once. CI (`.github/workflows/ci.yml`) runs lint, a production dependency audit and the tests on Node 24 and 26, then builds the Docker stack and smoke-tests it.
