# Movies API

Public movie browsing and admin movie management.

**Base URL:** `http://localhost:5000/api/v1/movies`

Response and error shapes, authentication, and rate limits are the same as in [AUTH_API.md](./AUTH_API.md#conventions). Lists are paginated: `data` is the array and `pagination` is top-level.

## Contents

1. [The movie object](#the-movie-object)
2. [Public endpoints](#public-endpoints)
3. [Admin endpoints](#admin-endpoints)
4. [Status lifecycle](#status-lifecycle)
5. [Slugs](#slugs)

---

## The movie object

```json
{
  "_id": "6650f1c2a1b2c3d4e5f60718",
  "title": "Kabaddi Kabaddi",
  "titleNepali": "कबड्डी कबड्डी",
  "slug": "kabaddi-kabaddi",
  "description": "A village romance.",
  "descriptionNepali": "",
  "duration": 125,
  "durationFormatted": "2h 5m",
  "releaseDate": "2026-12-11T00:00:00.000Z",
  "language": "Nepali",
  "subtitles": ["English"],
  "genre": ["Comedy", "Romance"],
  "rating": "U",
  "director": "Ram Babu Gurung",
  "cast": [{ "name": "Dayahang Rai", "role": "Lead", "image": "https://..." }],
  "producers": [],
  "productionHouse": "",
  "country": "Nepal",
  "poster": "https://example.com/kabaddi.jpg",
  "banner": "https://...",
  "trailer": "https://youtube.com/...",
  "gallery": [],
  "status": "coming_soon",
  "isActive": true,
  "isFeatured": false,
  "isNowShowing": false,
  "isComingSoon": true,
  "popularity": 0,
  "averageRating": 0,
  "totalReviews": 0,
  "totalBookings": 0,
  "tags": ["romance"],
  "metaDescription": "",
  "createdAt": "...",
  "updatedAt": "..."
}
```

| Field | Values |
| --- | --- |
| `language` | `Nepali`, `Hindi`, `English`, `Newari`, `Maithili`, `Other` |
| `genre` | one or more of `Action`, `Comedy`, `Drama`, `Horror`, `Romance`, `Thriller`, `Sci-Fi`, `Documentary`, `Animation`, `Musical`, `Historical`, `Social` |
| `rating` | Nepal Film Censor Board: `U` (universal), `U/A` (parental guidance), `A` (adults), `S` (special audiences) |
| `subtitles` | `English`, `Nepali`, `Hindi`, `None` |
| `status` | `coming_soon`, `now_showing`, `ended`, `archived` |
| `poster`, `banner`, `trailer`, `gallery[]`, `cast[].image` | http(s) URLs (no uploads) |

`averageRating` is the audience rating (0–5), not the censor `rating`.

---

## Public endpoints

No token needed. Inactive (deleted) movies are never returned to the public.

### GET /movies

| Query | Values | Default |
| --- | --- | --- |
| `page` | ≥ 1 | 1 |
| `limit` | 1–100 | 20 |
| `status` | any status | all except `archived` |
| `genre` | one genre | |
| `language` | one language | |
| `rating` | one censor rating | |
| `q` | text search (1–100 chars) over title, Nepali title, tags and description; title matches rank highest; whole words, no stemming | |
| `sort` | `releaseDate`, `-releaseDate`, `popularity`, `-popularity`, `rating`, `-rating` (audience rating), `title`, `-title` | `-releaseDate`, or relevance when `q` is given |
| `includeInactive` | `true` includes deleted movies; **admins only** (403 otherwise) | `false` |

```bash
curl "$BASE/movies?status=now_showing&genre=Comedy&language=Nepali&sort=-popularity&limit=10"
curl "$BASE/movies?q=kathmandu"
```

**200** paginated. **422** an unknown filter value, sort, or out-of-range page/limit.

### GET /movies/featured

`isFeatured` movies that are `now_showing` or `coming_soon`, most popular first. Query: `page`, `limit`.

### GET /movies/now-showing

`now_showing` movies, most popular first. Query: `page`, `limit`.

### GET /movies/coming-soon

`coming_soon` movies, soonest release first. Query: `page`, `limit`.

### GET /movies/:idOrSlug

A movie by its id (24 hex characters) or slug. **200** `data: { movie }`. **404** unknown or deleted (admins also see deleted movies). **422** neither an id nor a valid slug.

---

## Admin endpoints

Bearer token of an `admin` (**401** without a token, **403** for customers and cinema managers). Every change is recorded in the audit log (`GET /admin/audit-logs`, actions `movie.create`, `movie.update`, `movie.status_change`, `movie.delete`).

### POST /movies

Required: `title`, `description`, `duration` (minutes, 1–600), `releaseDate` (ISO date), `language`, `genre` (≥ 1), `rating`, `director`, `poster`. Optional: every other field of the movie object that is not computed, and `status` (`coming_soon` or `now_showing`).

```json
{
  "title": "Kabaddi Kabaddi",
  "description": "A village romance.",
  "duration": 125,
  "releaseDate": "2026-12-11",
  "language": "Nepali",
  "genre": ["Comedy", "Romance"],
  "rating": "U",
  "director": "Ram Babu Gurung",
  "poster": "https://example.com/kabaddi.jpg"
}
```

**201** `data: { movie }` with a generated `slug`. A movie whose release date has already passed is saved as `now_showing`. **422** validation.

### PATCH /movies/:id

Any subset of the create fields except `status` (use the status endpoint), plus:

| Field | Meaning |
| --- | --- |
| `regenerateSlug` | `true` builds a new slug from the (new) title. Without it the slug never changes, so links keep working. |

**200** `data: { movie }`. Works on deleted movies too. Moving the release date of a `coming_soon` movie into the past makes it `now_showing`. **404** unknown. **422** validation or an empty body.

### PATCH /movies/:id/status

```json
{ "status": "now_showing" }
```

See [Status lifecycle](#status-lifecycle). **200** `data: { movie }` (the same status is a no-op). **409** a transition that isn't allowed, or ending/archiving a movie with upcoming shows.

### DELETE /movies/:id

Soft delete: sets `isActive: false`; the movie stays in the database (bookings keep their receipt data) and admins can still read and edit it. Idempotent. **200**. **409** the movie has upcoming shows (active, not cancelled, starting in the future): cancel or move them first.

---

## Status lifecycle

```text
coming_soon ──► now_showing ──► ended ──► archived
```

- Only these forward steps are allowed through `PATCH /movies/:id/status`.
- A `coming_soon` movie is saved as `now_showing` automatically once its release date has passed (on create or on any update).
- `ended` and `archived` are refused while the movie has upcoming shows.
- `archived` movies are left out of `GET /movies` unless `status=archived` is requested.

## Slugs

- Built from the English `title`: lowercase letters and digits joined by hyphens, accents removed (`Café Kathmandu!` → `cafe-kathmandu`). A title with no Latin letters gives `movie`.
- Unique across all movies, including deleted ones: `loot`, then `loot-2`, `loot-3`, … Concurrent creates with the same title still get distinct slugs.
- Stable: a title edit keeps the slug unless `regenerateSlug: true` is sent.

The integration tests in `tests/integration/movies.test.js` cover every endpoint, filter, sort, role check and transition above.
