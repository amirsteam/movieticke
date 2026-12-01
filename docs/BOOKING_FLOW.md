# Booking Flow Architecture

## 🎯 Complete Booking Journey

This document illustrates the end-to-end booking flow with all MongoDB operations and state transitions.

---

## 📊 High-Level Flow

```
1. User Browses Movies
2. Selects Movie & Cinema
3. Chooses Show & Seats
4. Seats Locked (10 min timer)
5. Payment Processing
6. Booking Confirmed
7. Ticket Generated
```

---

## 🔄 Detailed Booking Flow

### Phase 1: Discovery

```javascript
┌─────────────────────────────────────────────────────────────┐
│                     USER BROWSES MOVIES                     │
└─────────────────────────────────────────────────────────────┘
                            │
                            ▼
        GET /api/v1/movies?status=now_showing
                            │
                ┌───────────▼───────────┐
                │   Movie Collection    │
                │  find({ status: ... })│
                └───────────┬───────────┘
                            │
                            ▼
        ┌───────────────────────────────────────┐
        │  Returns: Movies with poster, title,  │
        │  genre, rating, language, popularity  │
        └───────────────────────────────────────┘
```

---

### Phase 2: Show Selection

```javascript
┌─────────────────────────────────────────────────────────────┐
│              USER SELECTS MOVIE & CINEMA                    │
└─────────────────────────────────────────────────────────────┘
                            │
                            ▼
        GET /api/v1/shows?movie={id}&cinema={id}&date={date}
                            │
                ┌───────────▼────────────┐
                │   Show Collection      │
                │  find({ movie, cinema, │
                │    date, status })     │
                │  .populate('hall')     │
                └───────────┬────────────┘
                            │
                            ▼
        ┌───────────────────────────────────────┐
        │  Returns: Shows with:                 │
        │  - startTime, endTime                 │
        │  - availableSeats, bookedSeats        │
        │  - pricing (regular, premium, vip)    │
        │  - hall info (capacity, type)         │
        └───────────────────────────────────────┘
```

---

### Phase 3: Seat Selection (CRITICAL) ⭐

```javascript
┌─────────────────────────────────────────────────────────────┐
│              USER VIEWS AVAILABLE SEATS                     │
└─────────────────────────────────────────────────────────────┘
                            │
                            ▼
        GET /api/v1/shows/{id}/seats
                            │
                ┌───────────▼────────────┐
                │   Show Collection      │
                │  findById(showId)      │
                │  .select('seats hall') │
                └───────────┬────────────┘
                            │
                            ▼
        ┌───────────────────────────────────────┐
        │  Returns: Seat Map                    │
        │  {                                    │
        │    seatLabel: "A1",                   │
        │    status: "available",               │
        │    type: "regular",                   │
        │    price: 300                         │
        │  }                                    │
        │                                       │
        │  Status Legend:                       │
        │  🟢 available - can book              │
        │  🟡 locked - someone is booking       │
        │  🔴 booked - sold out                 │
        └───────────────────────────────────────┘
                            │
                            ▼
        ┌───────────────────────────────────────┐
        │  User Selects: ["A1", "A2", "A3"]    │
        └───────────────────────────────────────┘
```

---

### Phase 4: Seat Locking (Concurrency Control) 🔒

> **Current behaviour:** the diagram shows the idea. The implemented `Show.lockSeats` is all-or-nothing (the filter requires *every* seat to be available or expired) and recomputes the counters from `seats[]` in an aggregation-pipeline update instead of using `$inc`. See the Show section of `docs/DATABASE_DESIGN.md`.

