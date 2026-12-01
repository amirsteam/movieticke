# MongoDB Schema Quick Reference

## 📋 Collections Overview

| Collection | Purpose | Key Relationships | Storage Strategy |
|------------|---------|------------------|------------------|
| **User** | Authentication & profiles | Referenced by Booking, Payment | Standalone |
| **Movie** | Movie catalog | Referenced by Show | Standalone |
| **Cinema** | Theater locations | References Hall | Standalone |
| **Hall** | Screening rooms | References Cinema, embeds seats | Separate + Embedded |
| **Show** | Movie screenings | References Movie/Cinema/Hall, embeds availability | Reference + Embedded |
| **Booking** | Ticket reservations | References User/Show, denormalizes show data | Reference + Denormalized |
| **Payment** | Transaction records | References User/Booking | Standalone |

---

## 🔗 Relationship Patterns

### Referenced Relationships (Use populate)
```javascript
// One-to-Many
User → Bookings (1:N)
Movie → Shows (1:N)
Cinema → Halls (1:N)
Hall → Shows (1:N)
Show → Bookings (1:N)

// One-to-One
Booking → Payment (1:1)
```

### Embedded Data
```javascript
// Hall embeds seat layout (static)
Hall.seatLayout = {
  rows: 10,
  columns: 15,
  seats: [{ row, number, type, ... }]
}

// Show embeds seat availability (dynamic)
Show.seats = [
  { seatLabel: "A1", status: "available" },
  { seatLabel: "A2", status: "locked", lockedBy, lockExpiry },
  { seatLabel: "A3", status: "booked", bookedBy }
]

// Booking denormalizes show details (historical)
Booking.showDetails = {
  movieTitle, cinemaName, showTime, ...
}
```

---

## 🎯 Critical Indexes

```javascript
// User
{ email: 1 } [unique]
{ phone: 1 } [unique]

// Movie
{ slug: 1 } [unique]
{ status: 1, isActive: 1 }
{ title: "text", description: "text" }

// Cinema
{ slug: 1 } [unique]
{ "location.coordinates": "2dsphere" }
{ "location.city": 1, isActive: 1 }

// Hall
{ cinema: 1, hallNumber: 1 } [unique]

// Show (CRITICAL)
{ movie: 1, date: 1, startTime: 1 }
{ cinema: 1, date: 1, startTime: 1 }
{ hall: 1, startTime: 1 }
{ "seats.lockExpiry": 1 }

// Booking
{ bookingNumber: 1 } [unique]
{ user: 1, createdAt: -1 }
{ show: 1, status: 1 }
{ status: 1, expiresAt: 1 }   // expiry job; no TTL, bookings are never auto-deleted

// Payment
{ transactionId: 1 } [unique]
{ user: 1, createdAt: -1 }
{ status: 1, createdAt: -1 }
```

---

## 🔐 Concurrency Control (Seat Booking)

### State Machine
```
AVAILABLE → LOCKED (10 min) → BOOKED
     ↓           ↓
  (idle)    AVAILABLE (if expired)
```

### Atomic Operations
```javascript
// 1. Lock seats
Show.updateOne(
  { _id, seats: { $elemMatch: { seatLabel: {$in: labels}, status: 'available' }}},
  { $set: { 'seats.$[seat].status': 'locked', ... }},
  { arrayFilters: [{ 'seat.seatLabel': {$in: labels} }]}
)

// 2. Confirm booking
Show.updateOne(
  { _id, seats: { $elemMatch: { seatLabel: {$in: labels}, status: 'locked', lockedBy: userId }}},
  { $set: { 'seats.$[seat].status': 'booked', ... }},
  { arrayFilters: [{ 'seat.seatLabel': {$in: labels}, 'seat.lockedBy': userId }]}
)

// 3. Release expired locks (cron job)
Show.updateMany(
  { 'seats.status': 'locked', 'seats.lockExpiry': {$lt: now}},
  { $set: { 'seats.$[seat].status': 'available' }},
  { arrayFilters: [{ 'seat.status': 'locked', 'seat.lockExpiry': {$lt: now}}]}
)
```

---

## 📊 Common Queries

### Find available shows for a movie
```javascript
Show.find({
  movie: movieId,
  date: { $gte: new Date() },
  status: 'open_for_booking',
  availableSeats: { $gt: 0 }
})
.populate('cinema hall')
.sort({ date: 1, startTime: 1 })
```

### Find user's upcoming bookings
```javascript
Booking.find({
  user: userId,
  status: 'confirmed',
  'showDetails.showTime': { $gt: new Date() }
})
.sort({ 'showDetails.showTime': 1 })
.populate('show')
```

