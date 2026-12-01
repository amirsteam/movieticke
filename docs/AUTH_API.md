# Authentication and Admin API

JWT authentication with refresh-token sessions, email verification, password reset, role-based access control, and admin user management with an audit log.

**Base URL:** `http://localhost:5000/api/v1`

## Contents

1. [Conventions](#conventions)
2. [Tokens and sessions](#tokens-and-sessions)
3. [Auth endpoints](#auth-endpoints)
4. [Email verification and password reset](#email-verification-and-password-reset)
5. [Admin endpoints](#admin-endpoints)
6. [Rate limits](#rate-limits)
7. [Configuration](#configuration)
8. [Testing with cURL](#testing-with-curl)

---

## Conventions

### Success body

```json
{ "success": true, "message": "Login successful", "data": { } }
```

Paginated lists put the items in `data` and add `pagination`:

```json
{
  "success": true,
  "message": "Users retrieved successfully",
  "data": [ { } ],
  "pagination": { "page": 1, "limit": 10, "total": 42, "totalPages": 5, "hasNextPage": true, "hasPrevPage": false }
}
```

### Error body

Same shape in every environment; development also adds `stack`. `requestId` matches the `X-Request-Id` response header and the server's log lines; quote it when reporting a problem.

```json
{
  "success": false,
  "message": "Validation failed",
  "errors": [{ "field": "email", "message": "Please provide a valid email address" }],
  "requestId": "1b4e28ba-2fa1-11d2-883f-0016d3cca427"
}
```

`errors` is present for validation failures (Joi and Mongoose).

| Status | When |
| --- | --- |
| 400 | Bad request: malformed JSON, invalid/expired one-time link, business rule (e.g. new password equals the old one, admin acting on own account) |
| 401 | Not logged in, bad credentials, invalid/expired/wrong-type token, deactivated or locked account |
| 403 | Logged in but the role is not allowed |
| 404 | Resource or route not found |
| 409 | Conflict: email/phone already registered, last active admin |
| 413 | Request body too large (limit 1 MB) |
| 422 | Validation failed (see `errors`) |
| 429 | Rate limit exceeded |
| 500 | Unexpected server error (generic message outside development) |

**Query strings** are parsed flat: `?role[$ne]=x` is the literal key `role[$ne]`, never an object, and unknown keys are dropped by validation. Keys that start with `$` or contain `.` anywhere in the body, query or path are rejected with **400**.

---

## Tokens and sessions

| | Access token | Refresh token |
| --- | --- | --- |
| Lifetime | `JWT_ACCESS_EXPIRY` (15m) | `JWT_REFRESH_EXPIRY` (7d) |
| Signed with | `JWT_SECRET` | `JWT_REFRESH_SECRET` (must differ) |
| `type` claim | `access` | `refresh` |
| Used for | `Authorization: Bearer <token>` on protected routes | `POST /auth/refresh-token` only |

- Both carry `{ userId, type, iat, exp, jti }`. A refresh token is rejected as an access token and vice versa.
- Each refresh token is a **session**. The server stores only its SHA-256 hash with the token's own expiry. Sessions are never returned in any response.
- At most `MAX_SESSIONS_PER_USER` (5) sessions per user; a new login drops the oldest, and expired ones are pruned.
- `POST /auth/refresh-token` **rotates**: the old refresh token is consumed atomically and works exactly once. Two parallel refreshes with the same token: one gets new tokens, the other 401.
- Changing or resetting the password, deactivation by an admin, and `logout-all` end every session. Access tokens issued before a password change are rejected.
- Access tokens are not revocable before they expire (15 minutes), except through deactivation or a password change, which `protect` checks on every request.

**Client flow:** call the API with the access token → on 401, call `/auth/refresh-token` once → retry with the new access token → if refresh also fails, log in again. Keep the refresh token out of reach of scripts (e.g. an HttpOnly cookie set by your BFF, or secure storage on mobile).

---

## Auth endpoints

### POST /auth/register

Public. Creates a **customer** (other roles can only be created by an admin), starts a session, and emails a verification link.

```json
{
  "firstName": "Ram",
  "lastName": "Bahadur",
  "email": "ram@example.com",
  "phone": "9841234567",
  "password": "Password123",
  "confirmPassword": "Password123",
  "preferredLanguage": "ne"
}
```

Rules: names 2–50 chars; valid email; phone `(98|97)XXXXXXXX`; password ≥ 8 chars with upper, lower and a digit; `preferredLanguage` `en`|`ne` (default `ne`). Sending `role` other than `customer` is a 422.

**201** `data: { user, accessToken, refreshToken }`. **409** email or phone already registered. **422** validation.

### POST /auth/login

Public, rate limited. `emailOrPhone` is an email (case-insensitive) or a phone number.

```json
{ "emailOrPhone": "ram@example.com", "password": "Password123" }
```

**200** `data: { user, accessToken, refreshToken }`.
**401** `Invalid credentials` (same message for an unknown user, a wrong password, and a deactivated account), or a lock message after 5 failed attempts (locked for 2 hours; an admin can unlock with `PATCH /admin/users/:id/activate`).

### POST /auth/refresh-token

Public, rate limited.

```json
{ "refreshToken": "eyJ..." }
```

**200** `data: { accessToken, refreshToken }` (use the new refresh token from now on). **401** invalid, expired, already used, logged out, or the user is deactivated/locked. **422** missing.

### POST /auth/logout

Bearer token. Ends the session of the given refresh token (optional body).

```json
{ "refreshToken": "eyJ..." }
```

**200** `data: null`.

### POST /auth/logout-all

Bearer token. Ends every session of the user. **200**.

### GET /auth/me

Bearer token. **200** `data: { user }` (with `fullName`, `preferredCinemas` populated). Never includes the password, sessions or one-time tokens.

### PATCH /auth/me

Bearer token. Updates `firstName`, `lastName`, `dateOfBirth` (ISO date), `gender` (`male`|`female`|`other`|`prefer_not_to_say`), `avatar` (URL), `preferredLanguage`, `preferredCinemas` (ids). Other fields are ignored. **200** `data: { user }`. **422** invalid value.

### PATCH /auth/change-password

Bearer token.

```json
{ "currentPassword": "Password123", "newPassword": "NewPassword456", "confirmNewPassword": "NewPassword456" }
```

**200**, then every session ends: log in again. **401** current password wrong. **400** new password equals the current one. **422** validation.

---

## Email verification and password reset

Links are sent by email and point at the client app: `<CLIENT_URL>/verify-email/<token>` and `<CLIENT_URL>/reset-password/<token>`. The client calls the API with the token. Tokens are random (256-bit), single-use, and stored only as SHA-256 hashes.

### GET /auth/verify-email/:token

Public, rate limited. Marks the email verified and consumes the token. Links expire after `EMAIL_VERIFICATION_TTL_HOURS` (24).

**200**. **400** `Verification link is invalid or has expired`. **422** malformed token.

### POST /auth/resend-verification

Bearer token, email rate limit. Sends a new link; earlier links stop working. **200**. **400** already verified.

### POST /auth/forgot-password

Public, email rate limit.

```json
{ "email": "ram@example.com" }
```

Always **200** with the same body, whether or not an active account has this email (only then is a link sent). Links expire after `PASSWORD_RESET_TTL_MINUTES` (60).

### POST /auth/reset-password/:token

Public, rate limited.

```json
{ "password": "NewPassword456", "confirmPassword": "NewPassword456" }
```

**200**: password changed, the token consumed, a login lock cleared, and every session ended. **400** invalid or expired link. **422** validation.

---

## Admin endpoints

All under `/admin`, require a Bearer token of a user with role `admin`, and are sent with `Cache-Control: no-store`. **401** without a token, **403** for other roles. Ids are validated (**422** malformed, **404** unknown). Admin views include inactive users.

Every change below is recorded in the audit log with the acting admin, IP and user agent.

**Safety rules:** an admin cannot deactivate themselves or change their own role, and the last active admin can never be deactivated or demoted (**409**), including when two admins act on each other at the same time.

### GET /admin/dashboard

Users by role, sales, top movies, occupancy and pending refunds: see [ADMIN_API.md](./ADMIN_API.md#get-admindashboard).

### GET /admin/users

Query: `page` (≥1, default 1), `limit` (1–100, default 10), `role` (`customer`|`admin`|`cinema_manager`), `isActive` (`true`|`false`). Newest first. **200** paginated. **422** invalid query.

### GET /admin/users/search

Query: `q` (1–100 chars, required; matched literally and case-insensitively against first name, last name and email), `limit` (1–50, default 20). **200** `data: { users }`.

### GET /admin/users/:id

**200** `data: { user }`.

### POST /admin/users

Creates an `admin` or `cinema_manager`. Same fields and rules as registration (no `confirmPassword`), plus `role`.

```json
{
  "firstName": "Hari",
  "lastName": "Manager",
  "email": "hari@example.com",
  "phone": "9811111111",
  "password": "Password123",
  "role": "cinema_manager"
}
```

**201** `data: { user }`. **409** email/phone taken. **422** validation (including `role: customer`). Audit action `user.create`.

### PATCH /admin/users/:id/role

```json
{ "role": "cinema_manager" }
```

**200** `data: { user }`. Takes effect on the user's next request. **400** own account. **409** last active admin. Audit action `user.role_change` with `{ role: { from, to } }`.

### PATCH /admin/users/:id/deactivate

Deactivates the user and ends all their sessions; their access tokens stop working immediately. Idempotent. **200** `data: { user }`. **400** own account. **409** last active admin. Audit action `user.deactivate`.

### PATCH /admin/users/:id/activate

Reactivates a user and clears a login lock. Idempotent. **200** `data: { user }`. Audit action `user.activate`.

### GET /admin/audit-logs

Query: `page`, `limit`, `action` (`user.create`|`user.role_change`|`user.deactivate`|`user.activate`), `actor` (user id), `target` (user id). Newest first; `actor` populated with name, email and role. **200** paginated.

```json
{
  "_id": "...",
  "actor": { "_id": "...", "firstName": "Sita", "lastName": "Admin", "email": "sita@example.com", "role": "admin" },
  "actorRole": "admin",
  "action": "user.role_change",
  "targetType": "User",
  "target": "...",
  "changes": { "role": { "from": "customer", "to": "cinema_manager" } },
  "ip": "::1",
  "userAgent": "curl/8.5.0",
  "createdAt": "2026-12-01T10:30:00.000Z"
}
```

---

## Rate limits

Per IP, all disabled under `NODE_ENV=test`.

| Limit | Applies to | Rule |
| --- | --- | --- |
| General | every `/api` route | `RATE_LIMIT_MAX_REQUESTS` (100) per `RATE_LIMIT_WINDOW_MS` (15 min) |
| Failed attempts | login, refresh-token, verify-email, reset-password | 5 failed requests per 15 min (successful ones don't count) |
| Email | forgot-password, resend-verification | 5 requests per hour |

---

## Configuration

| Variable | Default | Notes |
| --- | --- | --- |
| `JWT_SECRET` | required | access tokens |
| `JWT_REFRESH_SECRET` | required | refresh tokens; must differ from `JWT_SECRET` |
| `JWT_ACCESS_EXPIRY` / `JWT_REFRESH_EXPIRY` | `15m` / `7d` | any `jsonwebtoken` timespan |
| `MAX_SESSIONS_PER_USER` | 5 | |
| `EMAIL_VERIFICATION_TTL_HOURS` | 24 | |
| `PASSWORD_RESET_TTL_MINUTES` | 60 | |
| `CLIENT_URL` | `http://localhost:3000` | base of emailed links |
| `MAIL_TRANSPORT` | `console` | `console` logs mail (in tests it is kept in memory); `smtp` sends it |
| `MAIL_FROM` | `Nepali Cinema <no-reply@localhost>` | |
| `SMTP_HOST`, `SMTP_PORT` (587), `SMTP_SECURE` (false), `SMTP_USER`, `SMTP_PASS` | | `SMTP_HOST` required when `MAIL_TRANSPORT=smtp` |

Mail is sent in the background: a mail failure is logged and does not fail the request.

---

## Testing with cURL

```bash
BASE=http://localhost:5000/api/v1

# Register (with MAIL_TRANSPORT=console the verification link is printed in the server log)
curl -s -X POST $BASE/auth/register -H "Content-Type: application/json" -d '{
  "firstName": "Ram", "lastName": "Bahadur", "email": "ram@example.com",
  "phone": "9841234567", "password": "Password123", "confirmPassword": "Password123"
}' | jq

# Login and keep the tokens
LOGIN=$(curl -s -X POST $BASE/auth/login -H "Content-Type: application/json" \
  -d '{"emailOrPhone": "ram@example.com", "password": "Password123"}')
ACCESS=$(echo "$LOGIN" | jq -r '.data.accessToken')
REFRESH=$(echo "$LOGIN" | jq -r '.data.refreshToken')

# Profile
curl -s $BASE/auth/me -H "Authorization: Bearer $ACCESS" | jq

# Refresh (the old refresh token stops working)
curl -s -X POST $BASE/auth/refresh-token -H "Content-Type: application/json" \
  -d "{\"refreshToken\": \"$REFRESH\"}" | jq

# Admin endpoint as a customer → 403
curl -s $BASE/admin/dashboard -H "Authorization: Bearer $ACCESS" | jq
```

The first admin has to be created in the database (e.g. register, then set `role: "admin"` in MongoDB); after that, admins create other staff with `POST /admin/users`.

The integration tests in `tests/integration/` (`auth.test.js`, `auth-email.test.js`, `admin.test.js`, `errors.test.js`) exercise every flow above.
