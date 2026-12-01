# Implementation Plan — Nepali Cinema Booking Backend

This plan takes the repo from its current state (scaffold, 7 models, auth module) to a complete booking API, in 12 milestones. Each milestone has a goal, its scope, a definition of done, and a **prompt** you can paste into a fresh Claude Code session to implement it.

## How to use this plan

1. Do the milestones in order. Each one assumes the earlier ones are merged, and the dependencies are listed.
2. Start a new Claude Code session for each milestone and paste its prompt. Each prompt is self-contained and points Claude at `CLAUDE.md` and the relevant docs.
3. Review the diff, run the checks yourself, then commit (one branch or PR per milestone is a good default).
4. Tick the milestone in the tracker below and update `CLAUDE.md` if commands or architecture changed. Each prompt asks Claude to do this as well.
5. If a milestone is too big for one session, split it at the numbered scope items and run the prompt again with "continue from scope item N".

## Status tracker

| # | Milestone | Depends on | Status |
| --- | --- | --- | --- |
| 0 | Tooling and test harness | — | ☑ |
| 1 | Data-layer correctness fixes | 0 | ☑ |
| 2 | Auth hardening and completion | 0 | ☑ |
| 3 | Movies module | 1, 2 | ☑ |
| 4 | Cinemas and halls module | 1, 2 | ☑ |
| 5 | Shows and seat map | 3, 4 | ☑ |
| 6 | Seat locking and booking creation | 5 | ☑ |
| 7 | Payments (eSewa, Khalti) and confirmation | 6 | ☑ (eSewa needs sandbox verification) |
| 8 | Background jobs | 6, 7 | ☑ |
| 9 | Cancellation, refunds, check-in, tickets | 7 | ☑ |
| 10 | Admin and cinema-manager reporting | 3–9 | ☑ |
| 11 | Production readiness | all | ☑ |

Milestones 1 and 2 can run in parallel, and so can 3 and 4.

## Conventions every milestone follows

These are repeated in the prompts so each session has them:

- Use the layering in `CLAUDE.md`: route → Joi validator → controller (asyncHandler) → service singleton → repository singleton (extends `BaseRepository`) → model. Copy the patterns from the auth module.
- Throw `AppError` subclasses. Never send error responses from controllers.
- Every new endpoint gets supertest integration tests (happy path, validation failure, auth/role failure, not-found). Every service rule with branching gets a unit or integration test.
- Use `{ includeInactive: true }` when you deliberately need soft-deleted documents.
- Keep `docs/` in sync: add the endpoints of each module to an API doc in the style of `docs/AUTH_API.md`.

---

## Milestone 0 — Tooling and test harness

**Goal:** `npm test` and `npm run lint` work, and there is a pattern for integration tests against a real (in-memory) MongoDB.

#### Scope

1. Add devDependencies: `jest`, `supertest`, `mongodb-memory-server` (use `MongoMemoryReplSet` so Milestone 7 can use transactions), `eslint-config-prettier` (optional).
2. Add an ESLint config (flat `eslint.config.js` if moving to ESLint 9, or `.eslintrc.json` for the pinned ESLint 8) for Node/CommonJS + Jest. Fix the lint script glob so it works on Windows (`eslint "src/**/*.js" "tests/**/*.js"`).
3. Scripts: `test`, `test:watch`, `test:coverage`, `lint`, `lint:fix`. Remove the TypeScript leftovers (`src/index.ts`, `tsconfig.json`, the `build` script, the `typescript` devDependency, `"main": "dist/server.js"` → `src/server.js`), unless you decide to migrate to TS. If so, that becomes its own milestone.
4. `tests/setup/` with a global setup/teardown that starts the replica set, sets `NODE_ENV=test` and the env vars `config` needs, and clears collections between tests. Add a `tests/helpers/` module for creating users and getting tokens (`createUser({ role })`, `authHeader(user)`).
5. Port the curl flows in `docs/AUTH_API.md` into `tests/integration/auth.test.js` so the harness is proven on existing code. Tests that expose known bugs (refresh token as access token, reactivation) should be written as `test.failing` or skipped with a reference to Milestones 1–2.
6. Remove the duplicate `SIGINT` handler in `config/database.js` (`server.js` owns shutdown).
7. Add `.github/workflows/ci.yml` running lint + test on Node 18/20. (Since moved to Node 24/26, the supported LTS lines.)

**Done when:** `npm run lint` passes, `npm test` passes, CI is green, and the Commands section of `CLAUDE.md` is updated.

#### Prompt

```text
Implement Milestone 0 ("Tooling and test harness") from docs/IMPLEMENTATION_PLAN.md. Read CLAUDE.md first.

Goal: make `npm test` and `npm run lint` work, with an integration-test pattern against an in-memory MongoDB replica set.

Do all of the following:
1. Add jest, supertest and mongodb-memory-server as devDependencies. Use MongoMemoryReplSet (single node), because later milestones need multi-document transactions.
2. Add an ESLint config suited to Node CommonJS + Jest that matches the installed ESLint major version. Fix the lint script glob so it works on Windows.
3. Add the scripts test, test:watch, test:coverage, lint:fix. Remove the unused TypeScript scaffolding (src/index.ts, tsconfig.json, the build script, the typescript devDependency) and point "main" at src/server.js.
4. Create tests/setup (global setup/teardown, NODE_ENV=test, the env vars that src/config needs, collection cleanup between tests) and tests/helpers (createUser({ role }), authHeader(user) using the real token utilities). Use createApp() from src/app.js with supertest; never start server.js in tests.
5. Write tests/integration/auth.test.js covering register, login, refresh, me, update profile, change password, logout, logout-all and the admin user routes. Where the current behaviour is a known bug listed in Milestones 1-2 of the plan, write the test for the correct behaviour and mark it test.failing with a comment naming the milestone.
6. Remove the extra SIGINT handler in src/config/database.js; server.js owns graceful shutdown.
7. Add .github/workflows/ci.yml running npm ci, lint and test on Node 18 and 20.

Then run npm run lint and npm test until both pass, update the Commands section of CLAUDE.md (remove the "tooling gaps" note, and document how to run a single test file and a single test by name), and tick Milestone 0 in docs/IMPLEMENTATION_PLAN.md. Stop and summarize; do not commit.
```

---

## Milestone 1 — Data-layer correctness fixes

**Goal:** the models that booking depends on are correct under concurrency and actually save.

#### Scope (each item is a confirmed defect)

