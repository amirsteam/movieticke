const mongoose = require('mongoose');
const softDelete = require('./plugins/softDelete');
const { ValidationError } = require('../utils/errors');

/**
 * Show Schema (Movie Screening/Showtime)
 *
 * Relationship Strategy:
 * - Separate collection
 * - References Movie, Cinema, and Hall (many-to-one for each)
 * - Seat availability embedded as array
 * - Bookings reference Show (one-to-many)
 *
 * Why reference Movie, Cinema, Hall?
 * - Show needs data from all three entities
 * - Avoids massive data duplication
 * - Each entity changes independently
 * - Efficient queries (find shows by movie, by cinema, by time)
 *
 * Why embed seat availability?
 * - Real-time seat status critical for booking
 * - Frequently updated (on every booking)
 * - Needs atomic operations for concurrency
 * - Small size (just seat labels and status)
 * - Must be fast for seat selection UI
 *
 * Concurrency Strategy:
 * - Every seat operation is ONE conditional update of the show document, so it is atomic.
 * - The filter states the precondition for every requested seat (all-or-nothing).
 * - The update is an aggregation pipeline: it rewrites seats[] with $map, then recomputes
 *   availableSeats/lockedSeats/bookedSeats, status and isHousefull from seats[] in the
 *   same write. Counters are never incremented, so they cannot drift from seats[].
 * - A lock is valid until lockExpiry. Expired locks count as free for lockSeats, are
 *   released by any lockSeats on the same show, and by releaseExpiredLocks /
 *   Show.cleanupExpiredLocks (run by the background job).
 */

// =====================================
// Seat state helpers
// =====================================

const DEFAULT_LOCK_MINUTES = 10; // matches Booking.expiresAt
const SELLING_FAST_PERCENT = 80;
const LOCK_FIELDS = ['lockedBy', 'lockedAt', 'lockExpiry'];
// Statuses that follow occupancy. scheduled/completed/cancelled are set explicitly and kept.
const SELLING_STATUSES = ['open_for_booking', 'selling_fast', 'sold_out'];
// Statuses in which seats can be locked (sold_out has none available anyway)
const BOOKABLE_STATUSES = ['open_for_booking', 'selling_fast'];

const toObjectId = (id) =>
  id instanceof mongoose.Types.ObjectId ? id : new mongoose.Types.ObjectId(String(id));

// --- JavaScript predicates (on plain seat objects) ---

const isExpiredLock = (seat, now) =>
  seat.status === 'locked' && (!seat.lockExpiry || seat.lockExpiry <= now);

/** Free for `owner`: available, an expired lock, or already locked by `owner` (re-lock extends) */
const isLockable = (seat, now, owner) =>
  seat.status === 'available' ||
  isExpiredLock(seat, now) ||
  Boolean(owner && seat.status === 'locked' && owner.equals(seat.lockedBy));

const isHeldBy = (seat, owner, now) =>
  seat.status === 'locked' && owner.equals(seat.lockedBy) && seat.lockExpiry > now;

// --- Query filters (same rules, for the update preconditions) ---

const expiredLockQuery = (now) => ({
  status: 'locked',
  $or: [{ lockExpiry: { $lte: now } }, { lockExpiry: null }],
});

const lockableQuery = (now, owner) => ({
  $or: [
    { status: 'available' },
    expiredLockQuery(now),
    ...(owner ? [{ status: 'locked', lockedBy: owner }] : []),
  ],
});

// --- Aggregation expressions (same rules, inside the pipeline; `$$s` is the seat) ---

const expiredLockExpr = (now) => ({
  $and: [{ $eq: ['$$s.status', 'locked'] }, { $lte: ['$$s.lockExpiry', now] }],
});

const labelInExpr = (labels) => ({ $in: ['$$s.seatLabel', { $literal: labels }] });

/** The seat with lock fields removed and `fields` merged in. */
const unlockedSeatExpr = (fields) => ({
  $mergeObjects: [
    {
      $arrayToObject: {
        $filter: {
          input: { $objectToArray: '$$s' },
          cond: { $not: [{ $in: ['$$this.k', LOCK_FIELDS] }] },
        },
      },
    },
    fields,
  ],
});

