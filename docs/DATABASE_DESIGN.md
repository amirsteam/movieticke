# Database Design - Nepali Cinema Booking System

## 🏗️ Architecture Overview

This document explains the MongoDB schema design for the cinema booking system, including relationship strategies, data modeling decisions, and rationale behind each choice.

## 📊 Entity Relationship Diagram

```
┌─────────────┐
│    User     │─────┐
└─────────────┘     │
                    │ references (1:N)
                    ▼
┌─────────────┐  ┌──────────────┐  ┌─────────────┐
│    Movie    │  │   Booking    │  │   Payment   │
└─────────────┘  └──────────────┘  └─────────────┘
       │                │                  │
       │ references     │ references       │ references (1:1)
       │ (N:1)          │ (N:1)           │
       ▼                ▼                  │
┌─────────────┐  ┌──────────────┐        │
│    Show     │  │     User     │◄───────┘
└─────────────┘  └──────────────┘
       │
       │ references (N:1)
       ▼
┌─────────────┐  ┌──────────────┐
│   Cinema    │  │     Hall     │
└─────────────┘  └──────────────┘
       │                │
       └────references──┘
            (1:N)
```

---

## 🗃️ Collection Designs

### 1. **User Collection**

**Relationship Strategy:** Standalone collection

**Why?**
- Users are core entities accessed frequently
- Authentication requires fast, independent queries
- Profile updates don't affect other entities
- Enables efficient user management and role-based access

**Key Features:**
- Multi-role support (customer, admin, cinema_manager)
- Password hashing with bcrypt
- Session management with refresh tokens
- Account locking after failed login attempts
- Nepali phone number validation
- Language preference (English/Nepali)

**Indexes:**
- `email` (unique)
- `phone` (unique)
- `role + isActive`
- `createdAt`

**Usage:**
```javascript
// Referenced by: Booking (user field)
// Referenced by: Payment (user field)
// Referenced by: Cinema (manager field)
```

---

### 2. **Movie Collection**

**Relationship Strategy:** Standalone collection

**Why?**
- Movies are reused across multiple shows and cinemas (single source of truth)
- Frequently queried for listings, search, and filters
- Movie metadata changes independently of shows
- Reduces data duplication massively

**Key Features:**
- Bilingual support (English + Nepali)
- Nepali cinema classification (U, U/A, A, S)
- Support for Nepali languages (Nepali, Hindi, Newari, Maithili)
- Status tracking (coming_soon, now_showing, ended)
- Popularity and rating metrics
- Full-text search on title/description
- SEO-friendly slugs

**Indexes:**
- `slug` (unique)
- `status + isActive`
- `releaseDate`
- `genre`, `language`
- `popularity`
- Text index on title/description

**Usage:**
```javascript
// Referenced by: Show (movie field)
```

---

### 3. **Cinema Collection**

**Relationship Strategy:** Standalone collection with Hall references

**Why?**
- Cinemas are independent business entities
- Halls need separate queries but belong to cinema
- Enables geospatial queries for nearby cinemas
- Supports multi-city operations

**Key Features:**
- Nepal-specific cities and provinces
- Geospatial coordinates (2dsphere index)
- Bilingual names
- Facilities and amenities tracking
- Manager assignment for cinema_manager role
- Operating hours and contact info

**Indexes:**
- `slug` (unique)
- `location.city + isActive`
- `location.coordinates` (2dsphere)
- Text index on name/address

**Usage:**
```javascript
// Referenced by: Show (cinema field)
// Referenced by: Hall (cinema field)
```

---

### 4. **Hall Collection**

**Relationship Strategy:** Separate collection (NOT embedded) with embedded seat layout

**Why separate from Cinema?**
- Halls need independent queries for show scheduling
- Seat layout can be large and complex
- Easier updates without loading entire cinema
- Better performance for hall-specific operations