1. **`Show.lockSeats` is not atomic.** The filter matches if *any* requested seat is available, the `arrayFilters` don't check `status`, and the counters move by `seatLabels.length` regardless. Rewrite it so the update only matches when *every* requested seat is available, or a lock has expired. Use one `$elemMatch` per label inside `$all`, or a `$nor` against non-available matches. Put the status/expiry condition in the arrayFilter as well, and return success only when all seats were locked. Validate that the labels exist and are unique.
2. **`Show.releaseExpiredLocks`** builds its arrayFilters from the in-memory document and can release a seat that has just been locked again. It also doesn't update counters. Do it in one atomic update conditioned on `lockExpiry < now`.
3. **`Show.cleanupExpiredLocks`** (static) frees seats without fixing `lockedSeats`/`availableSeats`. Do it per show, using the number of seats actually released. An aggregation-pipeline update that recomputes the counters from `seats[]` is the most robust option.
4. **`Show.confirmBooking` and `releaseSeats`:** check that they only touch seats locked by the given user (and not expired, for confirm), and keep the counters right. Recompute `status`/`isHousefull` in the same pipeline update, since the `pre('save')` status hook doesn't run on `updateOne`.
5. **`Booking.bookingNumber` and `Payment.transactionId`** are `required` but generated in `pre('save')`, which runs after validation. Move generation to `pre('validate')` or a schema `default` function.
6. **Booking TTL index** on `expiresAt` deletes bookings outright, including late-paid and already-expired ones. Remove the TTL. Expiry is a status change done by the job in Milestone 8.
7. **Duplicate index definitions** (`unique: true`/`index: true` on the field *and* `schema.index()`): User email/phone, Movie/Cinema slug, Booking bookingNumber and expiresAt, Payment transactionId. Keep one definition each. Add a test that runs `Model.syncIndexes()`/`ensureIndexes` with no warnings. (User's duplicate `email`/`phone` definitions currently make `createIndex` fail, which is why `tests/setup/db.js` waits for `Model.init()` with `Promise.allSettled`; switch it to `Promise.all` once this is fixed.)
8. **User email regex** rejects valid addresses (plus addressing, TLDs longer than 3 letters). Remove the custom `match` and rely on Joi plus a lenient check.
9. **`Booking.isCancellable` virtual** dereferences `showDetails.showTime` without a null check, so `toJSON` throws.
10. **Cinema `location.coordinates`** defaults to `{ type: 'Point', coordinates: [] }`, which breaks the 2dsphere index. Make the whole `coordinates` object optional with no default, or require valid `[lng, lat]`.

**Done when:** each item has a regression test, including a concurrency test that fires N parallel `lockSeats` calls for overlapping seats and asserts exactly one winner per seat and correct counters. All tests pass.

**Done (notes for later milestones):** seat methods now return objects (`lockSeats` → `{ success, locked, unavailable, lockExpiry }`, `confirmBooking` → `{ success, confirmed, unavailable }`, `releaseSeats`/`releaseExpiredLocks` → `{ released }`, `Show.cleanupExpiredLocks` → `{ showsUpdated }`) and throw `ValidationError` for bad selections. `confirmBooking` works on inactive shows (the customer has paid); `lockSeats` does not. Existing databases must run `npm run db:sync-indexes` once to drop the old TTL index.

#### Prompt

```text
Implement Milestone 1 ("Data-layer correctness fixes") from docs/IMPLEMENTATION_PLAN.md. Read CLAUDE.md and the "Show" and "Booking" sections of docs/DATABASE_DESIGN.md and docs/BOOKING_FLOW.md first.

Fix all 10 scope items listed under Milestone 1, in src/models/Show.model.js, Booking.model.js, Payment.model.js, User.model.js and Cinema.model.js. For each item, write a failing test first in tests/integration/models/, then fix the code.

Hard requirements for the Show seat methods:
- lockSeats(seatLabels, userId, minutes) succeeds only if EVERY requested seat is available, or locked with an expired lockExpiry. It is all-or-nothing in a single atomic update, the counters change by exactly the number of seats locked, and it returns a clear result ({ success, unavailable: [...] } or similar) so the service can report which seats were taken.
- releaseSeats only releases seats locked by that user. confirmBooking only converts seats locked by that user whose lock has not expired, and sets bookedBy.
- Expired-lock cleanup (instance and static) is atomic and keeps availableSeats/lockedSeats/bookedSeats consistent with seats[]. Prefer an aggregation-pipeline update that recomputes the counters and status/isHousefull from seats[].
- Add a concurrency test: create a show with 10 seats and fire 20 parallel lockSeats calls from different users over overlapping seat sets. Assert that no seat is locked twice, the counters match a recount of seats[], and every caller got either full success or a failure with seats unchanged.

Remove the Booking TTL index (expiry becomes a status change done by a job in Milestone 8) and the duplicate index definitions. Update docs/DATABASE_DESIGN.md and docs/SCHEMA_QUICK_REFERENCE.md where they describe the TTL or the old behaviour. Remove any test.failing markers that now pass. Run lint and tests until green, tick Milestone 1 in the plan, and update the "Known defects" and model sections of CLAUDE.md. Stop and summarize; do not commit.
```

---

## Milestone 2 — Auth hardening and completion

**Goal:** auth is safe to build on, and the placeholder endpoints work.

#### Scope

1. **Token types.** Access and refresh tokens share the secret and payload, so a refresh token passes `protect`. Add a `type` claim (`access`/`refresh`), and ideally a separate `JWT_REFRESH_SECRET`. Check the type in `protect`, `optionalAuth` and `AuthService.refreshToken`.
2. **Refresh expiry parsing.** `parseInt(config.jwt.refreshTokenExpiry.replace('d', ''))` breaks for `12h`/`30m`. Derive the expiry from the signed token's `exp` instead. Store refresh tokens hashed (SHA-256), not raw, and cap the number of sessions per user. Give every token a unique `jti`: today two tokens for the same user issued in the same second are identical, so rotation re-issues the same refresh token and the "old" one keeps working. Hide `refreshTokens` from serialized users (`select: false` or a `toJSON` transform); login, `/auth/me` and the admin user routes currently return them, and an admin can exchange a listed token to act as that user.
3. ~~**`canManageCinema`** uses `NotFoundError` without importing it.~~ Fixed in Milestone 0 (ESLint `no-undef` caught it).
4. **Soft-delete hook vs admin.** `UserRepository.activateAccount`, admin user lookups and `paginate` with `isActive=false` can't see inactive users. Pass `includeInactive`, and make `count` consistent with `find`.
5. **Admin routes.** Register `GET /users/search` before `/users/:id`. Escape regex input in `UserRepository.search`. Add `validateObjectId` and pagination validation (today `page=-1` is a 500, a negative `limit` gives negative `totalPages`, and `limit` has no upper bound). Move the inline handlers into an `AdminUserService` + controller. Add admin endpoints to create `admin`/`cinema_manager` users and change roles.
6. **Error handler.** Body-parser errors (bad JSON, 413) become 500 in production. Treat errors with `expose`/4xx `status` as operational. Unify the error body with the success shape (`{ success: false, message, errors? }`) and update the docs.
7. **Email verification and password reset.** Generate random tokens, store only their hash and expiry on the user, and send email through a `MailService` interface with a console/dev transport and a nodemailer SMTP transport chosen by config. Add `resend-verification`. Reset invalidates all sessions. Responses must not reveal whether an email exists.
8. Tighten `authRateLimit` so it applies to forgot/reset/refresh too, and is disabled under `NODE_ENV=test`.
9. **Admin safety and audit trail** (from the admin audit, all confirmed by tests):
   - An admin can deactivate themselves or the last active admin, which leaves no way back in short of editing the database. Forbid self-deactivation, and refuse to deactivate or demote the last active admin (check and update atomically).
   - Query values reach Mongo unchecked: `GET /admin/users?role[$ne]=customer` is passed through as an operator. Validate `role`/`isActive` with Joi `valid(...)`. As a backstop, use Express's `'simple'` query parser so URL query strings can never produce nested objects. (Not `mongoose.set('sanitizeFilter', true)`: it wraps every `$` key in every filter, including the app's own `$ne`/`$in`/`$elemMatch` queries.)
   - Deactivation leaves `refreshTokens` in place, so reactivating a user revives their old sessions. Clear them on deactivate.
   - Admin actions leave no record. Add an `AuditLog` model (actor, action, target, changes, ip, at), written by `AdminUserService` for deactivate/activate/create/role change, and an admin endpoint to list it. Later milestones (refunds, cancellations) write to the same log.
   - The dashboard counts a missing `isActive` as inactive while the soft-delete hook treats it as active. Use `{ $ne: ['$isActive', false] }` in `getStatistics`.