const mapSeatsStage = (seatExpr) => ({
  $set: { seats: { $map: { input: '$seats', as: 's', in: seatExpr } } },
});

const countSeatsExpr = (status) => ({
  $size: { $filter: { input: '$seats', cond: { $eq: ['$$this.status', status] } } },
});

const isFullExpr = {
  $and: [{ $gt: ['$totalSeats', 0] }, { $gte: ['$bookedSeats', '$totalSeats'] }],
};

/** Pipeline stages that make the counters, status and isHousefull agree with seats[]. */
const recountStages = [
  {
    $set: {
      availableSeats: countSeatsExpr('available'),
      lockedSeats: countSeatsExpr('locked'),
      bookedSeats: countSeatsExpr('booked'),
    },
  },
  {
    $set: {
      isHousefull: isFullExpr,
      status: {
        $cond: [
          { $in: ['$status', SELLING_STATUSES] },
          {
            $switch: {
              branches: [
                { case: isFullExpr, then: 'sold_out' },
                {
                  case: {
                    $gte: [
                      { $multiply: ['$bookedSeats', 100] },
                      { $multiply: ['$totalSeats', SELLING_FAST_PERCENT] },
                    ],
                  },
                  then: 'selling_fast',
                },
              ],
              default: 'open_for_booking',
            },
          },
          '$status',
        ],
      },
    },
  },
];

/** Same rules as recountStages, for a document about to be saved. */
const recountDocument = (show) => {
  const count = (status) => show.seats.filter((s) => s.status === status).length;
  show.totalSeats = show.seats.length;
  show.availableSeats = count('available');
  show.lockedSeats = count('locked');
  show.bookedSeats = count('booked');
};

const applyOccupancyStatus = (show) => {
  const isFull = show.totalSeats > 0 && show.bookedSeats >= show.totalSeats;
  show.isHousefull = isFull;
  if (!SELLING_STATUSES.includes(show.status)) return;
  if (isFull) show.status = 'sold_out';
  else if (show.bookedSeats * 100 >= show.totalSeats * SELLING_FAST_PERCENT) show.status = 'selling_fast';
  else show.status = 'open_for_booking';
};

/**
 * Validate a seat selection: a non-empty array of unique labels, which must exist on
 * this show when `mustExist` (needs `seats` loaded on the document).
 * @throws {ValidationError}
 */
const validateSeatLabels = (show, seatLabels, { mustExist = false } = {}) => {
  const invalid = (message) => new ValidationError('Invalid seat selection', [{ field: 'seats', message }]);

  if (!Array.isArray(seatLabels) || seatLabels.length === 0) {
    throw invalid('Select at least one seat');
  }
  if (seatLabels.some((label) => typeof label !== 'string' || label.length === 0)) {
    throw invalid('Seat labels must be non-empty strings');
  }
  const duplicates = seatLabels.filter((label, i) => seatLabels.indexOf(label) !== i);
  if (duplicates.length > 0) {
    throw invalid(`Duplicate seats: ${[...new Set(duplicates)].join(', ')}`);
  }
  if (mustExist) {
    const known = new Set(show.seats.map((s) => s.seatLabel));
    const unknown = seatLabels.filter((label) => !known.has(label));
    if (unknown.length > 0) throw invalid(`Unknown seats: ${unknown.join(', ')}`);
  }
  return [...seatLabels];
};

// A show seat is a snapshot of the hall seat at scheduling time (position, type and price
// multiplier) plus its live booking state, so later hall changes never alter a show.
const showSeatSchema = new mongoose.Schema(
  {
    seatLabel: {
      type: String,
      required: true,
    },
    row: String,
    number: Number,
    type: {
      type: String,
      enum: ['regular', 'premium', 'vip', 'couple', 'wheelchair'],
      default: 'regular',
    },
    priceMultiplier: {
      type: Number,
      default: 1,
      min: 0,
    },
    status: {
      type: String,
      enum: ['available', 'locked', 'booked'],
      default: 'available',
    },
    // For locked seats: track who locked it and when
    lockedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
    lockedAt: Date,
    lockExpiry: Date, // Auto-release after 10 minutes
    // For booked seats: track the booking
    bookedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Booking',
    },
  },
  { _id: false }
);

