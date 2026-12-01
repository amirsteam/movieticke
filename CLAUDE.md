# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

Backend API for a Nepali cinema ticket booking system (Express + Mongoose, CommonJS JavaScript, Node >= 24; `.nvmrc` pins 26, the current LTS). Backend only; there is no frontend in this repo. Domain details that matter: NPR currency, Nepali phone format `(98|97)XXXXXXXX`, bilingual `en`/`ne` fields, eSewa/Khalti payment gateways, Nepal Film Censor Board ratings.

The implementation roadmap is [docs/IMPLEMENTATION_PLAN.md](docs/IMPLEMENTATION_PLAN.md); all milestones (0–11) are done, and each has a "notes for later milestones" paragraph with decisions and follow-ups. Current state and known limitations: [docs/PROJECT_STATUS.md](docs/PROJECT_STATUS.md).

## Commands

```bash
npm install
cp .env.example .env     # NODE_ENV, PORT, MONGODB_URI, JWT_SECRET, JWT_REFRESH_SECRET, TICKET_SECRET (all three different) are required; config throws on startup without them
npm run dev              # node --watch src/server.js (needs a reachable MongoDB)
npm start                # node src/server.js

npm test                 # Jest, all tests (no MongoDB or .env needed)
npm test -- tests/integration/auth.test.js            # one test file
npm test -- tests/integration/auth.test.js -t "logout" # tests whose name matches (substring/regex)
npm run test:watch
npm run test:coverage    # report in coverage/
npm run lint             # ESLint 8, config in .eslintrc.json
npm run lint:fix
npm run db:sync-indexes  # make a real DB's indexes match the schemas; DROPS undeclared ones. Run after index changes
npm run seed             # demo data (admin@cinema.local etc., password Password123); -- --reset to start over
npm run loadtest:seats   # seat-lock race over HTTP + DB checks; --report docs/LOAD_TEST.md rewrites the report
docker compose up --build   # MongoDB replica set + seed + API on :5000 (Docker not needed for tests)
```

There is no build step; the app is plain CommonJS and runs from `src/`. CI (`.github/workflows/ci.yml`) runs `npm ci`, lint, `npm audit --omit=dev --audit-level=high` and test on Node 24 and 26, then a job that runs `docker compose up --wait` and smoke-tests the seeded API.

Smoke check once running: `GET /health/ready` and `GET /api/v1`; Swagger UI at `/api-docs` (not in production). The OpenAPI spec is `docs/openapi.yaml`: **add every new route to it** (`tests/integration/openapi.test.js` fails on undocumented or stale routes and validates the document). API docs per module: [docs/AUTH_API.md](docs/AUTH_API.md) (auth, admin, error shape, tokens, rate limits, mail config) , [docs/MOVIES_API.md](docs/MOVIES_API.md), [docs/CINEMAS_API.md](docs/CINEMAS_API.md), [docs/SHOWS_API.md](docs/SHOWS_API.md), [docs/BOOKINGS_API.md](docs/BOOKINGS_API.md), [docs/PAYMENTS_API.md](docs/PAYMENTS_API.md) and [docs/ADMIN_API.md](docs/ADMIN_API.md) (dashboards, sales reports, door lists, lookup).

### Tests