**Done when:** all auth tests pass with no `test.failing` left, and `docs/AUTH_API.md` reflects the new endpoints and error shape.

**Done (notes for later milestones):** `JWT_REFRESH_SECRET` is now required (different from `JWT_SECRET`), so every environment's `.env` needs it; existing refresh tokens (old format) stop working and users log in again. Lists use `sendPaginatedResponse` (`data` is the array, `pagination` is top-level). The soft-delete filter now also applies to `countDocuments` (`models/plugins/softDelete.js`). Through the API the last-admin guard only triggers on races, since the acting admin always remains. The dashboard is still users-only and not zero-filled per role (Milestone 10). Refresh-token reuse detection (revoking all sessions when a consumed token is replayed) is not implemented, because concurrent refreshes from two tabs would log the user out; revisit with a grace window if needed.

#### Prompt

```text
Implement Milestone 2 ("Auth hardening and completion") from docs/IMPLEMENTATION_PLAN.md. Read CLAUDE.md and docs/AUTH_API.md first.

Fix and implement all 9 scope items under Milestone 2. Key requirements:
- Access and refresh JWTs carry a `type` claim, and refresh tokens use a separate secret (JWT_REFRESH_SECRET; add it to config validation and .env.example). protect/optionalAuth accept only access tokens, and refresh accepts only refresh tokens. Add tests proving a refresh token is rejected by GET /auth/me.
- Refresh token expiry comes from the token's own exp claim. Store refresh tokens hashed (sha256), and cap active sessions per user (e.g. 5, oldest evicted). Every token gets a unique jti so a rotated refresh token can never be reused, and refreshTokens are never included in user JSON.
- Make admin user management work on inactive users (includeInactive) and make paginate's count consistent with find. Move the inline handlers in routes/admin.routes.js into services/AdminUserService.js + controllers/AdminUserController.js. Put /users/search before /users/:id, escape the regex input, and validate ids and pagination with Joi. Add POST /admin/users (create admin or cinema_manager) and PATCH /admin/users/:id/role.
- errorHandler: treat errors with err.expose or a 4xx status/statusCode (body-parser) as operational with their own status. Change the error body to { success: false, message, errors? } in all environments (dev adds stack). Update docs/AUTH_API.md and any tests that assert the old shape.
- Email verification and password reset: crypto-random tokens, store only a sha256 hash plus an expiry on the user, send through a new MailService with a console transport (dev/test) and a nodemailer SMTP transport (config-selected). Add POST /auth/resend-verification. Password reset logs out all sessions. forgot-password returns the same response whether or not the email exists.
- Apply a strict rate limit to login, forgot-password, reset-password and refresh-token, skipped when NODE_ENV=test.
- Admin safety (scope item 9): no self-deactivation, never deactivate or demote the last active admin, Joi-validate role/isActive filters and set Express's 'simple' query parser, clear refresh tokens on deactivate, record every admin user action in a new AuditLog model with GET /admin/audit-logs, and count a missing isActive as active in the dashboard statistics.

Write integration tests for every behaviour above and remove all remaining test.failing markers. Run lint and tests until green, update docs/AUTH_API.md and CLAUDE.md (auth and error-shape notes), and tick Milestone 2. Stop and summarize; do not commit.
```

---

## Milestone 3 — Movies module

**Goal:** public movie browsing and admin movie management.

#### Scope

1. `MovieRepository`, `MovieService`, `MovieController`, `movie.validator.js`, `movie.routes.js` mounted at `/movies`.
2. Public: `GET /movies` (filters: status, genre, language, rating; text search `q`; sort by releaseDate/popularity/rating; pagination), `GET /movies/featured`, `GET /movies/now-showing`, `GET /movies/coming-soon`, `GET /movies/:idOrSlug`.
3. Admin: `POST /movies`, `PATCH /movies/:id`, `DELETE /movies/:id` (soft delete via `isActive=false`), `PATCH /movies/:id/status`.
4. Slug generation with collision handling (`title-2`), and keep the slug unchanged on title edits unless explicitly requested.
5. Poster/trailer as URLs only (uploads come in Milestone 11 if wanted).
6. Status transitions validated (`coming_soon → now_showing → ended`). Block deleting a movie that has future shows (check through `Show` once Milestone 5 exists; leave a TODO-free guard that queries the Show model now).

**Done when:** endpoint tests pass for each role and filter, and `docs/MOVIES_API.md` exists.

**Done (notes for later milestones):** the Movie text index had a latent bug: MongoDB treats a document field named `language` as the text-search language, so every movie in Nepali, Hindi, ... failed to insert once the index existed. The index now sets `language_override` to an unused field and `default_language: 'none'`; existing databases must run `npm run db:sync-indexes`. Transitions also allow `ended → archived`; archived movies are hidden from `GET /movies` by default. Movie admin actions are audited (`movie.*`). A `coming_soon` movie only becomes `now_showing` when it is saved after its release date: Milestone 8 should add a daily job that promotes released movies. `tests/helpers` has `createMovie()`.

#### Prompt

