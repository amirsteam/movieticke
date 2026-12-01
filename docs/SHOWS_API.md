# Shows API

Scheduling shows, public listings and showtimes, and live seat maps.

**Base URL:** `http://localhost:5000/api/v1`

Response and error shapes, authentication and rate limits are the same as in [AUTH_API.md](./AUTH_API.md#conventions). Lists are paginated: `data` is the array, `pagination` is top-level.

## Contents

1. [Concepts](#concepts)
2. [The show object](#the-show-object)
3. [Scheduling](#scheduling)
4. [Listings and showtimes](#listings-and-showtimes)
5. [Seat map](#seat-map)
6. [Changing and cancelling](#changing-and-cancelling)

---

## Concepts

- **Nepal time.** All instants are stored and returned in UTC. Nepal is UTC+05:45 with no daylight saving. A show's `date` is the **Nepal calendar day** of its start, encoded as UTC midnight of that day (`"2026-12-03T00:00:00.000Z"` means 3 December in Nepal), so a show at 00:30 NPT belongs to that Nepal day even though it starts on the previous UTC day. Query parameters called `date` are Nepal days, `YYYY-MM-DD`.
- **Snapshot.** Scheduling copies the hall's **active** seats (label, row, number, type, price multiplier) and prices into the show. Later hall changes never alter existing shows.
- **Price of a seat** (NPR) = `pricing[seat.type]` if set, else `round(basePrice × seat.priceMultiplier)`. `basePrice` and `pricing` default to the hall's and can be overridden per show.
- **Duration.** `endTime = startTime + movie.duration + SHOW_CLEANING_BUFFER_MIN` (default 15 minutes). Shows in the same hall may not overlap; back-to-back (`next.startTime == previous.endTime`) is fine.
- **Status.** `scheduled` (created, not on sale) → `open_for_booking` → `selling_fast` (≥ 80% booked) → `sold_out`, maintained automatically from the seats; or `cancelled`. Seats can be locked only while the show is `open_for_booking`/`selling_fast` and hasn't started.

| Hall type | Can show |
| --- | --- |
| `standard`, `2d` | `2d` |
| `3d` | `2d`, `3d` |
| `imax` | `2d`, `3d`, `imax` |
| `4dx` | `2d`, `3d`, `4dx` |

---

## The show object

```json
{
  "_id": "...",
  "movie": { "_id": "...", "title": "Kabaddi Kabaddi", "slug": "kabaddi-kabaddi", "poster": "https://...", "duration": 125, "rating": "U", "language": "Nepali" },
  "cinema": { "_id": "...", "name": "QFX Civil Mall", "slug": "qfx-civil-mall-kathmandu", "location": { "city": "Kathmandu", "address": "Sundhara" } },
  "hall": { "_id": "...", "name": "Audi 1", "hallNumber": 1, "type": "3d" },
  "startTime": "2026-12-03T12:15:00.000Z",
  "endTime": "2026-12-03T14:35:00.000Z",
  "date": "2026-12-03T00:00:00.000Z",
  "showType": "3d",
  "language": "Nepali",
  "subtitles": ["English"],
  "basePrice": 400,
  "pricing": { "vip": 1000 },
  "status": "open_for_booking",
  "totalSeats": 120,
  "availableSeats": 118,
  "lockedSeats": 1,
  "bookedSeats": 1,
  "occupancyPercentage": 1,
  "isBookable": true,
  "isPremiere": false,
  "isEarlyShow": false,
  "isLateNightShow": false,
  "isHousefull": false
}
```

Listings and `GET /shows/:id` leave out `seats`; use the seat map. `isEarlyShow` = starts before 10:00 NPT, `isLateNightShow` = 21:00 NPT or later. A cancelled show has `cancellation: { cancelledAt, cancelledBy, reason }`.

---

## Scheduling

Admin, or the `cinema_manager` of the hall's cinema (**403** otherwise, **401** without a token). Recorded in the audit log (`show.create`).

### POST /shows

```json
{
  "movie": "6650f1c2a1b2c3d4e5f60718",
  "hall": "6650f1c2a1b2c3d4e5f60800",
  "startTime": "2026-12-03T12:15:00Z",
  "showType": "3d",
  "language": "Nepali",
  "subtitles": ["English"],
  "basePrice": 450,
  "pricing": { "vip": 1000 },
  "status": "open_for_booking",
  "isPremiere": false
}
```

Required: `movie`, `hall`, `startTime` (future), `showType`. Defaults: `language` = the movie's, `subtitles` = the movie's, prices = the hall's, `status` = `open_for_booking` (send `scheduled` to create it off sale).

| Status | Reason |
| --- | --- |
| **201** | `data: { show }` |
| **404** | unknown movie or hall |
| **409** | overlaps another show in the hall; the movie is inactive, `ended` or `archived`; the hall is inactive or under maintenance; the cinema is inactive |
| **422** | past start time; a `showType` the hall can't show (`errors[0].field = "showType"`); invalid fields |

Scheduling is transactional and safe under concurrency: of several simultaneous overlapping requests for one hall, exactly one succeeds.

### POST /shows/bulk

Same body with `startTimes` (1–100 unique future instants) instead of `startTime`. **All or nothing**: if any start time overlaps another requested one or an existing show, nothing is created (**409**). **201** `data: { shows }`.

---

## Listings and showtimes

Public.

### GET /shows

Upcoming shows on sale (`open_for_booking`, `selling_fast`), soonest first.

| Query | Meaning |
| --- | --- |
| `page`, `limit` | pagination (limit 1–100, default 20) |
| `movie`, `cinema` | ids |
| `city` | cinemas in that city |
| `date` | Nepal day `YYYY-MM-DD` |
| `showType` | `2d`, `3d`, `imax`, `4dx` |
| `language` | e.g. `Nepali` |
| `includeSoldOut` | `true` also lists `sold_out` shows |

Cancelled, started and `scheduled` (off-sale) shows are never listed.

### GET /shows/:id

**200** `data: { show }` (any status). **404** unknown.

### GET /movies/:idOrSlug/showtimes

A movie's upcoming shows on one Nepal day, grouped for a "book tickets" page. Query: `date` (default today in Nepal), `city`.

```json
{
  "movie": { "_id": "...", "title": "Kabaddi Kabaddi", "slug": "kabaddi-kabaddi", "duration": 125 },
  "date": "2026-12-03",
  "cinemas": [
    {
      "cinema": { "_id": "...", "name": "QFX Civil Mall", "slug": "...", "location": { "city": "Kathmandu", "address": "Sundhara" } },
      "halls": [
        {
          "hall": { "_id": "...", "name": "Audi 1", "hallNumber": 1, "type": "3d" },
          "shows": [
            { "_id": "...", "startTime": "...", "endTime": "...", "localTime": "18:00", "showType": "3d", "language": "Nepali", "subtitles": [], "status": "selling_fast", "availableSeats": 12, "totalSeats": 120, "priceFrom": 400 }
          ]
        }
      ]
    }
  ]
}
```

Cinemas sorted by name, halls by number, shows by time. Sold-out shows are included (with `status: "sold_out"`) so clients can show them greyed out. **404** unknown movie.

---

## Seat map

### GET /shows/:id/seats

Public; send a Bearer token to see your own locks.

```json
{
  "seatMap": {
    "show": { "_id": "...", "startTime": "...", "localTime": "18:00", "date": "2026-12-03", "status": "open_for_booking", "showType": "3d", "isOnSale": true },
    "hall": { "_id": "...", "name": "Audi 1", "hallNumber": 1, "type": "3d" },
    "rows": 2,
    "columns": 3,
    "aisles": ["after-column-1"],
    "grid": [
      { "row": "A", "seats": [
        { "seatLabel": "A1", "row": "A", "number": 1, "type": "regular", "price": 400, "status": "locked", "mine": true, "lockExpiry": "..." },
        { "seatLabel": "A2", "row": "A", "number": 2, "type": "regular", "price": 400, "status": "available" },
        null
      ] }
    ],
    "unpositioned": [],
    "prices": { "regular": 400, "vip": 1000 },
    "summary": { "total": 6, "available": 4, "locked": 1, "booked": 1 }
  }
}
```

- `status`: `available`, `locked` (someone is paying) or `booked`. **A lock whose time has run out is shown as `available`.**
- `mine: true` (with `lockExpiry`) marks seats locked by the caller.
- `null` grid slots are gaps in the layout. `prices` is the cheapest price per seat type.

---

## Changing and cancelling

Admin or the cinema's manager. Shows that have started, completed or been cancelled can't be changed (**409**).

### PATCH /shows/:id

Any of `startTime`, `basePrice`, `pricing` (merged), `language`, `subtitles`, `isPremiere`, `status` (`scheduled` pauses sales, `open_for_booking` resumes them).

- **Time and price changes are refused (409) once any seat is locked or booked.** The check is atomic with the write.
- A new `startTime` recomputes `endTime` and `date` and must not overlap another show (**409**).

**200** `data: { show }`. Audited as `show.update`.

### PATCH /shows/:id/cancel

```json
{ "reason": "Projector failure" }
```

Sets `status: "cancelled"` and `cancellation`. No new seats can be locked. Idempotent. **409** if the show has started. Audited as `show.cancel`.

Bookings of a cancelled show are cancelled and refunded through `ShowService.onShowCancelled` (Milestone 9; until then it only logs).

The integration tests in `tests/integration/shows.test.js` and `tests/unit/time.test.js` cover overlap rules, the seat copy, the Nepal-day bucket, the seat map and the permission checks.