- `jest.config.js` → `tests/setup/globalSetup.js` starts one single-node `MongoMemoryReplSet` per run (transactions work; the mongod binary is downloaded on first use). `tests/setup/env.js` sets `NODE_ENV=test` and the env vars `src/config` needs before anything loads. `tests/setup/db.js` connects mongoose to a per-worker database and empties every collection after each test.
- Integration tests use `request(createApp())` from supertest. Never start `server.js` in tests.
- `tests/helpers`: `createUser({ role, password, ...fields })` inserts a user directly (low-cost bcrypt hash, skips the save hook; password defaults to `DEFAULT_PASSWORD`), `authHeader(user)` signs a real access token, `registerPayload()`, `expectError(res, status)` (asserts status and the `{ success: false, message }` body), `mail` (`clear()`, `sentTo(email)`, `linkToken(email, 'verify-email'|'reset-password')`, reading MailService's in-memory test outbox), and `createShow({ seatCount, seatLabels, ...fields })` (an open show with seats A1..An and random movie/cinema/hall ids), `createMovie(fields)` (an active Nepali drama, now showing), `createCinema({ coordinates: [lng, lat], location, ...fields })` and `createHall(cinemaId, { rows, columns, layoutOptions, ...fields })`.
- Known bugs can be pinned with `test.failing` tests that describe the correct behaviour, with a comment naming the milestone that fixes them. When a fix lands, Jest reports that test as failing; change it to a plain `test`. None are open after Milestone 2.
- Rate limiters are skipped under `NODE_ENV=test`.
- `tests/unit/` has pure tests (time, pricing, gateways with `global.fetch` mocked); `tests/integration/` everything else. `tests/helpers/routes.js` lists the app's registered routes.
- Model tests live in `tests/integration/models/`. `indexes.test.js` fails if an index key pattern is declared twice or `syncIndexes()` errors, and `tests/setup/db.js` fails a test file whose index build errors.

## Architecture

Request flow for every feature, one file per layer:

```text
routes/<feature>.routes.js     → mounts validator + auth middleware + controller fn; registered in routes/index.js
validators/<feature>.validator.js → Joi schemas wrapped with validate(schema, 'body'|'query'|'params')
controllers/<Feature>Controller.js → thin; each handler wrapped in asyncHandler, replies via utils/response.js
services/<Feature>Service.js   → business rules; exported as a singleton instance (module.exports = new XService())
repositories/<Feature>Repository.js → extends BaseRepository; exported as a singleton instance
models/<Name>.model.js         → Mongoose schema with statics/methods/hooks; all re-exported from models/index.js
```

`AuthController` / `AuthService` / `UserRepository` / `auth.validator.js` are the reference implementation to copy; `AdminUserController` / `AdminUserService` / `admin.validator.js` show the admin pattern (request context, audit logging, safety guards).

Cross-cutting pieces:

- **Errors**: throw the `AppError` subclasses from `utils/errors.js` (`NotFoundError`, `ConflictError`, `ValidationError`, ...). `middlewares/errorHandler.js` maps Mongoose `CastError` (400) / `ValidationError` (422 with `errors`) / duplicate key (409), JWT errors (401) and http-errors with a 4xx status such as body-parser's malformed JSON (400) or 413 to operational errors; anything else is a generic 500 (development shows the real message). The body is `{ success: false, message, errors?, requestId }` in every env; development adds `stack`.
- **Responses**: success bodies are `{ success, message, data }` (`sendSuccess`, `sendCreated`); lists use `sendPaginatedResponse`, which gives `{ success, message, data: [...], pagination }`.
- **Validation**: `validate()` runs with `stripUnknown: true` and replaces `req[property]` with the sanitized value, so fields missing from the Joi schema never reach the service. Public registration only allows `role: 'customer'` this way. Validate ids with `validateObjectId()`, or `validateObjectIds('cinemaId', 'hallId')` on routes with several params (`validate()` replaces `req.params`, so a schema naming one param strips the others), and every query param (with bounds) too. The app uses Express's `'simple'` query parser, so `?a[$ne]=x` can never become a query operator; don't switch it back to `'extended'`.
- **Auth**: `middlewares/auth.js` provides `protect` (Bearer access token → `req.user`, rejects refresh tokens, inactive/locked users and tokens issued before a password change), `restrictTo(...roles)`, `optionalAuth`, `isOwnerOrAdmin`, `canManageCinema` (a `cinema_manager` may only manage a cinema whose `manager` is them; reads `req.params.cinemaId` or `req.params.id`, so validate the id first), `authRateLimit` (failed attempts) and `emailRateLimit`. Roles: `customer`, `admin`, `cinema_manager`. Tokens (`utils/jwt.js`): access and refresh use different secrets and carry `type` and a unique `jti`; use `verifyAccessToken`/`verifyRefreshToken`, never `jwt.verify` directly. Sessions are `User.refreshTokens[]` entries holding only the SHA-256 `tokenHash` (select: false, stripped from JSON), capped per user and rotated atomically through `UserRepository.addSession/rotateSession`. One-time links (email verification, password reset) store only a hash plus expiry on the user. Email goes through `services/MailService.js`.
- **Audit log**: privileged actions call `AuditService.record(context, action, target, changes)` after succeeding, where `context = { actor: req.user, ip, userAgent }`. Add new actions to `AuditLog.AUDIT_ACTIONS`.
- **Config**: read env only through `src/config/index.js` (every variable is documented in `.env.example`). It validates required vars and secret/CORS combinations on load unless `NODE_ENV=test`.
- **Logging**: use `utils/logger.js` (pino) or `req.log`, never `console.*` in `src/` (scripts may print). `middlewares/requestLogger.js` (pino-http) gives every request an id (`X-Request-Id`, also `requestId` on error bodies). Add any new secret-bearing field name to `REDACT` in the logger. Logging is silent in tests.
- **Request hardening** (`app.js`): `'simple'` query parser, `middlewares/rejectOperators.js` (400 for `$`-prefixed or dotted keys in body/query/params), helmet, CORS from config (credentials need explicit origins), `trust proxy` from `TRUST_PROXY`, 1 MB body limit, global rate limit on `/api`.
- **Health**: `/health/live` (process) and `/health/ready` (Mongo ping, 503 when down), outside `/api` and its rate limit.
- **App vs server**: `app.js` exports `createApp()` with no DB or listen side effects (use it with supertest). It requires `models/index.js` so every model is registered before any `populate()`. `server.js` connects Mongo, then listens, starts jobs when `JOBS_ENABLED=true`, and owns graceful shutdown (SIGINT/SIGTERM: stop accepting, wait for jobs, close Mongo). The production image is the `Dockerfile` (non-root, tini, healthcheck).

### Model behaviour that is easy to trip over

- **Soft delete** (`models/plugins/softDelete.js`, on User, Movie, Cinema, Hall, Show): find* queries (including `findByIdAndUpdate`/`findOneAndUpdate`) and `countDocuments` add `isActive: { $ne: false }`; Hall also adds `isMaintenance: false`. Bypass with the query option `{ includeInactive: true }`, e.g. `Model.findById(id).setOptions({ includeInactive: true })`; every `BaseRepository` read, count, `paginate` and `updateById` accepts `{ includeInactive: true }` and passes it to both the find and the count. `updateOne`/`updateMany`/`aggregate` are NOT filtered.
- **`BaseRepository.findById` throws `NotFoundError`** instead of returning null. `findOne` returns null.
- **User secrets are hidden**: `password`, `refreshTokens` and the one-time token fields are `select: false` and also removed by `toJSON`, so they never reach a response even when selected.
- **Show seat state is embedded**: `Show.seats[]` holds `{ seatLabel, row, number, type, priceMultiplier, status: available|locked|booked, lockedBy, lockedAt, lockExpiry, bookedBy }` (position/type/multiplier are a snapshot of the hall seat taken by `ShowService` at scheduling; price = `show.priceForSeat(seat)`), plus the counters `availableSeats`/`lockedSeats`/`bookedSeats`. Lifecycle: `lockSeats` → `confirmBooking`, or `releaseSeats` / expiry (`releaseExpiredLocks`, static `cleanupExpiredLocks`). Each method is ONE conditional update whose filter states the precondition for every seat (all-or-nothing), with an aggregation-pipeline update that rewrites `seats[]` via `$map` and then recomputes the counters, `isHousefull` and the occupancy `status` from `seats[]` (`recountStages` in the model). Never change seats with `$inc`/`arrayFilters`; reuse those helpers. Results are objects (`{ success, locked|confirmed, unavailable }`, `{ released }`), and invalid selections throw `ValidationError`. Lock duration is 10 minutes, matching `Booking.expiresAt`. `lockSeats` only succeeds while the show is active, `open_for_booking`/`selling_fast` (`Show.BOOKABLE_STATUSES`) and not started; seats already locked by the same user count as lockable, so re-locking extends. The methods don't refresh the in-memory document. On `save()`, a `pre('validate')` hook recomputes the same fields when `seats` changed. Occupancy only moves `status` among `open_for_booking`/`selling_fast` (80% booked)/`sold_out`; `scheduled`, `completed` and `cancelled` are left alone.
- **Nepal time**: store UTC; use `utils/time.js` for Nepal calendar days. `Show.date` is the Nepal day of `startTime` encoded as UTC midnight (`nepalCalendarDate`); `?date=YYYY-MM-DD` query params are Nepal days.
- **Transactions**: show scheduling uses `session.withTransaction` and bumps `Hall.scheduleVersion` so concurrent schedulers conflict (avoids write skew). MongoDB must be a replica set (the test harness already is). Pass `session` to every query inside a transaction.
- **Hall is the seat template**: `Hall.seatLayout.seats[]` holds the layout and seat types with `priceMultiplier`, and `Hall.generateSeatLayout(rows, columns, { seatType, rowTypes, typeMultipliers, aisles })` builds layouts. `ShowService.buildShow` copies the hall's active seats into `Show.seats[]` at scheduling. `HallService` refuses seat changes while an upcoming show has locked or booked seats.
- **Booking denormalizes** `showDetails` (movie title, cinema, hall, time) and per-seat prices at creation, so a booking stays a fixed receipt. Money is computed only by `PricingService.quote` (paisa inside, NPR out). A partial unique index allows one `pending` booking per user and show, and a pending booking always matches seats its user holds; `BookingService.expireBooking` expires one and releases its seats (idempotent). Statuses: `pending → confirmed → completed`, with `pending → expired`, `confirmed → cancelled → refunded` and `no_show` as side exits.
- **Cancellations and refunds**: `BookingService.cancelConfirmedBooking` (transaction: booking → cancelled, `Show.releaseBookedSeats`) then `PaymentService.refund` (gateway refund, else pending for `PATCH /admin/refunds/:paymentId` via `completeRefund`). Policy in `config.booking.refundPolicy`. `ShowService.onShowCancelled` cascades at 100%. Booking has no status-changing instance methods; always go through these services.
- **Tickets**: `TicketService` signs `{ typ: 'ticket', b, s }` with `TICKET_SECRET` (never the auth secrets) and renders it as a QR PNG data URL; check-in is a conditional update (`checkedIn != true`), so double scans are 409.
- **Reports** (`ReportService`): sales = bookings by `confirmedAt` (Nepal days via `$dateToString` with `timezone: NEPAL_TZ`), money summed in paisa, refunds subtracted once processed. Bookings store `movie`/`cinema`/`confirmedAt` so pipelines `$match` on indexes (`confirmedAt_1`, `cinema_1_confirmedAt_1`); manager scope = `Cinema.find({ manager })`. CSV via `utils/csv.js` (RFC 4180 + formula-injection guard).
- **Background jobs** (`src/jobs/`): one module per job built with `defineJob(name, fn)` (in-process overlap guard, one-line log, `run()` returns counts; tests call `run()` directly). `scheduler.js` (node-cron, Nepal time, schedules in `config.jobs.schedules`) is started by `server.js` only when `JOBS_ENABLED=true` (one instance) and stopped on shutdown. Jobs reuse the services (`BookingService.expireBooking`, `PaymentService.settle`, `Show.cleanupExpiredLocks`) so behaviour matches the API. See the table in `docs/DATABASE_DESIGN.md`.
- **Payments** (`services/payments/*`, `PaymentService`): gateways implement `initiate/parseCallback/lookup/refund` and normalize to `success|pending|failed|cancelled|refunded`. Settlement always calls `lookup` (redirect params only identify the payment) and checks the amount; confirmation is one transaction guarded by a conditional `status != success` update, so it is idempotent. Late or mismatched payments set `Payment.requiresRefund`. eSewa is disabled unless `ESEWA_*` is configured and is not yet verified against eSewa's docs; tests use `MockGateway` (`gateways.mock.setOutcome`; lookup is `pending` until an outcome is set) and mock `global.fetch` for the real gateways.
- **Generated IDs** (`Booking.bookingNumber` `BKG-YYYYMMDD-XXXXXX`, `Payment.transactionId` `TXN-YYYYMMDD-XXXXXXXXXX`) are set in `pre('validate')` hooks via `utils/identifiers.js` (crypto random, UTC date), unless supplied.
- **Booking expiry is a status change**: `expiresAt` is the payment deadline of a pending booking. There is no TTL index; the expiry job (Milestone 8) sets `status: 'expired'` and releases seats.
- **Cinema `location.coordinates`** is an optional GeoJSON Point (`[lng, lat]`, range-validated) with no default, backed by the single 2dsphere index on `location.coordinates`.
- **Indexes are declared once**: either `unique`/`index` on the field or `schema.index()`, never both (`indexes.test.js` enforces it). After changing an index's keys or options, existing databases need `npm run db:sync-indexes`.
- **Text indexes and `language`**: MongoDB reads a document field named `language` as its text-search language. Any text index on a model with a `language` field (Movie, and Show if one is ever added) must set `language_override` to an unused field, as Movie's does.
- **Slugs**: `utils/slug.js` `slugify()`; services make them unique with a numeric suffix via `utils/uniqueSlug.js` `withUniqueSlug()` (retries on a duplicate-key race) and keep them stable on edits unless `regenerateSlug` is sent. Models only add an id-suffixed fallback slug.
- **Geo search**: Cinema has one 2dsphere index on `location.coordinates` (GeoJSON Point, optional). Use `CinemaRepository.findNear` (`$geoNear` aggregation, soft-delete filter applied by hand), not `$near`, when results must be paginated.
- **Hall** computes `capacity` (active seats) and missing seat labels in `pre('validate')`; seat labels must be unique. Halls under maintenance are hidden by the soft-delete plugin, so management reads pass `includeInactive`.

The design rationale and the full flows are in [docs/DATABASE_DESIGN.md](docs/DATABASE_DESIGN.md), [docs/BOOKING_FLOW.md](docs/BOOKING_FLOW.md) (planned booking/payment endpoints and state transitions) and [docs/SCHEMA_QUICK_REFERENCE.md](docs/SCHEMA_QUICK_REFERENCE.md). [docs/PROJECT_STATUS.md](docs/PROJECT_STATUS.md) is the current status. Load test results and the lock-path profile are in [docs/LOAD_TEST.md](docs/LOAD_TEST.md).

## Known defects and limitations

The model defects (Milestone 1: seat locking, generated IDs, the booking TTL, duplicate indexes, email regex, Booking virtuals, Cinema coordinates) are fixed and covered by `tests/integration/models/`. A database created before Milestone 1 still has the booking TTL index until `npm run db:sync-indexes` runs. The auth and admin defects (Milestone 2) are fixed and covered by `tests/integration/auth.test.js`, `auth-email.test.js`, `admin.test.js` and `errors.test.js`. Open items (eSewa not verified against its own docs, manual gateway refunds, lock-path hydration cost) are in [docs/PROJECT_STATUS.md](docs/PROJECT_STATUS.md#known-limitations-and-follow-ups).