```text
Implement Milestone 3 ("Movies module") from docs/IMPLEMENTATION_PLAN.md. Read CLAUDE.md and src/models/Movie.model.js first, and copy the structure of the auth module (validator → controller → service → repository).

Build the movie repository, service, controller, Joi validators and routes (mounted at /movies in src/routes/index.js) with these endpoints:
- Public: GET /movies (filters status, genre, language, censor rating, text search q using the model's text index, sort by releaseDate|popularity|rating, paginated with sendPaginatedResponse), GET /movies/featured, GET /movies/now-showing, GET /movies/coming-soon, GET /movies/:idOrSlug (accepts an ObjectId or a slug).
- Admin only: POST /movies, PATCH /movies/:id, DELETE /movies/:id (soft delete), PATCH /movies/:id/status with validated transitions coming_soon → now_showing → ended.
Generate slugs from the English title, de-duplicated with a numeric suffix. Deleting or ending a movie that has future active shows must fail with ConflictError (query the Show model directly).
Register the specific paths (/featured, /now-showing, /coming-soon) before /:idOrSlug.

Write integration tests covering the filters, pagination, slug collisions, role checks (customer gets 403 on admin routes) and status transition rules. Add docs/MOVIES_API.md in the style of docs/AUTH_API.md and add the module to the endpoint list in src/app.js. Run lint and tests until green and tick Milestone 3. Stop and summarize; do not commit.
```

---

## Milestone 4 — Cinemas and halls module

**Goal:** admins and cinema managers can set up venues and seat layouts.

#### Scope

1. Cinema CRUD at `/cinemas`. Public list with filters: city, province, facilities, `near=lng,lat&radius=` (2dsphere), text search. Detail by id or slug, with active halls populated.
2. Admin creates cinemas and assigns a `manager` (must be a `cinema_manager` user). An admin or the assigned manager (`canManageCinema`) can update. Only an admin can deactivate.
3. Halls nested at `/cinemas/:cinemaId/halls`: create (layout from `Hall.generateSeatLayout` parameters *or* an explicit seat array), update metadata, update seat types/`isActive` per seat, set maintenance on/off, deactivate. `hallNumber` is unique per cinema.
4. Layout changes are rejected while the hall has future shows with booked or locked seats (shows copy the layout, so this is a warning only for shows with no bookings).
5. `GET /cinemas/:id/halls/:hallId/layout` returns rows × columns with seat types for the UI.
6. `canManageCinema` must read the cinema id from `:cinemaId` or `:id`.

**Done when:** endpoint tests cover the manager-scope rules (a manager of cinema A gets 403 on cinema B) and geo search, and `docs/CINEMAS_API.md` exists.

**Done (notes for later milestones):** geo search uses a `$geoNear` aggregation (`$near` cannot be counted or combined with `$text`), so `q` and `near` are mutually exclusive. Hall `capacity`/`seatLabel` were computed in `pre('save')` after validation (same bug class as Milestone 1 item 5); they are now computed in `pre('validate')`, and seat labels are validated unique per hall. `validate()` replaces `req.params`, so routes with two ids use `validateObjectIds('cinemaId', 'hallId')`. The cinema text index now uses `default_language: 'none'` (run `npm run db:sync-indexes` on existing databases). Managers cannot change `manager` or `isFeatured`; only admins delete cinemas. Cinema and hall deletes are refused while upcoming shows exist. Maintenance does not cancel scheduled shows; Milestone 5 must refuse to schedule shows in halls under maintenance or inactive. Slug uniqueness is shared in `utils/uniqueSlug.js`. `tests/helpers` has `createCinema()` and `createHall()`.

#### Prompt

```text
Implement Milestone 4 ("Cinemas and halls module") from docs/IMPLEMENTATION_PLAN.md. Read CLAUDE.md, src/models/Cinema.model.js, src/models/Hall.model.js and the canManageCinema middleware first.

Build the cinema and hall modules (repositories, services, controllers, Joi validators, routes):
- /cinemas: public list (filters city, province, facilities, text q, and near=lng,lat with a radius in km using the 2dsphere index), GET /cinemas/:idOrSlug with active halls. POST is admin only and may assign a manager, who must be an existing user with role cinema_manager. PATCH is admin or assigned manager (canManageCinema). DELETE (soft) is admin only.
- /cinemas/:cinemaId/halls: list, get, create (either generate the layout from rows/columns/seat-type parameters via Hall.generateSeatLayout, or accept an explicit seats array; validate unique seat labels), update metadata, PATCH seats (type, priceMultiplier, isActive per seat label), toggle maintenance, soft delete. Admin or assigned manager. hallNumber is unique per cinema (409 on conflict).
- GET /cinemas/:cinemaId/halls/:hallId/layout returns a grid (rows × columns) with seat label, type and active flag, for seat-map rendering.
Make canManageCinema resolve the cinema from req.params.cinemaId or req.params.id. Reject seat-layout changes with ConflictError when the hall has future shows with locked or booked seats.

Tests: manager scope (a manager of cinema A gets 403 on cinema B and its halls), geo search ordering, layout generation, hallNumber uniqueness, the maintenance flag hiding the hall from default queries. Add docs/CINEMAS_API.md. Run lint and tests until green and tick Milestone 4. Stop and summarize; do not commit.
```

---

## Milestone 5 — Shows and seat map

**Goal:** schedule shows and give clients a live seat map.

#### Scope

1. `POST /shows` (admin or manager of that cinema): takes movie, hall, startTime, showType, language, base price (per seat type, or base × hall multiplier). The service:
   - copies the hall's active seats into `Show.seats[]` (`status: available`) and sets `totalSeats`/`availableSeats`;
   - derives `endTime` from movie duration + a configurable cleaning buffer, and `date` from startTime in the **Asia/Kathmandu** timezone;
   - rejects overlapping shows in the same hall (ConflictError), shows for an inactive or ended movie, halls under maintenance, and start times in the past;
   - checks that `showType` is supported by the hall.
2. `POST /shows/bulk` to schedule one movie across several dates/times in one call (validated together, all or nothing).
3. `GET /shows` filters: movie, cinema, city, date (Nepal-local day), showType. Only future, bookable shows by default. Grouped variant: `GET /movies/:id/showtimes?date=` returning cinemas → halls → times.
4. `GET /shows/:id` and `GET /shows/:id/seats`: the seat map merged with the hall layout (type, price per seat, status). Expired locks appear as available. The caller's own locks are flagged when authenticated (`optionalAuth`).
5. `PATCH /shows/:id` (time/price changes are blocked once any seat is booked), `PATCH /shows/:id/cancel` (marks the show cancelled; triggers booking cancellation/refund in Milestone 9, so emit a domain event or leave a clear service hook).
6. A small `utils/time.js` for Nepal-local date handling (store UTC, compute local dates with `Intl` or `date-fns-tz`).

