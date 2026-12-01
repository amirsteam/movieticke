# Bookings API

Holding seats while the customer pays, and creating and reading bookings.

**Base URL:** `http://localhost:5000/api/v1/bookings`

Every endpoint needs a Bearer access token (**401** without). Response and error shapes are the same as in [AUTH_API.md](./AUTH_API.md#conventions). Payment and confirmation come in Milestone 7 ([BOOKING_FLOW.md](./BOOKING_FLOW.md) phases 6–7).

## Contents

1. [Flow](#flow)
2. [Pricing](#pricing)
3. [Holding seats](#holding-seats)
4. [Creating a booking](#creating-a-booking)
5. [Reading bookings](#reading-bookings)
6. [Configuration](#configuration)

---

## Flow

```text
GET /shows/:id/seats          pick seats on the seat map
POST /bookings/lock-seats     hold them for SEAT_LOCK_MINUTES (10)  → price quote + lockExpiry
POST /bookings                pending booking, expiresAt = lockExpiry
(Milestone 7) pay             → confirmed
otherwise                     → expired, seats released
```

- **Holds are all-or-nothing and atomic.** If any requested seat is taken, nothing is held and the response says which seats (**409**). When two people race for a seat, exactly one wins.
- **One selection per show.** A pending booking always matches the seats its customer holds:
  - locking the **same** seats again extends the hold and the pending booking's `expiresAt`;
  - locking a **different** selection expires the pending booking and releases its seats;
  - seats you held on the show but left out of the new selection are released;
  - `DELETE /bookings/lock-seats` releases your seats and expires your pending booking.
- A hold, and the pending booking, ends at `lockExpiry`. After that the seats are free for others (the seat map shows them as available) and the booking becomes `expired` (by a job in Milestone 8, or when you change your selection).

---

## Pricing

All amounts are NPR, with at most 2 decimals (computed in paisa, each component rounded once).

| Line | Rule |
| --- | --- |
| seat price | the show's price for the seat type, or `basePrice × seat multiplier` (see [SHOWS_API.md](./SHOWS_API.md#concepts)) |
| `subtotal` | sum of seat prices |
| `serviceFee` | `SERVICE_FEE_PERCENT` (5%) of the subtotal |
| `discount` | 0 (promocodes later) |
| `tax` | `VAT_PERCENT` (13%) of `subtotal + serviceFee − discount` |
| `total` | `subtotal + serviceFee − discount + tax` |

Example: A1 (regular, 400) + B1 (vip, 600) → subtotal 1000, service fee 50, VAT 136.50, **total 1186.50**.

The prices are fixed into the booking when it is created, so later price changes never affect it.

---

## Holding seats

### POST /bookings/lock-seats

```json
{ "showId": "6650f1c2a1b2c3d4e5f60718", "seatLabels": ["A1", "B1"] }
```

**200**

```json
{
  "success": true,
  "message": "Seats held",
  "data": {
    "showId": "6650f1c2a1b2c3d4e5f60718",
    "seats": [
      { "seatLabel": "A1", "type": "regular", "price": 400 },
      { "seatLabel": "B1", "type": "vip", "price": 600 }
    ],
    "pricing": { "subtotal": 1000, "serviceFee": 50, "discount": 0, "tax": 136.5, "total": 1186.5 },
    "rates": { "serviceFeePercent": 5, "vatPercent": 13 },
    "currency": "NPR",
    "lockExpiry": "2026-12-01T10:40:00.000Z",
    "booking": null
  }
}
```

`booking` is your pending booking when the call extended it (same seats), else `null`.

| Status | When |
| --- | --- |
| **409** | a seat is held or booked by someone else: `errors: [{ "field": "seatLabels", "seatLabel": "A3", "message": "Seat A3 is not available" }]` |
| **409** | the show is not on sale (paused, cancelled, sold out), or starts within `BOOKING_CUTOFF_MIN` (30) minutes |
| **404** | unknown show |
| **422** | no seats, duplicates, unknown seat labels, or more than `MAX_SEATS_PER_BOOKING` (10) |

### DELETE /bookings/lock-seats

```json
{ "showId": "6650f1c2a1b2c3d4e5f60718", "seatLabels": ["B1"] }
```

Releases your holds on the show (all of them if `seatLabels` is omitted) and expires your pending booking for it. Other people's seats are never touched. **200** `data: { released: ["A1", "B1"], expiredBooking: "<id>" | null }`.

---

## Creating a booking

### POST /bookings

```json
{ "showId": "6650f1c2a1b2c3d4e5f60718", "seatLabels": ["A1", "B1"] }
```

Every seat must currently be held by you and the hold must not have run out.

**201** a new pending booking; **200** the same pending booking if you already created it (the call is idempotent, also when sent several times in parallel).

```json
{
  "booking": {
    "_id": "...",
    "bookingNumber": "BKG-20261201-K7Q2ZD",
    "user": "...",
    "show": "...",
    "status": "pending",
    "seats": [
      { "seatLabel": "A1", "type": "regular", "price": 400 },
      { "seatLabel": "B1", "type": "vip", "price": 600 }
    ],
    "totalSeats": 2,
    "pricing": { "subtotal": 1000, "serviceFee": 50, "discount": 0, "tax": 136.5, "total": 1186.5 },
    "showDetails": {
      "movieTitle": "Kabaddi Kabaddi",
      "movieTitleNepali": "कबड्डी कबड्डी",
      "moviePoster": "https://...",
      "cinemaName": "QFX Civil Mall",
      "cinemaAddress": "Sundhara, Kathmandu",
      "hallName": "Audi 1",
      "showDate": "2026-12-03T00:00:00.000Z",
      "showTime": "2026-12-03T12:15:00.000Z",
      "showType": "3d",
      "language": "Nepali",
      "duration": 125
    },
    "contactInfo": { "name": "Sita Sharma", "email": "sita@example.com", "phone": "9841234567" },
    "expiresAt": "2026-12-01T10:40:00.000Z",
    "bookingSource": "web",
    "isActive": true,
    "isCancellable": false
  }
}
```

`showDetails` and prices are a snapshot (a receipt). `expiresAt` equals the seats' `lockExpiry`.

| Status | When |
| --- | --- |
| **409** | a seat isn't held by you or the hold has run out (`errors[].seatLabel`): lock again |
| **409** | you already have a pending booking for this show with other seats |
| **409** | the show is no longer on sale or is within the cutoff |

---

## Reading bookings

### GET /bookings/me

| Query | Meaning |
| --- | --- |
| `scope` | `upcoming`: future shows, confirmed or still-payable pending (soonest first); `past`: shown, expired, cancelled or otherwise over (newest first); `all` (default, newest first) |
| `status` | `pending`, `confirmed`, `cancelled`, `expired`, `refunded`, `completed`, `no_show` |
| `page`, `limit` | pagination (limit 1–100, default 20) |

**200** paginated bookings.

### GET /bookings/:id

The owner, an admin, or the manager of the show's cinema. Anyone else gets **404** (not 403), so booking ids can't be probed. **422** malformed id.

---

## Configuration

| Variable | Default | |
| --- | --- | --- |
| `MAX_SEATS_PER_BOOKING` | 10 | seats per hold/booking |
| `BOOKING_CUTOFF_MIN` | 30 | online booking closes this long before the show |
| `SEAT_LOCK_MINUTES` | 10 | hold duration (and pending booking lifetime) |
| `SERVICE_FEE_PERCENT` | 5 | |
| `VAT_PERCENT` | 13 | |

The integration tests in `tests/integration/bookings.test.js` (including the HTTP race for one seat) and `tests/unit/pricing.test.js` cover everything above.