```javascript
┌─────────────────────────────────────────────────────────────┐
│              USER CLICKS "PROCEED TO PAYMENT"               │
└─────────────────────────────────────────────────────────────┘
                            │
                            ▼
        POST /api/v1/bookings/lock-seats
        Body: { showId, seats: ["A1", "A2", "A3"] }
                            │
                ┌───────────▼────────────┐
                │  BookingService        │
                │  .lockSeats()          │
                └───────────┬────────────┘
                            │
                            ▼
        ┌─────────────────────────────────────────┐
        │  ATOMIC OPERATION (MongoDB)             │
        │  ─────────────────────────────          │
        │  Show.updateOne(                        │
        │    {                                    │
        │      _id: showId,                       │
        │      seats: {                           │
        │        $elemMatch: {                    │
        │          seatLabel: {$in: ["A1","A2"]},│
        │          status: "available"            │
        │        }                                │
        │      }                                  │
        │    },                                   │
        │    {                                    │
        │      $set: {                            │
        │        'seats.$[seat].status': 'locked',│
        │        'seats.$[seat].lockedBy': userId,│
        │        'seats.$[seat].lockExpiry':      │
        │          Date.now() + 10*60*1000        │
        │      },                                 │
        │      $inc: {                            │
        │        lockedSeats: 3,                  │
        │        availableSeats: -3               │
        │      }                                  │
        │    },                                   │
        │    {                                    │
        │      arrayFilters: [{                   │
        │        'seat.seatLabel': {$in: [...]}  │
        │      }]                                 │
        │    }                                    │
        │  )                                      │
        └─────────────────┬───────────────────────┘
                          │
            ┌─────────────┴─────────────┐
            │                           │
    SUCCESS ▼                    FAILED ▼
┌───────────────────┐    ┌──────────────────────┐
│  Seats Locked ✅  │    │  Seats Unavailable ❌ │
│  10 min timer     │    │  (someone else took  │
│  starts           │    │   them)              │
└─────────┬─────────┘    └──────────────────────┘
          │                         │
          ▼                         ▼
  Continue to Payment      Refresh & Try Again
```

**Why This Works:**
- **Atomic Operation**: MongoDB ensures no race condition
- **Conditional Update**: Only locks if status = 'available'
- **Time-Limited**: Auto-expires after 10 minutes
- **User-Specific**: Only this user can proceed

---

### Phase 5: Booking Creation

```javascript
┌─────────────────────────────────────────────────────────────┐
│            SEATS SUCCESSFULLY LOCKED                        │
│            Timer: 10:00 remaining                           │
└─────────────────────────────────────────────────────────────┘
                            │
                            ▼
        POST /api/v1/bookings
        Body: { showId, seats: [...] }
                            │
                ┌───────────▼────────────┐
                │  BookingService        │
                │  .createBooking()      │
                └───────────┬────────────┘
                            │
                ▼───────────┴───────────▼
    ┌─────────────────┐  ┌──────────────────┐
    │  1. Fetch Show  │  │  2. Fetch Hall   │
    │  (with Movie,   │  │  (for pricing)   │
    │   Cinema)       │  │                  │
    └────────┬────────┘  └────────┬─────────┘
             │                     │
             └──────────┬──────────┘
                        ▼
        ┌───────────────────────────────────┐
        │  3. Calculate Pricing             │
        │  ─────────────────────            │
        │  A1 (regular):  Rs. 300           │
        │  A2 (regular):  Rs. 300           │
        │  A3 (regular):  Rs. 300           │
        │  ─────────────────────            │
        │  Subtotal:      Rs. 900           │
        │  Service Fee:   Rs.  50 (5%)      │
        │  Tax (13%):     Rs. 117           │
        │  ─────────────────────            │
        │  Total:         Rs. 1067          │
        └───────────────┬───────────────────┘
                        │
                        ▼
        ┌───────────────────────────────────┐
        │  4. Create Booking Document       │
        │  ─────────────────────            │
        │  Booking.create({                 │
        │    user: userId,                  │
        │    show: showId,                  │
        │    bookingNumber: "BKG-20260119-  │
        │                    ABC123",       │
        │    seats: [                       │
        │      {seatLabel:"A1",type,price}, │
        │      ...                          │
        │    ],                             │
        │    pricing: {...},                │
        │    showDetails: {                 │
        │      movieTitle: "...",           │
        │      cinemaName: "...",           │
        │      showTime: ...,               │
        │      // SNAPSHOT at booking time  │
        │    },                             │
        │    status: "pending",             │
        │    expiresAt: now + 10min         │
        │  })                               │
        └───────────────┬───────────────────┘
                        │
                        ▼
        ┌───────────────────────────────────┐
        │  Returns: Booking with ID         │
        │  Status: "pending"                │
        │  Expires: 10 minutes              │
        └───────────────────────────────────┘
```