**Done when:** tests cover overlap detection, seat copy, the timezone date bucket (a show at 00:30 NPT falls on the right local day), and the seat-map merge.

**Done (notes for later milestones):** show seats are a snapshot (row, number, type, priceMultiplier) and shows carry `basePrice`/`pricing`; use `show.priceForSeat(seat)` for booking prices (Milestone 6). `Show.date` is the Nepal calendar day as UTC midnight (`utils/time.js`). Scheduling is a transaction that also bumps `Hall.scheduleVersion`, so concurrent overlapping inserts can't both commit (a plain check-then-insert, even in a transaction, has a write-skew race); **MongoDB must run as a replica set** in every environment from now on. `Show.lockSeats` now also requires the show to be on sale (`open_for_booking`/`selling_fast`) and not started. Time/price changes are refused while any seat is locked or booked, atomically. `ShowService.onShowCancelled(show, context)` is the Milestone 9 hook. `GET /shows` lists only shows on sale (`includeSoldOut` adds sold out). Movie status promotion and show `completed` status are left to Milestone 8 jobs.

#### Prompt

```text
Implement Milestone 5 ("Shows and seat map") from docs/IMPLEMENTATION_PLAN.md. Read CLAUDE.md, src/models/Show.model.js, Hall.model.js, Movie.model.js and phases 1-3 of docs/BOOKING_FLOW.md first.

Build the show module (repository, service, controller, validators, routes at /shows, plus GET /movies/:id/showtimes):
- Creating a show copies the hall's active seats into Show.seats (status available) and sets totalSeats/availableSeats. endTime = startTime + movie duration + a SHOW_CLEANING_BUFFER_MIN config value. `date` is the Asia/Kathmandu local calendar day of startTime. Add src/utils/time.js for Nepal-time helpers (store UTC everywhere).
- Reject with clear errors: overlapping shows in the same hall (compare [startTime, endTime) intervals), a movie that is inactive or ended, a hall that is inactive or under maintenance, a past start time, and a showType the hall does not support. Admin, or a cinema_manager of the hall's cinema, only.
- POST /shows/bulk schedules many start times for one movie and hall, validated together, all or nothing (use a transaction).
- GET /shows with filters movie, cinema, city, date (Nepal-local), showType; defaults to future bookable shows; paginated. GET /movies/:id/showtimes?date= returns the shows grouped by cinema then hall.
- GET /shows/:id/seats returns the seat map merged with the hall layout: label, row, column, type, price, and status, where expired locks count as available. With optionalAuth, flag the seats locked by the current user.
- PATCH /shows/:id blocks time or price changes once any seat is booked. PATCH /shows/:id/cancel sets the show cancelled and calls a ShowService.onShowCancelled(show) hook that Milestone 9 will implement (for now it just logs).

Tests: overlap rules (back-to-back shows allowed, overlap rejected), the seat copy and counters, the Nepal-time date bucket (startTime 2026-03-01T18:45Z is 2026-03-02 00:30 NPT), seat-map pricing and lock display, and the permission checks. Add docs/SHOWS_API.md. Run lint and tests until green and tick Milestone 5. Stop and summarize; do not commit.
```

---

## Milestone 6 — Seat locking and booking creation

**Goal:** a customer can hold seats and create a pending booking. This is the core concurrency path.

#### Scope

1. `POST /bookings/lock-seats` `{ showId, seatLabels[] }`: validates the max seats per booking (config, e.g. 10), that the show is bookable and starts more than N minutes from now, and that the labels exist and are active. Calls the fixed `Show.lockSeats`, and returns 409 with the unavailable labels if any were taken. Re-locking your own seats extends the lock. Optionally enforce "no single-seat gaps".
2. `DELETE /bookings/lock-seats` releases your own locks.
3. `POST /bookings` `{ showId, seatLabels[] }`: the seats must currently be locked by the user. Snapshots per-seat prices (hall multiplier × show price), fees and taxes (config: convenience fee, VAT 13%), and `showDetails`. Creates a `pending` booking whose `expiresAt` equals the lock expiry. One pending booking per user per show (repeat calls return the existing one).
4. `GET /bookings/me` (upcoming/past/all, paginated) and `GET /bookings/:id` (owner, admin, or manager of that cinema).
5. A `BookingService.expireBooking(booking)` used by the jobs in Milestone 8: status → expired, release the seats.
6. Price calculation lives in one `PricingService` so payments, refunds and reports agree.

**Done when:** an end-to-end test locks → books → lists, and a concurrency test has two users race for the same seat through the HTTP API, with one 201 and one 409.

**Done (notes for later milestones):** `Show.lockSeats` now treats seats already locked by the same user as lockable, so re-locking extends atomically. Invariant: a pending booking always matches the seats its user holds (re-lock same seats → extend booking; different selection or release → `expireBooking`). A partial unique index allows one `pending` booking per user and show (`POST /bookings` is idempotent under races). `PricingService.quote(show, labels, { discount })` computes in paisa; Milestone 7 must charge `booking.pricing.total` and verify the gateway amount against it. Unauthorized readers of a booking get 404. `BookingService.expireBooking(booking)` is the Milestone 8 expiry hook. No-single-seat-gap rule not implemented (optional in scope).

#### Prompt

```text
Implement Milestone 6 ("Seat locking and booking creation") from docs/IMPLEMENTATION_PLAN.md. Read CLAUDE.md, phases 3-5 of docs/BOOKING_FLOW.md, and the Show and Booking models (fixed in Milestone 1) first.

Build the booking module (BookingRepository, BookingService, PricingService, BookingController, validators, routes at /bookings), all customer endpoints behind protect:
- POST /bookings/lock-seats { showId, seatLabels }: enforce MAX_SEATS_PER_BOOKING and BOOKING_CUTOFF_MIN before showtime from config. The labels must exist and be active, and the show must be bookable. Use Show.lockSeats and return 409 with { unavailable: [...] } if any seat is taken. Re-locking seats the user already holds extends the lock. Return the lock expiry.
- DELETE /bookings/lock-seats { showId, seatLabels? } releases the caller's locks.
- POST /bookings { showId, seatLabels }: every seat must be locked by the caller and unexpired. PricingService computes per-seat prices (show price × hall seat-type multiplier), a convenience fee and VAT (13%, configurable), all in NPR with integer paisa or 2-decimal rounding chosen consistently. Snapshot showDetails. Create a pending booking with expiresAt = lock expiry. If a pending booking already exists for this user and show, return it instead of creating a duplicate.
- GET /bookings/me?scope=upcoming|past|all (paginated) and GET /bookings/:id (owner, admin, or the cinema's manager).
- BookingService.expireBooking(booking): idempotently set status expired and release that booking's seats. Milestone 8 jobs will call it.

Tests: the end-to-end lock → book → get flow, pricing totals, lock extension, idempotent POST /bookings, an expired lock blocking booking creation, the permission checks, and an HTTP-level race where two users lock the same seat with Promise.all and get exactly one 200 and one 409. Add docs/BOOKINGS_API.md. Run lint and tests until green and tick Milestone 6. Stop and summarize; do not commit.
```