### Find nearby cinemas
```javascript
Cinema.find({
  'location.coordinates': {
    $near: {
      $geometry: { type: 'Point', coordinates: [long, lat] },
      $maxDistance: 10000 // 10km in meters
    }
  }
})
```

### Get show occupancy statistics
```javascript
Show.aggregate([
  { $match: { cinema: cinemaId, date: targetDate }},
  { $group: {
      _id: '$movie',
      totalShows: { $sum: 1 },
      totalSeats: { $sum: '$totalSeats' },
      bookedSeats: { $sum: '$bookedSeats' },
      revenue: { $sum: '$revenue' }
  }},
  { $lookup: { from: 'movies', localField: '_id', foreignField: '_id', as: 'movie' }}
])
```

---

## 🛠️ Background Jobs Required

Implemented in `src/jobs/` (one module per job, each with an async `run()` returning counts) and scheduled by `src/jobs/scheduler.js` (node-cron, Nepal time) when `JOBS_ENABLED=true` on exactly one instance:

| Job | Default schedule | What it does |
| --- | --- | --- |
| `releaseExpiredLocks` | every minute | `Show.cleanupExpiredLocks()`: frees expired seat locks, counters recomputed |
| `expirePendingBookings` | every minute | pending bookings past `expiresAt` → `expired` via `BookingService.expireBooking` (seats released) |
| `reconcilePayments` | every 10 minutes | open payments older than `PAYMENT_RECONCILE_AFTER_MIN` (15) are looked up with the gateway and settled through `PaymentService.settle` |
| `completeShowsAndBookings` | hourly (:05) | shows past `endTime` → `completed`; their confirmed bookings → `completed` (checked in) or `no_show` |
| `promoteReleasedMovies` | daily 03:00 | `coming_soon` movies past `releaseDate` → `now_showing` |
| `endMovies` | daily 03:15 | `now_showing` movies with no upcoming shows → `ended` after `endDate`, or `MOVIE_IDLE_DAYS` (14) after their last show |

Shows and bookings are never deleted by jobs; archiving old data is out of scope for now.

---

## 🚨 Critical Data Integrity Rules

1. **Show.totalSeats** = Hall.capacity (immutable after creation)
2. **Show.availableSeats + Show.bookedSeats + Show.lockedSeats** = Show.totalSeats
3. **Booking.pricing** = snapshot at booking time (never changes)
4. **Show seats can only transition:** available → locked → booked
5. **Booking status flow:** pending → confirmed → completed (one-way)
6. **Payment.amount** = Booking.pricing.total (must match)

---

## 🇳🇵 Nepal-Specific Enums

```javascript
// Cities
['Kathmandu', 'Lalitpur', 'Bhaktapur', 'Pokhara', 'Biratnagar',
 'Birgunj', 'Dharan', 'Bharatpur', 'Hetauda', 'Janakpur',
 'Butwal', 'Nepalgunj', 'Dhangadhi']

// Provinces
['Koshi', 'Madhesh', 'Bagmati', 'Gandaki', 'Lumbini', 'Karnali', 'Sudurpashchim']

// Languages
['Nepali', 'Hindi', 'English', 'Newari', 'Maithili', 'Other']

// Rating (Nepal Film Censor Board)
['U', 'U/A', 'A', 'S']

// Payment Methods
['esewa', 'khalti', 'fonepay', 'connectips', 'credit_card', 'bank_transfer', 'cash']

// Phone Format
/^(98|97)\d{8}$/  // e.g., 9841234567
```

---

## 📐 Collection Size Estimates

| Collection | Records/Year | Avg Doc Size | Est. Size/Year |
|------------|--------------|--------------|----------------|
| User | 100K | 2 KB | 200 MB |
| Movie | 1K | 5 KB | 5 MB |
| Cinema | 100 | 3 KB | 300 KB |
| Hall | 500 | 10 KB | 5 MB |
| Show | 500K | 15 KB | 7.5 GB |
| Booking | 2M | 3 KB | 6 GB |
| Payment | 2M | 2 KB | 4 GB |
| **Total** | | | **~18 GB/year** |

**Scaling Strategy:**
- Archive old shows/bookings (>30 days) to separate collection
- Use MongoDB sharding for Shows/Bookings collections
- Consider read replicas for analytics queries

---

## ✅ Validation Checklist

Before creating a booking:
- [ ] Show exists and is active
- [ ] Show time is in future
- [ ] Seats are available
- [ ] User is authenticated
- [ ] Lock seats successfully
- [ ] Process payment within 10 minutes
- [ ] Confirm booking or release seats

Before creating a show:
- [ ] Movie exists and is bookable
- [ ] Cinema/Hall exist and are active
- [ ] No scheduling conflict (same hall)
- [ ] Show time is in future
- [ ] Seat count matches hall capacity
- [ ] Initialize all seats as available