---

### Phase 6: Payment Processing

```javascript
┌─────────────────────────────────────────────────────────────┐
│              USER PROCEEDS TO PAYMENT                       │
│              Timer: 08:35 remaining                         │
└─────────────────────────────────────────────────────────────┘
                            │
                            ▼
        POST /api/v1/payments/initiate
        Body: { bookingId, method: "esewa" }
                            │
                ┌───────────▼────────────┐
                │  PaymentService        │
                │  .initiatePayment()    │
                └───────────┬────────────┘
                            │
                            ▼
        ┌───────────────────────────────────┐
        │  1. Create Payment Document       │
        │  ─────────────────────            │
        │  Payment.create({                 │
        │    user: userId,                  │
        │    booking: bookingId,            │
        │    transactionId: "TXN-...",      │
        │    amount: 1067,                  │
        │    currency: "NPR",               │
        │    paymentMethod: "esewa",        │
        │    status: "initiated",           │
        │    gateway: {                     │
        │      provider: "esewa",           │
        │      merchantId: "...",           │
        │      orderId: "...",              │
        │      successUrl: "...",           │
        │      failureUrl: "..."            │
        │    }                              │
        │  })                               │
        └───────────────┬───────────────────┘
                        │
                        ▼
        ┌───────────────────────────────────┐
        │  2. Redirect to Payment Gateway   │
        │  (eSewa, Khalti, etc.)            │
        └───────────────┬───────────────────┘
                        │
                        ▼
            ┌───────────────────────┐
            │   PAYMENT GATEWAY     │
            │   (External Service)  │
            └───────────┬───────────┘
                        │
            ┌───────────┴───────────┐
            │                       │
    SUCCESS ▼                FAILED ▼
┌─────────────────────┐  ┌────────────────────┐
│  Payment Success    │  │  Payment Failed    │
│  Redirect to        │  │  Redirect to       │
│  successUrl         │  │  failureUrl        │
└──────────┬──────────┘  └──────────┬─────────┘
           │                        │
           ▼                        ▼
    Verify Payment           Release Seats
```

---

### Phase 7: Payment Verification & Booking Confirmation

```javascript
┌─────────────────────────────────────────────────────────────┐
│          PAYMENT GATEWAY CALLBACK (Success)                 │
└─────────────────────────────────────────────────────────────┘
                            │
                            ▼
        POST /api/v1/payments/verify
        Body: { transactionId, gatewayResponse }
                            │
                ┌───────────▼────────────┐
                │  PaymentService        │
                │  .verifyPayment()      │
                └───────────┬────────────┘
                            │
                            ▼
        ┌───────────────────────────────────┐
        │  1. Verify with Gateway           │
        │  (eSewa/Khalti verification API)  │
        └───────────────┬───────────────────┘
                        │
                ▼───────┴───────▼
        ✅ Valid         ❌ Invalid
                │                │
                │                ▼
                │        Mark payment failed
                │        Release seats
                │
                ▼
        ┌───────────────────────────────────┐
        │  2. Update Payment Status         │
        │  ─────────────────────            │
        │  Payment.updateOne(               │
        │    { transactionId },             │
        │    {                              │
        │      status: "success",           │
        │      completedAt: now,            │
        │      isVerified: true,            │
        │      gateway.response: {...}      │
        │    }                              │
        │  )                                │
        └───────────────┬───────────────────┘
                        │
                        ▼
        ┌───────────────────────────────────┐
        │  3. Confirm Booking (ATOMIC)      │
        │  ─────────────────────            │
        │  Show.updateOne(                  │
        │    {                              │
        │      _id: showId,                 │
        │      seats: {                     │
        │        $elemMatch: {              │
        │          seatLabel: {$in: [...]}, │
        │          status: "locked",        │
        │          lockedBy: userId         │
        │        }                          │
        │      }                            │
        │    },                             │
        │    {                              │
        │      $set: {                      │
        │        'seats.$[].status':'booked',│
        │        'seats.$[].bookedBy':      │
        │          bookingId                │
        │      },                           │
        │      $unset: {                    │
        │        'seats.$[].lockedBy': "",  │
        │        'seats.$[].lockExpiry': "" │
        │      },                           │
        │      $inc: {                      │
        │        lockedSeats: -3,           │
        │        bookedSeats: +3,           │
        │        totalBookings: 1,          │
        │        revenue: 1067              │
        │      }                            │
        │    }                              │
        │  )                                │
        └───────────────┬───────────────────┘
                        │
                        ▼
        ┌───────────────────────────────────┐
        │  4. Update Booking Status         │
        │  ─────────────────────            │
        │  Booking.updateOne(               │
        │    { _id: bookingId },            │
        │    {                              │
        │      status: "confirmed",         │
        │      payment: paymentId,          │
        │      $unset: { expiresAt: "" }    │
        │    }                              │
        │  )                                │
        └───────────────┬───────────────────┘
                        │
                        ▼
        ┌───────────────────────────────────┐
        │  5. Generate QR Code              │
        │  (for ticket verification)        │
        └───────────────┬───────────────────┘
                        │
                        ▼
        ┌───────────────────────────────────┐
        │  ✅ BOOKING CONFIRMED              │
        │  ─────────────────────            │
        │  Booking Number: BKG-20260119-... │
        │  Status: confirmed                │
        │  Seats: A1, A2, A3                │
        │  Total: Rs. 1067                  │
        │  QR Code: [generated]             │
        └───────────────────────────────────┘
```