---

## Milestone 7 — Payments (eSewa, Khalti) and confirmation

**Goal:** a pending booking can be paid and becomes confirmed exactly once.

#### Scope

1. A `PaymentGateway` interface (`initiate(payment, booking)`, `verify(payload)`, `lookup(payment)`, `refund(payment, amount)`) with:
   - `EsewaGateway`: ePay v2. HMAC-SHA256 signature over `total_amount,transaction_uuid,product_code`; the success redirect carries base64 `data` whose signature must be verified; confirm with the transaction status API. Sandbox: product code `EPAYTEST`.
   - `KhaltiGateway`: KPG-2. `POST /epayment/initiate/` returns `pidx` + `payment_url`; confirm with `POST /epayment/lookup/`. Amounts in paisa; `Authorization: Key <secret>`.
   - `MockGateway` for tests and local dev.
   - Endpoints, keys and URLs from config, per gateway. Confirm the current request formats against the official eSewa and Khalti developer docs before coding, and note in the code which doc version was used.
2. `POST /payments/initiate` `{ bookingId, method }`: the booking must be the caller's, `pending` and unexpired. Creates a Payment (`initiated`) and returns the redirect form/URL. If an initiated payment already exists for the booking, reuse it.
3. `GET /payments/esewa/callback`, `GET /payments/khalti/callback` (gateway redirects) and `POST /payments/verify`: always verify server-to-server with the gateway; never trust redirect params alone. Check the amount and the booking match.
4. On success, in **one MongoDB transaction**: Payment → success, Booking → confirmed (with payment ref), `Show.confirmBooking` for the seats, Movie `incrementBookings`. Make the operation idempotent (a repeat callback is a no-op returning the same result).
5. **Late payment** (the booking already expired or the seats were released): mark the payment success but flag `requiresRefund`, and do not confirm. Milestone 9 refunds it.
6. On failure or cancel: Payment → failed/cancelled, release the seats, booking stays pending until expiry or becomes expired immediately.
7. `GET /payments/me` and `GET /payments/:id`.
8. Never log secrets or full gateway payloads with credentials.

**Done when:** tests with `MockGateway` cover success, duplicate callback, amount mismatch, late payment and failure. Unit tests cover eSewa signature generation and verification against a known vector, and the Khalti request mapping.