**Why embed seat layout?**
- Seats belong exclusively to hall (strong ownership)
- Seat layout is static (rarely changes)
- Always accessed together with hall
- Limited size (100-300 seats typical)
- Efficient for rendering seat maps

**Key Features:**
- Unique hall numbers per cinema
- Multiple seat types (regular, premium, vip, couple, wheelchair)
- Seat-specific pricing multipliers
- Capacity auto-calculated from active seats
- Screen specifications
- Features (Dolby Atmos, recliners, etc.)

**Indexes:**
- `cinema + hallNumber` (unique compound)
- `cinema + isActive`
- `type`

**Usage:**
```javascript
// Referenced by: Show (hall field)
```

---

### 5. **Show Collection** 🎯 *Most Critical*

**Relationship Strategy:** Separate collection with references + embedded seat availability

**Why reference Movie, Cinema, Hall?**
- Show connects multiple entities
- Avoids massive data duplication
- Each entity evolves independently
- Enables complex queries (by movie, by cinema, by time)

**Why embed seat availability?**
- **Critical for real-time booking**
- Updated on every booking (high frequency)
- Requires atomic operations for concurrency
- Small size (just seat labels and status)
- Fast reads for seat selection UI

**Concurrency Control:**
```javascript
// Seat states: available → locked → booked
// Lock expires after 10 minutes
// Atomic MongoDB operations prevent race conditions
```

**Key Features:**
- Seat locking with user ID and expiry timestamp
- Automatic status updates (open → selling_fast → sold_out)
- Show type (2D, 3D, IMAX)
- Dynamic pricing per show
- Business metrics (revenue, occupancy)

**Indexes:**
- `movie + date + startTime`
- `cinema + date + startTime`
- `hall + startTime`
- `seats.lockExpiry` (for cleanup)

**Critical Methods** (each is one atomic update of the show document; see `src/models/Show.model.js`):
- `lockSeats(labels, userId, minutes = 10)` - all-or-nothing: locks only if every seat is available or its lock has expired, on an active show. Returns `{ success, locked, unavailable, lockExpiry }`; throws `ValidationError` for empty, duplicate or unknown labels. Frees other expired locks on the show in the same write.
- `releaseSeats(labels, userId)` - releases only that user's locks. Returns `{ released }`.
- `confirmBooking(labels, userId, bookingId)` - all-or-nothing: every seat must be locked by that user with an unexpired lock; sets `bookedBy` and `totalBookings + 1`. Returns `{ success, confirmed, unavailable }`.
- `releaseExpiredLocks()` / static `Show.cleanupExpiredLocks()` - free expired locks for one show / all shows, decided by the database at update time.

Every seat update is an aggregation pipeline that rewrites `seats[]` and then recomputes `availableSeats`/`lockedSeats`/`bookedSeats`, `isHousefull` and the occupancy status (`open_for_booking` → `selling_fast` at 80% booked → `sold_out`) from `seats[]`. Counters are never incremented, so they cannot drift. `scheduled`, `completed` and `cancelled` are never changed by seat updates.

**Usage:**
```javascript
// Referenced by: Booking (show field)
```

---

### 6. **Booking Collection**

**Relationship Strategy:** Separate collection with denormalized show data

**Why separate?**
- Bookings are temporal and numerous (1000s+)
- Independent lifecycle from users/shows
- Need complex queries and analytics
- Easy to archive old bookings

**Why denormalize show data?**
- **Historical accuracy** - booking is a receipt
- Movie/cinema/show details might change later
- Booking must preserve data as it was at booking time
- Price, seat info, movie name should NEVER change

**Key Features:**
- Unique booking numbers (BKG-YYYYMMDD-XXXXXX)
- `expiresAt` payment deadline (10 minutes) for pending bookings. There is no TTL index: the expiry job sets `status: 'expired'`, so bookings are never deleted
- Seat-level pricing snapshot
- Cancellation tracking with refund status
- QR code for ticket verification
- Check-in tracking
- Admin notes

**Status Flow:**
```
pending → confirmed → completed
   ↓         ↓
expired   cancelled
```