---

## ⏰ Timeout Scenarios

### Scenario 1: User Abandons Payment

> **Current behaviour:** the job calls the static `Show.cleanupExpiredLocks()`, which frees only locks whose `lockExpiry` has passed at update time and recomputes the counters from `seats[]` (no `$inc`). Expired bookings keep their document with `status: 'expired'`; there is no TTL index.

```javascript
┌─────────────────────────────────────────────────────────────┐
│  Timer Expires (10 minutes)                                │
└─────────────────────────────────────────────────────────────┘
                            │
                            ▼
        Background Job (runs every 1 minute)
        Show.cleanupExpiredLocks()
                            │
                            ▼
        ┌───────────────────────────────────┐
        │  1. Find Expired Locks            │
        │  ─────────────────────            │
        │  Show.updateMany(                 │
        │    {                              │
        │      'seats.status': 'locked',    │
        │      'seats.lockExpiry': {$lt:now}│
        │    },                             │
        │    {                              │
        │      $set: {                      │
        │        'seats.$[].status':        │
        │          'available'              │
        │      },                           │
        │      $unset: {                    │
        │        'seats.$[].lockedBy': "",  │
        │        'seats.$[].lockExpiry': "" │
        │      },                           │
        │      $inc: {                      │
        │        lockedSeats: -N,           │
        │        availableSeats: +N         │
        │      }                            │
        │    }                              │
        │  )                                │
        └───────────────┬───────────────────┘
                        │
                        ▼
        ┌───────────────────────────────────┐
        │  2. Expire Booking                │
        │  ─────────────────────            │
        │  Booking.updateMany(              │
        │    {                              │
        │      status: 'pending',           │
        │      expiresAt: {$lt: now}        │
        │    },                             │
        │    {                              │
        │      status: 'expired'            │
        │    }                              │
        │  )                                │
        └───────────────┬───────────────────┘
                        │
                        ▼
        ┌───────────────────────────────────┐
        │  ✅ Seats Released                 │
        │  Available for other users        │
        └───────────────────────────────────┘
```

---

## 🎫 Post-Booking Flow

### At Cinema (Check-in)