const showSchema = new mongoose.Schema(
  {
    // References to other entities
    movie: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Movie',
      required: [true, 'Movie reference is required'],
      index: true,
    },
    cinema: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Cinema',
      required: [true, 'Cinema reference is required'],
      index: true,
    },
    hall: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Hall',
      required: [true, 'Hall reference is required'],
      index: true,
    },

    // Show Timing
    startTime: {
      type: Date,
      required: [true, 'Start time is required'],
      index: true,
    },
    endTime: {
      type: Date,
      required: [true, 'End time is required'],
    },
    date: {
      type: Date,
      required: true,
      index: true,
    },

    // Pricing snapshot: a seat costs pricing[seat.type] when set, else
    // round(basePrice × seat.priceMultiplier). See Show.methods.priceForSeat.
    basePrice: {
      type: Number,
      min: 0,
      default: 0,
    },
    pricing: {
      regular: Number,
      premium: Number,
      vip: Number,
      couple: Number,
      wheelchair: Number,
    },

    // Seat Management (Embedded for performance)
    seats: [showSeatSchema],
    totalSeats: {
      type: Number,
      required: true,
      min: 1,
    },
    availableSeats: {
      type: Number,
      required: true,
      min: 0,
    },
    bookedSeats: {
      type: Number,
      default: 0,
      min: 0,
    },
    lockedSeats: {
      type: Number,
      default: 0,
      min: 0,
    },

    // Status
    status: {
      type: String,
      enum: {
        values: ['scheduled', 'open_for_booking', 'selling_fast', 'sold_out', 'completed', 'cancelled'],
        message: '{VALUE} is not a valid status',
      },
      default: 'scheduled',
    },
    isActive: {
      type: Boolean,
      default: true,
    },

    // Show Type
    showType: {
      type: String,
      enum: ['2d', '3d', 'imax', '4dx'],
      required: true,
    },
    language: {
      type: String,
      required: true,
    },
    subtitles: [String],

    // Business Metrics
    revenue: {
      type: Number,
      default: 0,
      min: 0,
    },
    totalBookings: {
      type: Number,
      default: 0,
      min: 0,
    },

    // Set by ShowService.cancelShow
    cancellation: {
      cancelledAt: Date,
      cancelledBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
      reason: String,
    },

    // Special Flags
    isHousefull: {
      type: Boolean,
      default: false,
    },
    isPremiere: {
      type: Boolean,
      default: false,
    },
    isEarlyShow: {
      type: Boolean,
      default: false,
    },
    isLateNightShow: {
      type: Boolean,
      default: false,
    },
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  }
);

// =====================================
// Indexes
// =====================================

// Compound indexes for common queries
showSchema.index({ movie: 1, date: 1, startTime: 1 });
showSchema.index({ cinema: 1, date: 1, startTime: 1 });
showSchema.index({ hall: 1, startTime: 1 });
showSchema.index({ date: 1, status: 1 });
showSchema.index({ startTime: 1, status: 1 });
showSchema.index({ status: 1, isActive: 1 });

// For seat locking cleanup
showSchema.index({ 'seats.lockExpiry': 1 });

// =====================================
// Virtual Fields
// =====================================

// Virtual populate for bookings
showSchema.virtual('bookings', {
  ref: 'Booking',
  localField: '_id',
  foreignField: 'show',
});

// Occupancy percentage
showSchema.virtual('occupancyPercentage').get(function () {
  if (this.totalSeats === 0) return 0;
  return Math.round((this.bookedSeats / this.totalSeats) * 100);
});

// Check if show is bookable
showSchema.virtual('isBookable').get(function () {
  const now = new Date();
  return (
    this.isActive &&
    this.status === 'open_for_booking' &&
    this.availableSeats > 0 &&
    this.startTime > now
  );
});

// Time until show starts
showSchema.virtual('timeUntilStart').get(function () {
  return this.startTime - new Date();
});

// =====================================
// Middleware (Hooks)
// =====================================

// Keep counters, status and isHousefull consistent with seats[] on save().
// (The atomic seat methods below do the same inside their update pipelines,
// because save hooks do not run on updateOne.) endTime is set by the service layer.
showSchema.pre('validate', function () {
  if (this.seats.length > 0 && (this.isNew || this.isModified('seats'))) {
    recountDocument(this);
  }
  if (['seats', 'bookedSeats', 'totalSeats', 'status'].some((p) => this.isModified(p)) || this.isNew) {
    applyOccupancyStatus(this);
  }
});