**Indexes:**
- `bookingNumber` (unique)
- `user + createdAt`
- `show + status`
- `status + expiresAt` (expiry job)

**Usage:**
```javascript
// Referenced by: Payment (booking field)
```

---

### 7. **Payment Collection**

**Relationship Strategy:** Separate collection (1:1 with Booking)

**Why separate?**
- Payment is sensitive and auditable
- Independent lifecycle (can exist without booking)
- Payment analytics and reconciliation
- Separates gateway logic from booking
- Enables failed payment retry

**Future-Ready For:**
- eSewa (Nepal's leading digital wallet)
- Khalti (mobile payment)
- FonePay, ConnectIPS
- Bank transfers
- Cash (counter payments)

**Key Features:**
- Unique transaction IDs
- Gateway-specific fields (eSewa, Khalti)
- Complete audit trail
- Refund management
- Retry tracking
- Payment verification

**Status Flow:**
```
initiated → pending → processing → success
                ↓                      ↓
            cancelled              refunded
                ↓
              failed
```

**Indexes:**
- `transactionId` (unique)
- `paymentGatewayId`
- `user + createdAt`
- `booking`
- `status + createdAt`

---

## 🎯 Key Design Decisions

### 1. **Reference vs. Embed**

| Entity | Strategy | Reason |
|--------|----------|--------|
| User | Standalone | Frequently queried independently |
| Movie | Standalone | Reused across many shows |
| Cinema | Standalone | Independent business entity |
| Hall | Separate (not embedded in Cinema) | Queried independently for shows |
| Seat Layout | Embedded in Hall | Static, small, always accessed together |
| Show Seats | Embedded in Show | Real-time updates, atomic operations |
| Booking Show Data | Denormalized | Historical record, immutability |
| Payment | Separate | Audit trail, independent lifecycle |

### 2. **Concurrency Strategy (Seat Booking)**

**Problem:** Multiple users trying to book same seats simultaneously

**Solution:**
```javascript
// 3-phase locking mechanism
1. Lock seats (status: available → locked)
   - Set lockedBy, lockExpiry (10 minutes)
   - Atomic $set operation

2. Payment processing
   - Seats remain locked to user
   - Others cannot book

3. Confirm booking (status: locked → booked)
   - Set bookedBy (booking ID)
   - Remove lock metadata
   - Atomic operation

// Automatic cleanup
4. Expired locks released (background job)
   - Check lockExpiry < now
   - Reset to available
```

**Why this works:**
- MongoDB atomic operations prevent race conditions
- Locks expire automatically (no orphaned locks)
- User has 10 minutes to complete payment
- Cleanup job runs every minute

### 3. **Denormalization Strategy**

**When we denormalize:**
- **Booking:** Stores show/movie/cinema details snapshot
- **Show:** Stores seat availability inline

**Why?**
- Booking is historical record (like a receipt)
- Original data might change, but booking shouldn't
- Performance: Avoid multiple joins for booking details

**What we DON'T denormalize:**
- Movie in Show (reference only)
- Cinema in Show (reference only)
- User in Booking (reference only)

### 4. **Indexing Strategy**

**Compound Indexes (Most Important):**
```javascript
// Show queries
{ movie: 1, date: 1, startTime: 1 }  // Find shows by movie
{ cinema: 1, date: 1, startTime: 1 } // Find shows by cinema
{ hall: 1, startTime: 1 }            // Avoid scheduling conflicts

// Booking queries
{ user: 1, createdAt: -1 }           // User's booking history
{ show: 1, status: 1 }               // Show's bookings

// Payment queries
{ user: 1, createdAt: -1 }           // User's payments
```

**Text Indexes:**
- Movie: title, description (for search)
- Cinema: name, address (for location search)

**Geospatial Index:**
- Cinema: `location.coordinates` (find nearby cinemas)

### 5. **Scalability Considerations**

**Shows:**
- Most frequently written collection (seat updates)
- Embedded seats keep operations atomic
- Indexes on date for efficient cleanup of old shows

**Bookings:**
- Can grow to millions of records
- Expired pending bookings are kept with `status: 'expired'` (no TTL); archive by date
- Partition by date for archival

**Payments:**
- Separate from bookings for audit/compliance
- Can be archived to separate database

---

## 🔧 Maintenance Jobs (Cron)

Implemented in `src/jobs/` (one module per job, each with an async `run()` returning counts) and scheduled by `src/jobs/scheduler.js` (node-cron, Nepal time) when `JOBS_ENABLED=true` on exactly one instance:

| Job | Default schedule | What it does |
| --- | --- | --- |
| `releaseExpiredLocks` | every minute | `Show.cleanupExpiredLocks()`: frees expired seat locks, counters recomputed |
| `expirePendingBookings` | every minute | pending bookings past `expiresAt` → `expired` via `BookingService.expireBooking` (seats released) |
| `reconcilePayments` | every 10 minutes | open payments older than `PAYMENT_RECONCILE_AFTER_MIN` (15) are looked up with the gateway and settled through `PaymentService.settle` |
| `completeShowsAndBookings` | hourly (:05) | shows past `endTime` → `completed`; their confirmed bookings → `completed` (checked in) or `no_show` |
| `promoteReleasedMovies` | daily 03:00 | `coming_soon` movies past `releaseDate` → `now_showing` |
| `endMovies` | daily 03:15 | `now_showing` movies with no upcoming shows → `ended` after `endDate`, or `MOVIE_IDLE_DAYS` (14) after their last show |

---

## 📈 Query Performance Tips

**DO:**
```javascript
// Use indexes
Show.find({ cinema, date, status: 'open_for_booking' })

// Project only needed fields
Movie.find().select('title poster releaseDate')

// Use lean() for read-only queries
Movie.find().lean()
```

**DON'T:**
```javascript
// Avoid loading all bookings for a show
Show.findById(id).populate('bookings') // Could be 100s

// Don't query without indexes
Show.find({ 'seats.seatLabel': 'A1' }) // No index!
```

---

## 🎬 Nepal-Specific Features

1. **Cities:** Kathmandu, Lalitpur, Pokhara, Biratnagar, etc.
2. **Provinces:** Bagmati, Gandaki, Koshi, etc.
3. **Phone Format:** `(98|97)XXXXXXXX`
4. **Languages:** Nepali, Hindi, English, Newari, Maithili
5. **Rating System:** U, U/A, A, S (Nepal Film Censor Board)
6. **Payment Gateways:** eSewa, Khalti, FonePay, ConnectIPS
7. **Currency:** NPR (Nepali Rupee)

---

## ✅ Schema Validation Summary

| Collection | Required Fields | Unique Fields | Indexed Fields |
|------------|----------------|---------------|----------------|
| User | firstName, lastName, email, phone, password | email, phone | email, phone, role |
| Movie | title, description, duration, releaseDate | slug | slug, status, genre |
| Cinema | name, location | slug | slug, city, coordinates |
| Hall | name, cinema, capacity, basePrice | cinema+hallNumber | cinema, type |
| Show | movie, cinema, hall, startTime | - | movie+date, cinema+date |
| Booking | user, show, seats, total | bookingNumber | bookingNumber, user |
| Payment | user, amount, method | transactionId | transactionId, status |

---

## 🚀 Next Steps

1. ✅ Schemas designed and implemented
2. ⏳ Create repositories extending BaseRepository
3. ⏳ Implement business logic in services
4. ⏳ Build API controllers
5. ⏳ Add validation schemas (Joi)
6. ⏳ Implement authentication/authorization
7. ⏳ Payment gateway integration

---

**Design Philosophy:**
- **Normalize** for data integrity
- **Denormalize** for performance and historical accuracy
- **Index** for query performance
- **Embed** for atomic operations
- **Reference** for flexibility
