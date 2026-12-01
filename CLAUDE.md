# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

Backend API for a Nepali cinema ticket booking system (Express + Mongoose, CommonJS JavaScript, Node >= 24; `.nvmrc` pins 26, the current LTS). Backend only; there is no frontend in this repo. Domain details that matter: NPR currency, Nepali phone format `(98|97)XXXXXXXX`, bilingual `en`/`ne` fields, eSewa/Khalti payment gateways, Nepal Film Censor Board ratings.

The implementation roadmap, with one ready-to-run prompt per milestone, is in [docs/IMPLEMENTATION_PLAN.md](docs/IMPLEMENTATION_PLAN.md). Check it before starting feature work, and tick off milestones there when they are done.

## Commands

```bash
npm install
cp .env.example .env     # NODE_ENV, PORT, MONGODB_URI, JWT_SECRET are required; config throws on startup without them
npm run dev              # node --watch src/server.js (needs a reachable MongoDB)
npm start                # node src/server.js

npm test                 # Jest, all tests (no MongoDB or .env needed)
npm test -- tests/integration/auth.test.js            # one test file
npm test -- tests/integration/auth.test.js -t "logout" # tests whose name matches (substring/regex)
npm run test:watch
npm run test:coverage    # report in coverage/
npm run lint             # ESLint 8, config in .eslintrc.json
npm run lint:fix
```

There is no build step; the app is plain CommonJS and runs from `src/`. CI (`.github/workflows/ci.yml`) runs `npm ci`, lint and test on Node 24 and 26 (the supported LTS lines).

Smoke check once running: `GET /health` and `GET /api/v1`. Example curl flows for auth are in [docs/AUTH_API.md](docs/AUTH_API.md).

### Tests

- `jest.config.js` → `tests/setup/globalSetup.js` starts one single-node `MongoMemoryReplSet` per run (transactions work; the mongod binary is downloaded on first use). `tests/setup/env.js` sets `NODE_ENV=test` and the env vars `src/config` needs before anything loads. `tests/setup/db.js` connects mongoose to a per-worker database and empties every collection after each test.
- Integration tests use `request(createApp())` from supertest. Never start `server.js` in tests.
- `tests/helpers`: `createUser({ role, password, ...fields })` inserts a user directly (low-cost bcrypt hash, skips the save hook; password defaults to `DEFAULT_PASSWORD`), `authHeader(user)` signs a real access token, `registerPayload()`, `expectError(res, status)` (the one place that knows the error body shape), and `resetAuthRateLimit()` (the login limiter is module-level and counts failed attempts across tests).
- Known bugs are covered by `test.failing` tests that describe the correct behaviour, with a comment naming the milestone that fixes them. When a fix lands, Jest reports that test as failing; change it to a plain `test`.
- Mongoose prints "Duplicate schema index" warnings during tests until Milestone 1 (scope item 7) is done.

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

`AuthController` / `AuthService` / `UserRepository` / `auth.validator.js` are the reference implementation to copy. `admin.routes.js` currently calls `UserRepository` directly from inline handlers; new code should go through a service.

Cross-cutting pieces:

- **Errors**: throw the `AppError` subclasses from `utils/errors.js` (`NotFoundError`, `ConflictError`, `ValidationError`, ...). `middlewares/errorHandler.js` returns full error + stack when `NODE_ENV=development`. In any other env, it maps Mongoose `CastError`/`ValidationError`/duplicate-key and JWT errors to `AppError`s, and anything without `isOperational` becomes a generic 500.
- **Responses**: success bodies are `{ success, message, data }` (`sendSuccess`, `sendCreated`, `sendPaginatedResponse`). Error bodies use a different shape, `{ status, message, errors? }`.
- **Validation**: `validate()` runs with `stripUnknown: true` and replaces `req[property]` with the sanitized value, so fields missing from the Joi schema never reach the service. Public registration only allows `role: 'customer'` this way.
- **Auth**: `middlewares/auth.js` provides `protect` (Bearer JWT → `req.user`, rejects inactive/locked users and tokens issued before a password change), `restrictTo(...roles)`, `optionalAuth`, `isOwnerOrAdmin`, `canManageCinema` (a `cinema_manager` may only manage a cinema whose `manager` is them), and `authRateLimit`. Roles: `customer`, `admin`, `cinema_manager`. Refresh tokens are stored on the user document (`refreshTokens[]`) and rotated on refresh.
- **Config**: read env only through `src/config/index.js`. It validates required vars on load unless `NODE_ENV=test`.
- **App vs server**: `app.js` exports `createApp()` with no DB or listen side effects (use it with supertest). It requires `models/index.js` so every model is registered before any `populate()`. `server.js` connects Mongo, then listens and owns graceful shutdown (SIGINT/SIGTERM).