// Soft delete: find*/countDocuments hide inactive shows unless { includeInactive: true }
showSchema.plugin(softDelete);

// =====================================
// Instance Methods
// =====================================

/**
 * Seats of this show as currently stored (not the possibly stale in-memory copy).
 * @returns {Promise<Array|null>} null when the show no longer exists
 */
showSchema.methods.fetchCurrentSeats = async function (session) {
  const doc = await this.constructor
    .findById(this._id)
    .setOptions({ includeInactive: true })
    .select('seats isActive status startTime')
    .session(session || null)
    .lean();
  if (!doc) return null;
  return {
    seats: doc.seats,
    isActive: doc.isActive !== false,
    isOnSale: doc.isActive !== false && BOOKABLE_STATUSES.includes(doc.status) && doc.startTime > new Date(),
  };
};

/**
 * Price of a seat in NPR: pricing[seat.type] when set, else round(basePrice × multiplier)
 * @param {{type?: string, priceMultiplier?: number}} seat
 * @returns {number}
 */
showSchema.methods.priceForSeat = function (seat) {
  const typePrice = this.pricing && this.pricing[seat.type || 'regular'];
  if (typeof typePrice === 'number') return typePrice;
  return Math.round((this.basePrice || 0) * (seat.priceMultiplier || 1));
};

/**
 * Lock seats for a user. All-or-nothing and atomic: succeeds only if EVERY seat is
 * available, its lock has expired, or it is already locked by this user (re-locking
 * extends the lock), on a show that is on sale, at the moment of the update.
 * Expired locks on other seats of the show are released in the same write.
 *
 * Does not refresh this document; reload it if you need the new seat state.
 *
 * @param {string[]} seatLabels - unique labels that exist on this show
 * @param {string|ObjectId} userId
 * @param {number} [lockDuration=10] - minutes
 * @returns {Promise<{success: boolean, locked: string[], unavailable: string[], lockExpiry: Date|null}>}
 *   On failure `unavailable` lists the requested seats that were taken (read right after the
 *   attempt, so it is best-effort) and nothing was changed.
 * @throws {ValidationError} for an empty selection, duplicates or unknown labels
 */
showSchema.methods.lockSeats = async function (
  seatLabels,
  userId,
  lockDuration = DEFAULT_LOCK_MINUTES
) {
  const labels = validateSeatLabels(this, seatLabels, { mustExist: true });
  const lockedBy = toObjectId(userId);
  const now = new Date();
  const lockExpiry = new Date(now.getTime() + lockDuration * 60 * 1000);

  const result = await this.constructor.updateOne(
    {
      _id: this._id,
      // on sale: active, open for booking and not started yet
      isActive: { $ne: false },
      status: { $in: BOOKABLE_STATUSES },
      startTime: { $gt: now },
      seats: {
        $all: labels.map((seatLabel) => ({ $elemMatch: { seatLabel, ...lockableQuery(now, lockedBy) } })),
      },
    },
    [
      mapSeatsStage({
        $switch: {
          branches: [
            {
              case: labelInExpr(labels),
              then: { $mergeObjects: ['$$s', { status: 'locked', lockedBy, lockedAt: now, lockExpiry }] },
            },
            { case: expiredLockExpr(now), then: unlockedSeatExpr({ status: 'available' }) },
          ],
          default: '$$s',
        },
      }),
      ...recountStages,
    ]
  );

  if (result.modifiedCount === 1) {
    return { success: true, locked: labels, unavailable: [], lockExpiry };
  }

  const current = await this.fetchCurrentSeats();
  const unavailable =
    current && current.isOnSale
      ? labels.filter((label) => {
        const seat = current.seats.find((s) => s.seatLabel === label);
        return !seat || !isLockable(seat, now, lockedBy);
      })
      : labels;
  return { success: false, locked: [], unavailable, lockExpiry: null };
};

/**
 * Release seats locked by this user (expired or not). Seats locked by anyone else,
 * available or booked seats are left alone. Atomic.
 *
 * @param {string[]} seatLabels
 * @param {string|ObjectId} userId
 * @returns {Promise<{released: string[]}>} the labels that were actually released
 * @throws {ValidationError} for an empty selection or duplicates
 */