**Done (notes for later milestones):** Khalti follows the official KPG-2 docs (read 2026-12-01). **eSewa is unverified:** developer.esewa.com.np is client-rendered and could not be read, so the signing scheme follows consistent third-party guides, the unit-test vector is computed (not taken from eSewa's docs), and eSewa stays disabled until all four `ESEWA_*` settings are configured; verify the form/status URLs, field names and the signature example against the official page and the sandbox before enabling it. Gateway refunds are not wired (Khalti's refund page doesn't state the HTTP method): `refund()` throws for live gateways, and Milestone 9 should process `requiresRefund` payments manually or after confirming the APIs. Two concurrent `initiate` calls can create two open payments; only one can confirm the booking, and the other becomes `late` with `requiresRefund`. `Show.confirmBooking` takes `{ session, revenue }`; settlement is `PaymentService.settle(payment)` (Milestone 8 can call it for stale `pending` payments).

#### Prompt

```text
Implement Milestone 7 ("Payments and confirmation") from docs/IMPLEMENTATION_PLAN.md. Read CLAUDE.md, phases 6-7 and the timeout scenarios of docs/BOOKING_FLOW.md, and src/models/Payment.model.js first.

Before writing gateway code, check the current official developer documentation for eSewa ePay v2 and Khalti KPG-2 (initiate, verification or lookup, sandbox endpoints and test credentials). Record the doc URLs and versions in a comment at the top of each gateway file. Do not guess request formats.

Build:
- src/services/payments/PaymentGateway.js (interface: initiate, verify, lookup, refund), EsewaGateway.js (HMAC-SHA256 signature over the signed field names, base64 callback decoding and signature check, status API confirmation), KhaltiGateway.js (initiate → pidx and payment_url, lookup confirmation, amounts in paisa), MockGateway.js (deterministic, used in tests and when PAYMENT_MODE=mock). Config per gateway in src/config (keys, base URLs, success and failure URLs); update .env.example.
- PaymentService + controller + routes at /payments: POST /payments/initiate { bookingId, method } (the caller's own pending, unexpired booking; reuse an existing initiated payment), GET /payments/esewa/callback, GET /payments/khalti/callback, POST /payments/verify, GET /payments/me, GET /payments/:id.
- Verification ALWAYS confirms server-to-server with the gateway and checks that the amount and booking match. On success, run in one mongoose transaction (session): payment success, booking confirmed with the payment ref, Show.confirmBooking for the booking's seats (must accept a session), and movie incrementBookings. Make this idempotent: a second callback for the same payment returns the same result with no side effects.
- Late success (booking expired or seats no longer locked by the user): mark the payment success with requiresRefund=true and leave the booking unconfirmed. Failure or cancel: mark the payment, release the seats, and expire the booking.
- Never log secret keys or raw credentials.

Tests (MockGateway, MongoMemoryReplSet transactions): success path end to end from lock-seats to confirmed booking, duplicate callback idempotency, amount mismatch rejected, late payment flagged, failure releasing seats. Add unit tests for eSewa signature generation and verification using the sample values from eSewa's docs, and for the Khalti payload mapping, with HTTP mocked. Add docs/PAYMENTS_API.md. Run lint and tests until green and tick Milestone 7. Stop and summarize; do not commit.
```

---

## Milestone 8 — Background jobs

**Goal:** the system cleans up after itself without manual work.

#### Scope

1. `src/jobs/` with a small scheduler (`node-cron`), started from `server.js` only when `JOBS_ENABLED=true`, so that with several API instances only one runs jobs. Each job is a plain async function, testable without the scheduler.
2. Jobs (from `docs/PROJECT_STATUS.md` phase 6):
   - release expired seat locks: every minute (`Show.cleanupExpiredLocks`);
   - expire pending bookings past `expiresAt`: every minute (`BookingService.expireBooking`);
   - payment reconciliation: every 10 minutes, look up `initiated`/`pending` payments older than 15 minutes with the gateway and resolve them through the same idempotent confirmation path;
   - mark shows `completed` after `endTime`, and bookings `completed` / `no_show` (not checked in): hourly;
   - move `now_showing` movies to `ended` once they have no future shows and their (new, optional) `endDate` has passed, or, with no `endDate`, after `MOVIE_IDLE_DAYS` without shows: daily.
3. Per-job overlap guard (skip if the previous run is still going), structured logs with counts, and the jobs stop on shutdown.

**Done when:** each job has an integration test that seeds state, runs the function and asserts the result, and the scheduler wiring is covered by a smoke test.

**Done (notes for later milestones):** six jobs (the five planned plus `promoteReleasedMovies`, from the Milestone 3 notes). `MockGateway.lookup` now reports `pending` until an outcome is set (verify in mock mode defaults to success), so reconciliation never confirms abandoned mock payments. The unused `Booking.expirePendingBookings`/`completePastBookings` statics were removed (they didn't release seats). `scheduler.start()` validates every cron expression before scheduling anything (an invalid one used to leak earlier timers). Jobs act as the system and are not written to the audit log. Movies gained an optional `endDate`.

#### Prompt

```text
Implement Milestone 8 ("Background jobs") from docs/IMPLEMENTATION_PLAN.md. Read CLAUDE.md and the "Timeout Scenarios" section of docs/BOOKING_FLOW.md first.

Create src/jobs/ with one module per job, each exporting an async run() that returns counts, plus src/jobs/scheduler.js using node-cron. server.js starts the scheduler only when config JOBS_ENABLED is true, and stops it during graceful shutdown. Each job has an in-process overlap guard and logs a one-line summary.

Jobs:
1. releaseExpiredLocks: every minute, via the atomic Show cleanup from Milestone 1.
2. expirePendingBookings: every minute, calls BookingService.expireBooking for pending bookings past expiresAt.
3. reconcilePayments: every 10 minutes. For initiated or pending payments older than 15 minutes, call gateway.lookup and resolve them through the same idempotent PaymentService confirmation and failure path used by callbacks.
4. completeShowsAndBookings: hourly. Shows past endTime → completed. Confirmed bookings for completed shows → completed if checked in, otherwise no_show.
5. endMovies: daily. Add an optional endDate field to the Movie model. now_showing movies with no future shows → ended when endDate has passed, or, if endDate is unset, when their last show ended more than MOVIE_IDLE_DAYS (config) ago.

Write an integration test per job that seeds data, calls run(), and asserts the state changes and returned counts, including idempotency (a second run changes nothing). Add JOBS_ENABLED and any schedule overrides to config and .env.example, and document the jobs in CLAUDE.md. Run lint and tests until green and tick Milestone 8. Stop and summarize; do not commit.
```

---

## Milestone 9 — Cancellation, refunds, check-in, tickets

**Goal:** the post-booking lifecycle in `docs/BOOKING_FLOW.md` works.

#### Scope

1. `PATCH /bookings/:id/cancel`: customers may cancel until a configurable cutoff (e.g. 2 hours before the show), with a refund policy (full / partial % / none by time window) in config. Releases the seats (booked → available, counters updated), sets `refundStatus` to pending, and creates the refund through `PaymentService.refund`.
2. Refund processing through the gateway interface, with manual fallback: admin `PATCH /admin/refunds/:paymentId` marks processed with a reference. Also handles `requiresRefund` late payments from Milestone 7.
3. `ShowService.onShowCancelled`: cancels all confirmed bookings with a full refund, expires pending ones, and notifies users through `MailService`.
4. Tickets: `GET /bookings/:id/ticket` returns ticket data plus a QR code (`qrcode` package, PNG data URL) encoding a signed, tamper-proof token (HMAC or JWT with a booking id and short claims, not raw data).
5. Check-in: `POST /bookings/check-in` `{ token }` for admin or the cinema's manager or staff. Verifies the signature, checks the booking is for this cinema, is confirmed, is today and within the window, and is not already checked in.
6. Booking confirmation email with the ticket.

**Done when:** tests cover the cancellation windows, refund amounts, show cancellation cascade, a tampered QR token being rejected, and double check-in being rejected.

**Done (notes for later milestones):** `TICKET_SECRET` is a new required env var (must differ from the JWT secrets). Refund percentages apply to the booking total. Live gateways have no wired refund API, so their refunds wait for `PATCH /admin/refunds/:paymentId`; late payments are not refunded automatically (an admin may re-book instead). Cancelling an already-cancelled show re-runs the idempotent cascade. `Show.releaseBookedSeats` frees a booking's seats atomically and lowers `totalBookings`/`revenue`. The Booking model's status-changing instance methods (`confirm`, `cancel`, `expire`, `checkIn`, `complete`) were removed: they bypassed seats and payments. No separate `staff` role exists: check-in is for admins and the cinema's manager.

#### Prompt

```text
Implement Milestone 9 ("Cancellation, refunds, check-in, tickets") from docs/IMPLEMENTATION_PLAN.md. Read CLAUDE.md and the "Post-Booking Flow" section of docs/BOOKING_FLOW.md first.

Build:
- PATCH /bookings/:id/cancel (owner): allowed until CANCELLATION_CUTOFF_HOURS before the show. The refund percentage comes from a config-driven policy table (by hours before the show). Atomically release the booked seats (status and counters), set the booking to cancelled with cancellation details, and create the refund through PaymentService.refund (gateway refund API where supported, else refundStatus pending for manual processing).
- Admin refund handling: GET /admin/refunds?status=pending and PATCH /admin/refunds/:paymentId to mark processed with a reference. This includes the requiresRefund late payments from Milestone 7.
- Implement ShowService.onShowCancelled: cancel every confirmed booking with a 100% refund, expire pending bookings, and email the affected users through MailService.
- GET /bookings/:id/ticket (owner): ticket data plus a QR PNG data URL (qrcode package). The QR payload is a signed token (separate TICKET_SECRET) containing the booking id and show id, never raw personal data.
- POST /bookings/check-in { token } (admin, or the manager of the booking's cinema): verify the signature, check the booking is confirmed, for this cinema, and within a check-in window around the show start, and reject a double check-in with 409.
- Send a booking-confirmed email with ticket details when payment confirmation succeeds.

Tests: each cancellation window and its refund amount, past-cutoff rejection, seat counters after cancellation, the show-cancel cascade, a tampered or expired QR token rejected, a wrong-cinema check-in rejected, and double check-in rejected. Update docs/BOOKINGS_API.md and docs/PAYMENTS_API.md. Run lint and tests until green and tick Milestone 9. Stop and summarize; do not commit.
```

---

## Milestone 10 — Admin and cinema-manager reporting

**Goal:** the dashboards in the README's feature list have real data.

#### Scope

1. `GET /admin/dashboard`: users by role, bookings and revenue today/7d/30d, top movies, occupancy, pending refunds. Use aggregation pipelines and Nepal-local day boundaries.
2. `GET /admin/reports/sales?from&to&groupBy=day|movie|cinema`, with CSV export (`Accept: text/csv` or `?format=csv`).
3. Cinema-manager scope: `GET /manager/dashboard` and `GET /manager/reports/sales`, limited to the manager's cinemas; `GET /manager/shows/:id/bookings` (attendee list for the door).
4. Admin booking/payment lookup: search by booking number, transaction id, phone or email.
5. Add indexes that the report queries need, and verify them with `explain()` in a test or a script.

**Done when:** reports match hand-computed totals on seeded data in tests, and a manager cannot see another cinema's numbers.

**Done (notes for later milestones):** bookings now carry `movie`, `cinema` (set at creation) and `confirmedAt` (set at confirmation), so reports are single indexed `$match` + `$group` pipelines without joins; bookings created before this milestone lack them and are left out of reports (run a one-off backfill from `show` if real data exists). Sales are counted at confirmation; refunds are subtracted only once processed (the admin refund now also records the processed amount on the booking). Money is summed in paisa. The admin dashboard response changed from `{ statistics }` to `{ users, sales, topMovies, occupancy, pendingRefunds }`. Run `npm run db:sync-indexes` for the new indexes.

#### Prompt

```text
Implement Milestone 10 ("Admin and cinema-manager reporting") from docs/IMPLEMENTATION_PLAN.md. Read CLAUDE.md and the Payment.getStatistics static first.

Build a ReportService using aggregation pipelines with Asia/Kathmandu day boundaries (src/utils/time.js):
- GET /admin/dashboard: user counts by role, bookings and net revenue (success payments minus refunds) for today, 7 days and 30 days, top 5 movies by tickets, average occupancy of completed shows, and the pending refund count.
- GET /admin/reports/sales?from&to&groupBy=day|movie|cinema with JSON or CSV output (?format=csv, correct Content-Type and Content-Disposition).
- Manager equivalents under /manager (dashboard, sales report) restricted to the cinemas where the user is the manager, and GET /manager/shows/:id/bookings listing the confirmed bookings and seats for that show.
- GET /admin/lookup?q= finds bookings and payments by booking number, transaction id, user phone or email (escape the regex input).
Add any indexes the pipelines need, and check them with explain() in a test helper.

Seed a deterministic dataset in tests and assert the exact totals, CSV output, date-boundary correctness around Nepal midnight, and manager isolation. Add docs/ADMIN_API.md. Run lint and tests until green and tick Milestone 10. Stop and summarize; do not commit.
```

---

## Milestone 11 — Production readiness

**Goal:** the service can be deployed, observed and maintained.

#### Scope

1. Logging: replace `console.*` with `pino` (+ `pino-http`), with a request id on every log line and in error responses. Redact the authorization header, passwords, tokens and gateway secrets.
2. API documentation: an OpenAPI 3 spec (hand-written YAML or generated from the Joi schemas) served at `/api-docs` with Swagger UI in non-production. Remove the hard-coded endpoint list in `app.js` in its favour.
3. Security pass: `express-mongo-sanitize` or an equivalent query sanitizer, a tightened CORS origin list (no `*` with credentials), `trust proxy` setting for rate limiting behind a load balancer, helmet CSP review, and `npm audit` in CI.
4. Health: `/health` reports DB connectivity (`/health/live` and `/health/ready`).
5. Docker: a `Dockerfile` (multi-stage, non-root) and `docker-compose.yml` with MongoDB as a single-node **replica set** (needed for transactions) and a seeded dev database (`npm run seed`: cinemas in Kathmandu and Pokhara, halls, movies, shows, an admin user).
6. Load test for the seat-locking path (k6 or autocannon script in `scripts/`), and a short report of results in `docs/`.
7. Update `README.md`, `docs/PROJECT_STATUS.md` and `CLAUDE.md` to the final state.

**Done when:** `docker compose up` gives a working seeded API, `/api-docs` covers every endpoint, CI runs lint, test and audit, and the load test shows no double-booked seats.

**Done (notes):** Docker was not available on the development machine, so the compose stack is verified by the new CI `docker` job (compose up --wait, health, docs, seeded shows, login); the production start path, seed script and health checks were verified locally. Instead of the unmaintained `express-mongo-sanitize`, `middlewares/rejectOperators.js` rejects `$`/dotted keys (on top of the `'simple'` query parser and Joi). `openapi.test.js` checks the spec against the registered routes in both directions and validates it. The load test (`scripts/loadtest-seat-lock.js`, results in `docs/LOAD_TEST.md`) found no double booking under 200-user contention; its CPU profile shows each lock request hydrating the whole show, with a recommended lean read path. `BCRYPT_ROUNDS` is now actually used. Body limit lowered from 10 MB to 1 MB (no uploads).

#### Prompt

```text
Implement Milestone 11 ("Production readiness") from docs/IMPLEMENTATION_PLAN.md. Read CLAUDE.md first.

Do all of the following:
1. Replace console logging with pino + pino-http: a request id per request (accept x-request-id or generate one), included in error responses. Redact authorization headers, passwords, tokens and payment secrets.
2. Write an OpenAPI 3 spec for every existing endpoint (check each route file; the spec must match the Joi validators and response shapes) and serve Swagger UI at /api-docs outside production. Replace the hard-coded endpoints list in src/app.js with a link to the docs.
3. Security: add a NoSQL-injection query sanitizer, configure trust proxy from config, require an explicit CORS origin list when credentials are on, review the helmet settings, and add npm audit --omit=dev to CI.
4. Split health into /health/live and /health/ready (the latter checks the Mongo connection).
5. Add a multi-stage non-root Dockerfile and a docker-compose.yml with MongoDB as a single-node replica set plus the API. Add `npm run seed` creating an admin, two cinema managers, cinemas in Kathmandu and Pokhara with halls, several movies and a week of shows.
6. Add scripts/loadtest-seat-lock (k6 or autocannon) that has many virtual users race for the seats of one show, then verifies in the DB that no seat is booked or locked twice and the counters match. Write the results to docs/LOAD_TEST.md.
7. Bring README.md, docs/PROJECT_STATUS.md and CLAUDE.md up to date with the final architecture, commands and environment variables.

Run lint, tests and docker compose up to verify, and tick Milestone 11. Stop and summarize; do not commit.
```

---

## Out of scope / later

- **Frontend (the "R" in MERN).** Best as a separate repo or a `client/` workspace once the API is stable after Milestone 9. Use `/api-docs` from Milestone 11 as its contract.
- Redis caching of seat maps and showtimes, and WebSocket/SSE live seat updates. Consider these if the load test in Milestone 11 shows the seat-map endpoint is hot.
- SMS notifications (Sparrow SMS or similar), and loyalty points and promo codes.
- A migration to TypeScript, if wanted, as its own milestone after Milestone 0.