```javascript
┌─────────────────────────────────────────────────────────────┐
│  User Arrives at Cinema                                     │
│  Shows QR Code or Booking Number                            │
└─────────────────────────────────────────────────────────────┘
                            │
                            ▼
        POST /api/v1/bookings/{id}/check-in
        (Staff scans QR or enters booking number)
                            │
                ┌───────────▼────────────┐
                │  BookingService        │
                │  .checkIn()            │
                └───────────┬────────────┘
                            │
                            ▼
        ┌───────────────────────────────────┐
        │  1. Verify Booking                │
        │  ─────────────────────            │
        │  - Status = "confirmed"           │
        │  - Show time not passed           │
        │  - Not already checked in         │
        └───────────────┬───────────────────┘
                        │
                        ▼
        ┌───────────────────────────────────┐
        │  2. Mark as Checked In            │
        │  ─────────────────────            │
        │  Booking.updateOne(               │
        │    { _id: bookingId },            │
        │    {                              │
        │      checkedIn: true,             │
        │      checkedInAt: now             │
        │    }                              │
        │  )                                │
        └───────────────┬───────────────────┘
                        │
                        ▼
        ┌───────────────────────────────────┐
        │  ✅ Check-in Successful            │
        │  User can enter hall              │
        └───────────────────────────────────┘
```

### After Show (Completion)

```javascript
┌─────────────────────────────────────────────────────────────┐
│  Background Job (runs every 1 hour)                         │
│  src/jobs/completeShowsAndBookings.js                       │
└─────────────────────────────────────────────────────────────┘
                            │
                ┌───────────┴───────────┐
                │                       │
                ▼                       ▼
    ┌─────────────────────┐  ┌────────────────────┐
    │  Checked In         │  │  Not Checked In    │
    │  status: confirmed  │  │  status: confirmed │
    │  showTime < now     │  │  showTime < now    │
    └──────────┬──────────┘  └──────────┬─────────┘
               │                        │
               ▼                        ▼
    ┌─────────────────────┐  ┌────────────────────┐
    │  Mark as "completed"│  │  Mark as "no_show" │
    └─────────────────────┘  └────────────────────┘
```

---

## 🔒 Security & Race Condition Handling

### Multiple Users, Same Seat

```
Time    User A              User B              Database
────────────────────────────────────────────────────────────
10:00   Click "A1"          -                   A1: available
10:00   -                   Click "A1"          A1: available
10:00   POST /lock-seats    -                   Processing...
10:00   -                   POST /lock-seats    Waiting...
10:00   ✅ Lock A1           -                   A1: locked (User A)
10:00   -                   ❌ Lock fails       A1: locked (User A)
10:00   -                   Show error          A1: locked (User A)
        Timer: 10 min       "Seat unavailable"
```

**Why it works:**
- MongoDB atomic operation
- Only first user succeeds
- Second user gets immediate feedback

---

## 📊 State Transition Summary

### Show Seats
```
available ──lock──> locked ──confirm──> booked
               │
               └──timeout──> available
```

### Booking
```
pending ──payment success──> confirmed ──show complete──> completed
   │                            │
   └──timeout──> expired        └──no check-in──> no_show
   │
   └──user cancel──> cancelled
```

### Payment
```
initiated ──process──> pending ──verify──> success
                          │                   │
                          └──fail──> failed   └──refund──> refunded
```

---

## ⚡ Performance Considerations

**Critical Paths:**
1. **Seat Selection** - Must be <500ms
   - Show seats are embedded (single query)
   - Use projection to limit data

2. **Seat Locking** - Must be atomic
   - Single updateOne with arrayFilters
   - No race conditions possible

3. **Payment Verification** - Should be <3s
   - External API call to gateway
   - Async processing recommended

**Optimization Tips:**
- Cache movie/cinema data (rarely changes)
- Index showId+userId for faster booking lookups
- Background jobs for cleanup (don't block user flow)

---

## ✅ Error Handling at Each Step

| Step | Error | Handling |
|------|-------|----------|
| Browse Movies | DB down | Show cached data or error page |
| Select Show | No seats | Show "Sold Out" |
| Lock Seats | Already locked | Refresh seat map, try other seats |
| Create Booking | Validation error | Show clear error message |
| Payment | Gateway down | Retry or use alternate gateway |
| Verify Payment | Verification fails | Manual review, don't confirm booking |
| Check-in | Invalid booking | Show error, contact support |

---

**This flow ensures:**
- ✅ No double bookings (atomic operations)
- ✅ Fair seat allocation (first-come-first-serve)
- ✅ Time-bound reservations (10-minute locks)
- ✅ Payment security (verification required)
- ✅ Historical accuracy (denormalized data)
- ✅ Clean state management (automatic cleanup)
