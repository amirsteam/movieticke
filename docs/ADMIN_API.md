# Admin and Manager Reporting API

Dashboards, sales reports (JSON or CSV), door lists and lookup, for admins and cinema managers.

**Base URL:** `http://localhost:5000/api/v1`

Response and error shapes are the same as in [AUTH_API.md](./AUTH_API.md#conventions). User management, the audit log and refunds are in [AUTH_API.md](./AUTH_API.md#admin-endpoints) and [PAYMENTS_API.md](./PAYMENTS_API.md#refunds). All responses here are sent with `Cache-Control: no-store`.

## How sales are counted

- A **sale** is a booking that payment confirmed, counted at its confirmation time (`Booking.confirmedAt`). A later cancellation stays in the period of the sale; its refund is subtracted there.
- `gross` = amount paid (booking totals); `refunded` = refunds **processed** for those bookings (pending refunds are not deducted yet); `net = gross − refunded`. Amounts are NPR, summed exactly (in paisa).
- `tickets` = seats sold. Late payments that never became bookings are not sales; they are refunds to process.
- **Days are Nepal calendar days** (Asia/Kathmandu, UTC+05:45). A sale at 23:59 NPT belongs to that day, even though it is 18:14 UTC.
- A manager's numbers cover only the cinemas whose `manager` they are.

---

## Admin

Bearer token of an `admin` (**403** otherwise).

### GET /admin/dashboard

```json
{
  "users": [{ "_id": "admin", "count": 2, "active": 2 }, { "_id": "cinema_manager", "count": 4, "active": 4 }, { "_id": "customer", "count": 1250, "active": 1180 }],
  "sales": {
    "today":      { "bookings": 12, "tickets": 31, "gross": 18420.5, "refunded": 0, "net": 18420.5 },
    "last7Days":  { "bookings": 96, "tickets": 240, "gross": 142301.25, "refunded": 1186.5, "net": 141114.75 },
    "last30Days": { "bookings": 410, "tickets": 1032, "gross": 611250, "refunded": 5932.5, "net": 605317.5 }
  },
  "topMovies": [{ "movie": "<id>", "title": "Kabaddi Kabaddi", "bookings": 120, "tickets": 310, "gross": 183720, "refunded": 0, "net": 183720 }],
  "occupancy": { "completedShows": 84, "averagePercent": 63.2 },
  "pendingRefunds": 3
}
```

- `today`, `last7Days` and `last30Days` are Nepal days, counting today.
- `topMovies` lists the top 5 by tickets sold in the last 30 days.
- `occupancy` is the average of `bookedSeats / totalSeats` over shows completed in the last 30 days.
- `pendingRefunds` counts refunds requested but not done, plus payments flagged `requiresRefund`.

### GET /admin/reports/sales

| Query | Meaning | Default |
| --- | --- | --- |
| `from`, `to` | Nepal dates `YYYY-MM-DD`, inclusive; at most 366 days | the last 30 days |
| `groupBy` | `day`, `movie` or `cinema` | `day` |
| `format` | `json` or `csv` (CSV also when the client sends `Accept: text/csv`) | `json` |

**JSON**

```json
{
  "from": "2026-11-09",
  "to": "2026-11-11",
  "groupBy": "day",
  "timezone": "Asia/Kathmandu",
  "currency": "NPR",
  "rows": [
    { "date": "2026-11-09", "bookings": 1, "tickets": 2, "gross": 1186.5, "refunded": 0, "net": 1186.5 },
    { "date": "2026-11-10", "bookings": 2, "tickets": 4, "gross": 2373, "refunded": 889.88, "net": 1483.12 }
  ],
  "totals": { "bookings": 3, "tickets": 6, "gross": 3559.5, "refunded": 889.88, "net": 2669.62 }
}
```

Day rows are in date order, and only days with sales appear. Movie and cinema rows have `{ movie|cinema: <id>, name }` in place of `date` and are sorted by gross, largest first.

**CSV** (`Content-Type: text/csv; charset=utf-8`, `Content-Disposition: attachment; filename="sales-all-<groupBy>-<from>-to-<to>.csv"`):

```text
date,bookings,tickets,gross_npr,refunded_npr,net_npr
2026-11-09,1,2,1186.5,0,1186.5
2026-11-10,2,4,2373,889.88,1483.12
```

Grouped by movie or cinema, the first columns are `movie_id,movie` / `cinema_id,cinema`. Fields follow RFC 4180 quoting, and text starting with `=`, `+`, `-` or `@` gets a leading `'` so spreadsheets don't execute it.

**422** bad dates, `to` before `from`, a range over 366 days, unknown `groupBy`/`format`.

### GET /admin/lookup?q=

Finds bookings and payments (latest 20 each) by:

- booking number or transaction id (prefix, case-insensitive: `bkg-20261201-xyz` matches);
- gateway transaction id (exact);
- the customer's phone or email (exact), which covers all their bookings and payments.

The query is matched literally (no regex). **200** `data: { bookings, payments }`. **422** fewer than 3 characters.

---

## Cinema manager

Bearer token of a `cinema_manager` (**403** otherwise), scoped to their cinemas.

### GET /manager/dashboard

```json
{
  "cinemas": [{ "_id": "...", "name": "QFX Civil Mall", "slug": "qfx-civil-mall-kathmandu", "location": { "city": "Kathmandu" }, "isActive": true }],
  "sales": { "today": { }, "last7Days": { }, "last30Days": { } },
  "topMovies": [],
  "occupancy": { "completedShows": 12, "averagePercent": 71.5 },
  "upcomingShows": 18
}
```

Same definitions as the admin dashboard, limited to the manager's cinemas.

### GET /manager/reports/sales

Same query, JSON and CSV as `GET /admin/reports/sales`, limited to the manager's cinemas (CSV file name `sales-my-cinemas-…`). A manager without cinemas gets an empty report.

### GET /manager/shows/:id/bookings

The door list for a show: paid bookings (`confirmed`, `completed`, `no_show`) sorted by booking number. Allowed for the show cinema's manager and for admins; another cinema's manager gets **404**.

```json
{
  "show": { "_id": "...", "movieTitle": "Kabaddi Kabaddi", "startTime": "...", "localTime": "18:00", "date": "2026-12-03", "status": "open_for_booking" },
  "summary": { "bookings": 2, "tickets": 3, "checkedIn": 1 },
  "attendees": [
    { "bookingNumber": "BKG-20261201-AAAAAA", "name": "Sita", "phone": "9800000001", "seats": ["A3", "A4"], "status": "confirmed", "checkedIn": false },
    { "bookingNumber": "BKG-20261201-BBBBBB", "name": "Hari", "phone": "9800000002", "seats": ["A2"], "status": "confirmed", "checkedIn": true, "checkedInAt": "..." }
  ]
}
```

---

## Indexes

Reports filter bookings by `confirmedAt` (all cinemas) or `cinema + confirmedAt` (a manager), both indexed (`confirmedAt_1`, `cinema_1_confirmedAt_1`); `tests/integration/reports.test.js` checks the query plans with `explain()`. Bookings carry `movie` and `cinema` ids (set at creation), so reports need no joins. After deploying, run `npm run db:sync-indexes`.

The integration tests in `tests/integration/reports.test.js` assert exact totals on a fixed dataset, the Nepal-midnight boundary, CSV output and escaping, and manager isolation.