showSchema.methods.releaseSeats = async function (seatLabels, userId) {
  const labels = validateSeatLabels(this, seatLabels);
  const owner = toObjectId(userId);

  const before = await this.constructor
    .findOneAndUpdate(
      {
        _id: this._id,
        seats: { $elemMatch: { seatLabel: { $in: labels }, status: 'locked', lockedBy: owner } },
      },
      [
        mapSeatsStage({
          $cond: [
            {
              $and: [
                labelInExpr(labels),
                { $eq: ['$$s.status', 'locked'] },
                { $eq: ['$$s.lockedBy', owner] },
              ],
            },
            unlockedSeatExpr({ status: 'available' }),
            '$$s',
          ],
        }),
        ...recountStages,
      ],
      { new: false, projection: { seats: 1 } }
    )
    .setOptions({ includeInactive: true })
    .lean();

  if (!before) return { released: [] };
  return {
    released: labels.filter((label) => {
      const seat = before.seats.find((s) => s.seatLabel === label);
      return seat && seat.status === 'locked' && owner.equals(seat.lockedBy);
    }),
  };
};

/**
 * Release every expired lock on this show. Atomic and decided by the database at
 * update time, so a seat that was re-locked after this document was loaded is kept.
 *
 * @returns {Promise<{released: string[]}>}
 */
showSchema.methods.releaseExpiredLocks = async function () {
  const now = new Date();

  const before = await this.constructor
    .findOneAndUpdate(
      { _id: this._id, seats: { $elemMatch: expiredLockQuery(now) } },
      [
        mapSeatsStage({
          $cond: [expiredLockExpr(now), unlockedSeatExpr({ status: 'available' }), '$$s'],
        }),
        ...recountStages,
      ],
      { new: false, projection: { seats: 1 } }
    )
    .setOptions({ includeInactive: true })
    .lean();

  if (!before) return { released: [] };
  return { released: before.seats.filter((s) => isExpiredLock(s, now)).map((s) => s.seatLabel) };
};

/**
 * Convert this user's locks into booked seats (after payment). All-or-nothing and atomic:
 * every seat must be locked by this user with an unexpired lock. Works on inactive shows
 * too, because the customer has already paid.
 *
 * @param {string[]} seatLabels
 * @param {string|ObjectId} userId
 * @param {string|ObjectId} bookingId - stored as bookedBy on each seat
 * @param {{session?: import('mongoose').ClientSession, revenue?: number}} [options]
 *   session: run inside a transaction; revenue: NPR added to the show's revenue
 * @returns {Promise<{success: boolean, confirmed: string[], unavailable: string[]}>}
 *   On failure `unavailable` lists the seats this user no longer holds; nothing was changed.
 * @throws {ValidationError} for an empty selection or duplicates
 */
showSchema.methods.confirmBooking = async function (
  seatLabels,
  userId,
  bookingId,
  { session, revenue = 0 } = {}
) {
  const labels = validateSeatLabels(this, seatLabels);
  const owner = toObjectId(userId);
  const bookedBy = toObjectId(bookingId);
  const now = new Date();

  const result = await this.constructor.updateOne(
    {
      _id: this._id,
      seats: {
        $all: labels.map((seatLabel) => ({
          $elemMatch: { seatLabel, status: 'locked', lockedBy: owner, lockExpiry: { $gt: now } },
        })),
      },
    },
    [
      mapSeatsStage({
        $cond: [labelInExpr(labels), unlockedSeatExpr({ status: 'booked', bookedBy }), '$$s'],
      }),
      {
        $set: {
          totalBookings: { $add: [{ $ifNull: ['$totalBookings', 0] }, 1] },
          revenue: { $add: [{ $ifNull: ['$revenue', 0] }, revenue] },
        },
      },
      ...recountStages,
    ],
    { session }
  );

  if (result.modifiedCount === 1) {
    return { success: true, confirmed: labels, unavailable: [] };
  }

  const current = await this.fetchCurrentSeats(session);
  const unavailable = current
    ? labels.filter((label) => {
      const seat = current.seats.find((s) => s.seatLabel === label);
      return !seat || !isHeldBy(seat, owner, now);
    })
    : labels;
  return { success: false, confirmed: [], unavailable };
};

