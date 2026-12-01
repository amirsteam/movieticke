# Cinemas and Halls API

Public cinema browsing (filters, geo search, text search) and venue management: cinemas, their halls, and hall seat layouts.

**Base URL:** `http://localhost:5000/api/v1/cinemas`

Response and error shapes, authentication and rate limits are the same as in [AUTH_API.md](./AUTH_API.md#conventions). Lists are paginated: `data` is the array, `pagination` is top-level.

## Contents

1. [Who can do what](#who-can-do-what)
2. [The cinema object](#the-cinema-object)
3. [Cinema endpoints](#cinema-endpoints)
4. [The hall object](#the-hall-object)
5. [Hall endpoints](#hall-endpoints)
6. [Layouts and shows](#layouts-and-shows)

---

## Who can do what

| Action | Public | Customer | Cinema manager | Admin |
| --- | --- | --- | --- | --- |
| List / view cinemas | ✓ | ✓ | ✓ | ✓ (+ inactive, `manager` field) |
| Create a cinema, assign its manager | | | | ✓ |
| Update a cinema | | | own cinema (not `manager`, `isFeatured`) | ✓ |
| Delete a cinema | | | | ✓ |
| Everything under `/cinemas/:cinemaId/halls` | | | own cinema | ✓ |

"Own cinema" means the cinema whose `manager` is that user. A manager gets **403** on any other cinema and on its halls, **404** for a cinema that doesn't exist or is inactive. Customers get **403** on management routes; requests without a token get **401**. Every change is recorded in the audit log (`cinema.create|update|delete`, `hall.create|update|seats_update|maintenance|delete`).

---

## The cinema object

```json
{
  "_id": "6650f1c2a1b2c3d4e5f60718",
  "name": "QFX Civil Mall",
  "nameNepali": "",
  "slug": "qfx-civil-mall-kathmandu",
  "location": {
    "address": "Sundhara",
    "city": "Kathmandu",
    "province": "Bagmati",
    "landmark": "Opposite Bir Hospital",
    "coordinates": { "type": "Point", "coordinates": [85.3123, 27.7154] }
  },
  "fullAddress": "Sundhara, Kathmandu",
  "contact": { "phone": "01-4444444", "email": "info@qfx.com", "website": "https://..." },
  "facilities": ["parking", "online_booking"],
  "images": [],
  "logo": "https://...",
  "operatingHours": { "opens": "09:00", "closes": "23:00" },
  "pricing": { "basePrice": 0 },
  "description": "",
  "rating": 0,
  "totalReviews": 0,
  "isActive": true,
  "isFeatured": false,
  "manager": "6650f1c2a1b2c3d4e5f60000"
}
```

| Field | Values |
| --- | --- |
| `location.city` | `Kathmandu`, `Lalitpur`, `Bhaktapur`, `Pokhara`, `Biratnagar`, `Birgunj`, `Dharan`, `Bharatpur`, `Hetauda`, `Janakpur`, `Butwal`, `Nepalgunj`, `Dhangadhi`, `Other` |
| `location.province` | `Koshi`, `Madhesh`, `Bagmati`, `Gandaki`, `Lumbini`, `Karnali`, `Sudurpashchim` |
| `location.coordinates` | optional; sent as `[longitude, latitude]`, stored and returned as a GeoJSON Point |
| `facilities` | `parking`, `food_court`, `3d_capability`, `wheelchair_accessible`, `restrooms`, `atm`, `online_booking`, `card_payment`, `mobile_payment` |
| `manager` | id of the cinema's `cinema_manager`; shown only to admins and to that manager |

---

## Cinema endpoints

### GET /cinemas

| Query | Meaning | Default |
| --- | --- | --- |
| `page`, `limit` | pagination (limit 1–100) | 1, 20 |
| `city`, `province` | exact match | |
| `facilities` | `parking,atm` or repeated `facilities=parking&facilities=atm`; cinemas having **all** of them | |
| `q` | text search over name, Nepali name, city and address (name matches rank first); sorted by relevance | |
| `near` | `longitude,latitude`; only cinemas with coordinates within `radius`, **nearest first**, each with `distanceKm` | |
| `radius` | km, 0.1–200 | 10 |
| `includeInactive` | `true` includes deleted cinemas; admins only (403 otherwise) | `false` |

Without `q` or `near` the list is sorted by name. `q` and `near` cannot be combined (**422**). Unknown values for any filter are **422**.

```bash
curl "$BASE/cinemas?near=85.3123,27.7154&radius=5&facilities=parking"
curl "$BASE/cinemas?city=Pokhara"
curl "$BASE/cinemas?q=civil"
```

### GET /cinemas/:idOrSlug

By id or slug, with its **active halls** (not deleted, not under maintenance) as summaries: `name`, `hallNumber`, `type`, `capacity`, `features`, `basePrice`, `pricing` (no seats; use the layout endpoint). **404** unknown or inactive (admins see inactive ones).

### POST /cinemas (admin)

Required: `name`, `location.address`, `location.city`, `contact.phone`. Optional: every other field above, plus `manager` (an **active** user with role `cinema_manager`, else **422** with `errors[0].field = "manager"`).

```json
{
  "name": "QFX Civil Mall",
  "location": { "address": "Sundhara", "city": "Kathmandu", "province": "Bagmati", "coordinates": [85.3123, 27.7154] },
  "contact": { "phone": "01-4444444" },
  "facilities": ["parking"],
  "manager": "6650f1c2a1b2c3d4e5f60000"
}
```

**201** `data: { cinema }`. The slug is `name-city` (`qfx-civil-mall-kathmandu`), de-duplicated with `-2`, `-3`, ...

### PATCH /cinemas/:id (admin or the cinema's manager)

Any subset of the create fields. Nested objects (`location`, `contact`, `operatingHours`, `pricing`) are **merged**: `{ "location": { "landmark": "x" } }` keeps the address and city. `location.coordinates: null` removes the coordinates. The slug stays the same unless `regenerateSlug: true`. Only an admin may change `manager` (including `null` to unassign) and `isFeatured` (**403** for the manager). **200** `data: { cinema }`.

### DELETE /cinemas/:id (admin)

Soft delete (`isActive: false`). Idempotent. **409** while the cinema has upcoming shows (active, not cancelled, starting in the future). Halls are kept.

---

## The hall object

```json
{
  "_id": "...",
  "cinema": "...",
  "name": "Audi 1",
  "hallNumber": 1,
  "displayName": "Audi 1 (Hall 1)",
  "type": "3d",
  "capacity": 38,
  "activeSeatsCount": 38,
  "screenSize": { "width": 40, "height": 20 },
  "basePrice": 400,
  "pricing": { "vip": 1000 },
  "features": ["dolby_atmos"],
  "seatLayout": {
    "rows": 5,
    "columns": 8,
    "aisles": ["after-column-4"],
    "seats": [
      { "row": "A", "number": 1, "seatLabel": "A1", "type": "regular", "isActive": true, "priceMultiplier": 1 }
    ]
  },
  "isActive": true,
  "isMaintenance": false
}
```

- `type`: `2d`, `3d`, `imax`, `4dx`, `standard`. Seat `type`: `regular`, `premium`, `vip`, `couple`, `wheelchair`. `features`: `dolby_atmos`, `surround_sound`, `recliner_seats`, `air_conditioned`, `wheelchair_accessible`.
- `capacity` is always the number of **active** seats (computed).
- `hallNumber` is unique within a cinema, including deleted halls.
- A seat's default price is `pricing[type]` when set, else `basePrice × priceMultiplier` (rounded). Shows may override prices (Milestone 5).
- Seat labels are unique within a hall; shows and bookings refer to seats by label.

---

## Hall endpoints

All under `/cinemas/:cinemaId/halls`, admin or the cinema's manager. A hall id that belongs to another cinema is **404**. Ids are validated (**422** if malformed).

### GET /halls

Halls of the cinema sorted by `hallNumber`, including those under maintenance, without `seatLayout.seats`. `?includeInactive=true` adds deleted halls. **200** `data: { halls }`.

### GET /halls/:hallId

The full hall, including seats, in any status. **200** `data: { hall }`.

### POST /halls

Required: `name`, `hallNumber`, `basePrice`, and **exactly one** of:

**`layout`**, a generated rectangle (rows `A`–`Z`, seats numbered from 1):

```json
{
  "name": "Audi 1",
  "hallNumber": 1,
  "basePrice": 400,
  "type": "3d",
  "layout": {
    "rows": 10,
    "columns": 12,
    "seatType": "regular",
    "rowTypes": { "I": "premium", "J": "vip" },
    "typeMultipliers": { "premium": 1.25, "vip": 1.5 },
    "aisles": ["after-column-6"]
  }
}
```

**`seats`**, an explicit list (gaps allowed; `seatLabel` defaults to row + number; `aisles` alongside):

```json
{
  "name": "Couple Lounge",
  "hallNumber": 2,
  "basePrice": 600,
  "seats": [
    { "row": "A", "number": 1, "type": "couple", "priceMultiplier": 2 },
    { "row": "A", "number": 3, "type": "wheelchair" },
    { "row": "B", "number": 2, "isActive": false }
  ]
}
```

**201** `data: { hall }`. **409** `hallNumber` taken in this cinema. **422** duplicate seat labels, no active seat, both/neither of `layout` and `seats`, more than 26 rows, unknown seat types. **404** the cinema doesn't exist or is inactive.

### PATCH /halls/:hallId

Metadata only: `name`, `hallNumber`, `type`, `screenSize`, `basePrice`, `pricing`, `features`. **200** `data: { hall }`. **409** `hallNumber` taken.

### PATCH /halls/:hallId/seats

Change seats by label (each entry needs at least one of `type`, `priceMultiplier`, `isActive`):

```json
{ "seats": [{ "seatLabel": "J1", "type": "vip", "priceMultiplier": 1.5 }, { "seatLabel": "A12", "isActive": false }] }
```

**200** `data: { hall, upcomingShowsWithPreviousLayout }`. **409** while an upcoming show in this hall has locked or booked seats (see below). **422** unknown or repeated labels, or no active seat left.

### PATCH /halls/:hallId/maintenance

```json
{ "isMaintenance": true }
```

A hall under maintenance is hidden from default queries (public cinema detail, and shows can't be scheduled in it from Milestone 5). **200** `data: { hall, upcomingShows }`; `upcomingShows` warns about shows already scheduled in the hall, which are **not** cancelled automatically.

### DELETE /halls/:hallId

Soft delete. Idempotent. **409** while the hall has upcoming shows.

### GET /halls/:hallId/layout

Seat map for rendering, one entry per row in order, `columns` slots per row (`null` where there is no seat):

```json
{
  "layout": {
    "hall": { "_id": "...", "name": "Gappy", "hallNumber": 5, "type": "standard" },
    "rows": 2,
    "columns": 3,
    "aisles": ["after-column-1"],
    "grid": [
      { "row": "A", "seats": [
        { "seatLabel": "A1", "number": 1, "type": "regular", "isActive": true, "priceMultiplier": 1, "price": 400 },
        null,
        { "seatLabel": "A3", "number": 3, "type": "premium", "isActive": true, "priceMultiplier": 1.5, "price": 600 }
      ] },
      { "row": "B", "seats": [ "..." ] }
    ],
    "summary": { "totalSeats": 4, "activeSeats": 3, "byType": { "regular": 1, "premium": 1, "vip": 1 } }
  }
}
```

---

## Layouts and shows

A show copies the hall's active seats when it is created (Milestone 5), so changing a hall's seats never changes existing shows:

- A seat change is **refused (409)** while any upcoming show in the hall (active, not cancelled or completed, starting in the future) has locked or booked seats.
- Otherwise it is allowed, and `upcomingShowsWithPreviousLayout` tells you how many upcoming shows keep the old layout. Cancel and re-create those shows if they should use the new one.

The integration tests in `tests/integration/cinemas.test.js` and `tests/integration/halls.test.js` cover the manager-scope rules, geo search, layouts and every endpoint above.
