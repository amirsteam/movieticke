# Payments API

Paying for a pending booking with eSewa or Khalti, and confirming it exactly once.

**Base URL:** `http://localhost:5000/api/v1/payments`

Response and error shapes are the same as in [AUTH_API.md](./AUTH_API.md#conventions). Bookings come from [BOOKINGS_API.md](./BOOKINGS_API.md).

## Contents

1. [Flow](#flow)
2. [Gateways and their status](#gateways-and-their-status)
3. [Endpoints](#endpoints)
4. [Outcomes](#outcomes)
5. [Refunds](#refunds)
6. [Configuration](#configuration)

---

## Flow

```text
POST /bookings                     pending booking (expires with the seat hold)
POST /payments/initiate            payment "initiated" + where to send the customer
   → eSewa: browser POSTs the returned form fields to eSewa
   → Khalti: browser goes to payment_url
gateway → GET /payments/<gateway>/callback      (browser redirect)
           server looks the payment up with the gateway (server-to-server)
           → 302 to <CLIENT_URL>/payment/result?outcome=...&transactionId=...&bookingId=...
POST /payments/verify               the same settlement, on demand (e.g. if the redirect was lost)
```

**Redirect parameters are never trusted.** They only identify the payment (eSewa's signed `data` is also checked and rejected if forged). The outcome always comes from the gateway's own API: eSewa's transaction status API or Khalti's `/epayment/lookup/`. The amount the gateway reports must equal the booking total.

**Exactly once.** Confirmation is one MongoDB transaction:

- the payment becomes `success`;
- the booking becomes `confirmed`, linked to the payment;
- its seats become `booked`, and the show's counters and `revenue` change;
- the movie's `totalBookings` and `popularity` increase.

The payment is switched to `success` only if it isn't already, so a repeated or parallel callback/verify changes nothing and reports `already_processed`.

---

## Gateways and their status

| Method | Status |
| --- | --- |
| `khalti` | Implemented from the official [Khalti ePayment (KPG-2) docs](https://docs.khalti.com/khalti-epayment/): sandbox `https://dev.khalti.com/api/v2`, `Authorization: Key <secret>`, amounts in paisa (minimum Rs 10), `Completed` is the only success; `Pending`/`Initiated` are held, `Expired`/`User canceled` fail. Offered when `KHALTI_SECRET_KEY` is set. Test wallets per the docs: Khalti IDs 9800000000–9800000005, MPIN 1111, OTP 987654. |
| `esewa` | ePay v2 with HMAC-SHA256 signatures over `signed_field_names`. **The official eSewa doc page could not be read when this was built**, so the scheme follows consistent third-party integration guides and no URL or credential is built in. Offered only when all of `ESEWA_PRODUCT_CODE`, `ESEWA_SECRET_KEY`, `ESEWA_FORM_URL` and `ESEWA_STATUS_URL` are set. **Check the details against <https://developer.esewa.com.np> and run it end to end in eSewa's sandbox before going live.** |
| `mock` | Deterministic test/development gateway, offered when `PAYMENT_MODE=mock` (the default outside production). Succeeds unless told otherwise (`mockStatus`). |

Refunds through gateway APIs are not wired: eSewa's isn't documented in what could be read, and Khalti's refund page doesn't state the HTTP method. Their refunds are processed by an admin (see [Refunds](#refunds)).

---

## Endpoints

### GET /payments/methods

Public. **200** `data: { methods: ["khalti", "mock"] }`: the configured methods.

### POST /payments/initiate

Bearer token. The booking must be yours (else **404**), `pending` and not expired (else **409**, "already paid" or "payment window has expired").

```json
{ "bookingId": "6650f1c2a1b2c3d4e5f60718", "method": "khalti" }
```

**201**

```json
{
  "payment": { "_id": "...", "transactionId": "TXN-20261201-4K9QX2M7PA", "status": "initiated", "amount": 1186.5, "currency": "NPR", "paymentMethod": "khalti", "booking": "..." },
  "redirect": { "method": "GET", "url": "https://test-pay.khalti.com/?pidx=bZQLD9wRVWo4CdESSfuSsB" },
  "expiresAt": "2026-12-01T10:40:00.000Z"
}
```

For eSewa, `redirect` is `{ "method": "POST", "url": "<ESEWA_FORM_URL>", "fields": { amount, tax_amount, total_amount, transaction_uuid, product_code, product_service_charge, product_delivery_charge, success_url, failure_url, signed_field_names, signature } }`: render an auto-submitting form with exactly these fields.

Calling initiate again for the same booking and method reuses the open payment (a different method cancels it and starts a new one). The customer must finish paying before `expiresAt` (the seat hold).

**422** unknown or unconfigured method. **502** the gateway could not start the payment.

### GET /payments/esewa/callback and GET /payments/khalti/callback

Public; the gateway sends the customer's browser here.

- **eSewa:** the success redirect carries `?data=<base64 JSON>` (signature checked; **400** if forged). The failure redirect carries our `transactionId`.
- **Khalti:** the redirect carries `pidx` and the other KPG-2 parameters.

The server settles the payment and answers **302** to `<CLIENT_URL>/payment/result?outcome=<outcome>&transactionId=<id>&bookingId=<id>`. **404** unknown payment.

### POST /payments/verify

Bearer token (the payment's owner or an admin; others **404**).

```json
{ "transactionId": "TXN-20261201-4K9QX2M7PA" }
```

Settles the payment the same way as the callbacks and returns **200** `data: { outcome, payment, booking }`. With the mock gateway, `"mockStatus": "success" | "pending" | "failed" | "cancelled"` simulates the gateway's answer.

### GET /payments/me

Bearer token. Your payments, newest first. Query: `status`, `page`, `limit` (1–100, default 20). Paginated.

### GET /payments/:id

Bearer token. The owner or an admin; others **404**.

---

## Outcomes

| `outcome` | Payment | Booking and seats |
| --- | --- | --- |
| `confirmed` | `success` | `confirmed`, seats `booked`, counters updated |
| `already_processed` | already `success` | unchanged (repeat callback or verify) |
| `late` | `success`, **`requiresRefund: true`** | not confirmed: the booking had expired or the seat hold ran out (the booking is expired and its seats released) |
| `amount_mismatch` | `failed`, `failureCode: "AMOUNT_MISMATCH"`, `requiresRefund` if money was taken | unchanged (still pending) |
| `pending` | `pending` | unchanged; verify again later |
| `failed` / `cancelled` | `failed` / `cancelled` | booking `expired`, seats released |
| `refunded` | `refunded` | unchanged |

---

## Refunds

A refund is requested by a booking cancellation ([BOOKINGS_API.md](./BOOKINGS_API.md#cancelling-a-booking)). It is recorded on the payment as `refund: { amount, reason, requestedAt, status, processedAt, refundTransactionId }`:

- if the gateway can refund through its API, the refund completes at once (`status: "completed"`) and the payment becomes `refunded` (full) or `partial_refund`;
- otherwise (today: eSewa and Khalti, whose refund APIs aren't wired) it stays `pending` for an admin.

Late or mismatched payments (`requiresRefund: true`, see [Outcomes](#outcomes)) also wait for an admin.

### GET /admin/refunds

Admin. Query: `status` = `pending` (default: requested and not completed, or flagged `requiresRefund`), `completed` or `all`; `page`, `limit`. Paginated payments with `booking` (number, status, movie, time) and `user` (name, email, phone).

### PATCH /admin/refunds/:paymentId

Admin, after refunding the customer outside the API (bank transfer, gateway merchant portal):

```json
{ "reference": "ESEWA-RF-123", "amount": 593.25 }
```

`amount` (NPR) defaults to the requested refund, or the full payment for flagged payments. Marks the refund `completed`, the payment `refunded`/`partial_refund`, clears `requiresRefund`, and moves a cancelled booking to `refunded`. **409** already processed or nothing due. Audited as `refund.process`.

---

## Configuration

| Variable | Default | |
| --- | --- | --- |
| `PAYMENT_MODE` | `mock` outside production, else `live` | `mock` also offers the mock gateway |
| `API_PUBLIC_URL` | `http://localhost:<PORT><API_PREFIX>` | base of the callback URLs given to gateways |
| `PAYMENT_TIMEOUT_MS` | 10000 | per gateway request |
| `KHALTI_BASE_URL` | `https://dev.khalti.com/api/v2` | production: `https://khalti.com/api/v2` |
| `KHALTI_SECRET_KEY` | | from test-admin.khalti.com (sandbox) or admin.khalti.com |
| `ESEWA_PRODUCT_CODE`, `ESEWA_SECRET_KEY`, `ESEWA_FORM_URL`, `ESEWA_STATUS_URL` | none | all four required to offer eSewa; take them from eSewa's docs |
| `CLIENT_URL` | `http://localhost:3000` | the browser lands on `<CLIENT_URL>/payment/result` |

Payments use MongoDB transactions, so MongoDB must run as a replica set. Secrets are never logged or returned; only non-secret gateway fields (status, transaction ids, amounts) are stored on the payment.

Tests: `tests/integration/payments.test.js` (success, repeat and parallel verifies, amount mismatch, late payment, failure, eSewa and Khalti callbacks with HTTP mocked), `tests/unit/esewa.test.js`, `tests/unit/khalti.test.js`.