/**
 * Free the seats of a cancelled booking: booked seats with bookedBy = bookingId become
 * available. Atomic; counters, status and isHousefull are recomputed; totalBookings and
 * revenue go down when seats were freed. Idempotent (a second call frees nothing).
 *
 * @param {string|ObjectId} bookingId
 * @param {{session?: import('mongoose').ClientSession, revenue?: number}} [options]
 * @returns {Promise<{released: number}>} 1 if the booking's seats were freed, else 0
 */
showSchema.methods.releaseBookedSeats = async function (bookingId, { session, revenue = 0 } = {}) {
  const booking = toObjectId(bookingId);
  const isTheBooking = { $and: [{ $eq: ['$$s.status', 'booked'] }, { $eq: ['$$s.bookedBy', booking] }] };
  const unbooked = {
    $mergeObjects: [
      {
        $arrayToObject: {
          $filter: {
            input: { $objectToArray: '$$s' },
            cond: { $ne: ['$$this.k', 'bookedBy'] },
          },
        },
      },
      { status: 'available' },
    ],
  };

  const result = await this.constructor.updateOne(
    { _id: this._id, seats: { $elemMatch: { status: 'booked', bookedBy: booking } } },
    [
      mapSeatsStage({ $cond: [isTheBooking, unbooked, '$$s'] }),
      {
        $set: {
          totalBookings: { $max: [0, { $subtract: [{ $ifNull: ['$totalBookings', 0] }, 1] }] },
          revenue: { $max: [0, { $subtract: [{ $ifNull: ['$revenue', 0] }, revenue] }] },
        },
      },
      ...recountStages,
    ],
    { session }
  );
  return { released: result.modifiedCount };
};

/**
 * Get available seats
 * @returns {Array<string>} Array of available seat labels
 */
showSchema.methods.getAvailableSeats = function () {
  return this.seats
    .filter((seat) => seat.status === 'available')
    .map((seat) => seat.seatLabel);
};

/**
 * Check if seats are available
 * @param {Array<string>} seatLabels
 * @returns {boolean}
 */
showSchema.methods.areSeatsAvailable = function (seatLabels) {
  const availableSeats = this.getAvailableSeats();
  return seatLabels.every((label) => availableSeats.includes(label));
};

// =====================================
// Static Methods
// =====================================

/**
 * Find shows by movie
 * @param {string} movieId
 * @param {Date} fromDate
 * @returns {Promise<Show[]>}
 */
showSchema.statics.findByMovie = function (movieId, fromDate = new Date()) {
  return this.find({
    movie: movieId,
    date: { $gte: fromDate },
    status: 'open_for_booking',
  })
    .sort({ date: 1, startTime: 1 })
    .populate('cinema hall');
};

/**
 * Find shows by cinema
 * @param {string} cinemaId
 * @param {Date} date
 * @returns {Promise<Show[]>}
 */
showSchema.statics.findByCinema = function (cinemaId, date = new Date()) {
  const startOfDay = new Date(date.setHours(0, 0, 0, 0));
  const endOfDay = new Date(date.setHours(23, 59, 59, 999));

  return this.find({
    cinema: cinemaId,
    date: { $gte: startOfDay, $lte: endOfDay },
  })
    .sort({ startTime: 1 })
    .populate('movie hall');
};

/**
 * Release expired locks on every show (run by the background job). One atomic
 * pipeline update per show, recomputing the counters from seats[], so a seat
 * re-locked in the meantime is never freed and the counters stay exact.
 * Applies to inactive shows as well.
 *
 * @returns {Promise<{showsUpdated: number}>}
 */
showSchema.statics.cleanupExpiredLocks = async function () {
  const now = new Date();

  const result = await this.updateMany({ seats: { $elemMatch: expiredLockQuery(now) } }, [
    mapSeatsStage({
      $cond: [expiredLockExpr(now), unlockedSeatExpr({ status: 'available' }), '$$s'],
    }),
    ...recountStages,
  ]);

  return { showsUpdated: result.modifiedCount };
};

const Show = mongoose.model('Show', showSchema);

module.exports = Show;
module.exports.BOOKABLE_STATUSES = BOOKABLE_STATUSES;