### Model behaviour that is easy to trip over

- **Soft-delete query hooks**: User, Movie, Cinema, Hall and Show each have a `pre(/^find/)` hook that adds `isActive: { $ne: false }`. Hall's hook also adds `isMaintenance: false`. The hooks also apply to `findByIdAndUpdate`/`findOneAndUpdate`. To touch inactive documents, pass the query option `{ includeInactive: true }`, e.g. `Model.findById(id).setOptions({ includeInactive: true })`. `countDocuments` does not go through the hook.
- **`BaseRepository.findById` throws `NotFoundError`** instead of returning null. `findOne` returns null.
- **Show seat state is embedded**: `Show.seats[]` holds `{ seatLabel, status: available|locked|booked, lockedBy, lockExpiry, bookedBy }`, plus the counters `availableSeats`/`lockedSeats`/`bookedSeats`. The seat lifecycle is `lockSeats` → `confirmBooking` (or `releaseSeats` / expiry), done through atomic `updateOne` with `arrayFilters`. Any change here must keep the seat statuses and the counters consistent in the same update. Lock duration is 10 minutes, matching `Booking.expiresAt`. The `pre('save')` hook that sets `status` (`selling_fast`/`sold_out`) from the counters does not run on `updateOne`, so the atomic seat updates leave `status` stale.
- **Hall is the seat template**: `Hall.seats[]` holds the layout and seat types with `priceMultiplier`, and `Hall.generateSeatLayout()` builds layouts. Nothing copies a hall's active seats into `Show.seats[]` yet; show creation (a service) has to do it.
- **Booking denormalizes** `showDetails` (movie title, cinema, hall, time) and per-seat prices at creation, so a booking stays a fixed receipt. Statuses: `pending → confirmed → completed`, with `pending → expired`, `confirmed → cancelled → refunded` and `no_show` as side exits.
- **Generated IDs** (`Booking.bookingNumber` `BKG-YYYYMMDD-XXXXXX`, `Payment.transactionId` `TXN-...`) are set in `pre('save')` hooks.

The design rationale and the full flows are in [docs/DATABASE_DESIGN.md](docs/DATABASE_DESIGN.md), [docs/BOOKING_FLOW.md](docs/BOOKING_FLOW.md) (planned booking/payment endpoints and state transitions) and [docs/SCHEMA_QUICK_REFERENCE.md](docs/SCHEMA_QUICK_REFERENCE.md). [docs/PROJECT_STATUS.md](docs/PROJECT_STATUS.md) overstates what is finished; trust the code and the implementation plan over it.

## Known defects

A whole-repo review found real bugs in the existing models and auth code: non-atomic seat locking, refresh tokens accepted as access tokens, the soft-delete hook blocking account reactivation, required IDs generated after validation, a TTL index that deletes bookings, and route ordering. They are listed with fixes in Milestones 1–2 of [docs/IMPLEMENTATION_PLAN.md](docs/IMPLEMENTATION_PLAN.md). Don't build booking or payment features on top of `Show.lockSeats`, `Booking`, or `Payment` until those milestones are done. The auth and user-model defects are reproduced by `test.failing` tests in `tests/integration/auth.test.js`.
