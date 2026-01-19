const mongoose = require('mongoose');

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
 * - Seat locking with timestamps
 * - Atomic operations using MongoDB $set
 * - Expired locks automatically released
 */

const showSeatSchema = new mongoose.Schema(
  {
    seatLabel: {
      type: String,
      required: true,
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

    // Pricing (can override hall pricing)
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

// Calculate end time based on movie duration
showSchema.pre('save', async function (next) {
  if (this.isModified('startTime') && this.isNew) {
    // This would ideally fetch movie duration
    // For now, assume it's set manually or by service layer
  }

  // Update status based on occupancy
  if (this.isModified('bookedSeats') || this.isModified('availableSeats')) {
    const occupancy = (this.bookedSeats / this.totalSeats) * 100;

    if (occupancy === 100) {
      this.status = 'sold_out';
      this.isHousefull = true;
    } else if (occupancy >= 80) {
      this.status = 'selling_fast';
    } else if (this.availableSeats > 0 && this.status === 'sold_out') {
      this.status = 'open_for_booking';
      this.isHousefull = false;
    }
  }

  next();
});

// Auto-release expired seat locks before queries
showSchema.pre(/^find/, function (next) {
  if (!this.getOptions().includeInactive) {
    this.find({ isActive: { $ne: false } });
  }
  next();
});

// =====================================
// Instance Methods
// =====================================

/**
 * Lock seats for a user (atomic operation)
 * @param {Array<string>} seatLabels - Seat labels to lock
 * @param {string} userId - User ID
 * @param {number} lockDuration - Lock duration in minutes (default: 10)
 * @returns {Promise<boolean>} Success status
 */
showSchema.methods.lockSeats = async function (
  seatLabels,
  userId,
  lockDuration = 10
) {
  const now = new Date();
  const lockExpiry = new Date(now.getTime() + lockDuration * 60 * 1000);

  // First, release any expired locks
  await this.releaseExpiredLocks();

  // Atomic operation to lock seats
  const result = await this.constructor.updateOne(
    {
      _id: this._id,
      seats: {
        $elemMatch: {
          seatLabel: { $in: seatLabels },
          status: 'available',
        },
      },
    },
    {
      $set: {
        'seats.$[seat].status': 'locked',
        'seats.$[seat].lockedBy': userId,
        'seats.$[seat].lockedAt': now,
        'seats.$[seat].lockExpiry': lockExpiry,
      },
      $inc: {
        lockedSeats: seatLabels.length,
        availableSeats: -seatLabels.length,
      },
    },
    {
      arrayFilters: [{ 'seat.seatLabel': { $in: seatLabels } }],
    }
  );

  return result.modifiedCount > 0;
};

/**
 * Release locked seats
 * @param {Array<string>} seatLabels - Seat labels to release
 * @param {string} userId - User ID (only this user's locks)
 * @returns {Promise<boolean>}
 */
showSchema.methods.releaseSeats = async function (seatLabels, userId) {
  const result = await this.constructor.updateOne(
    {
      _id: this._id,
      seats: {
        $elemMatch: {
          seatLabel: { $in: seatLabels },
          status: 'locked',
          lockedBy: userId,
        },
      },
    },
    {
      $set: {
        'seats.$[seat].status': 'available',
      },
      $unset: {
        'seats.$[seat].lockedBy': '',
        'seats.$[seat].lockedAt': '',
        'seats.$[seat].lockExpiry': '',
      },
      $inc: {
        lockedSeats: -seatLabels.length,
        availableSeats: seatLabels.length,
      },
    },
    {
      arrayFilters: [
        {
          'seat.seatLabel': { $in: seatLabels },
          'seat.lockedBy': userId,
        },
      ],
    }
  );

  return result.modifiedCount > 0;
};

/**
 * Release all expired locks (cleanup)
 * @returns {Promise<void>}
 */
showSchema.methods.releaseExpiredLocks = async function () {
  const now = new Date();

  const expiredSeats = this.seats.filter(
    (seat) =>
      seat.status === 'locked' &&
      seat.lockExpiry &&
      seat.lockExpiry < now
  );

  if (expiredSeats.length === 0) return;

  const seatLabels = expiredSeats.map((s) => s.seatLabel);

  await this.constructor.updateOne(
    { _id: this._id },
    {
      $set: {
        'seats.$[seat].status': 'available',
      },
      $unset: {
        'seats.$[seat].lockedBy': '',
        'seats.$[seat].lockedAt': '',
        'seats.$[seat].lockExpiry': '',
      },
      $inc: {
        lockedSeats: -seatLabels.length,
        availableSeats: seatLabels.length,
      },
    },
    {
      arrayFilters: [{ 'seat.seatLabel': { $in: seatLabels } }],
    }
  );
};

/**
 * Confirm booking (convert locked to booked)
 * @param {Array<string>} seatLabels - Seat labels
 * @param {string} userId - User ID
 * @param {string} bookingId - Booking ID
 * @returns {Promise<boolean>}
 */
showSchema.methods.confirmBooking = async function (
  seatLabels,
  userId,
  bookingId
) {
  const result = await this.constructor.updateOne(
    {
      _id: this._id,
      seats: {
        $elemMatch: {
          seatLabel: { $in: seatLabels },
          status: 'locked',
          lockedBy: userId,
        },
      },
    },
    {
      $set: {
        'seats.$[seat].status': 'booked',
        'seats.$[seat].bookedBy': bookingId,
      },
      $unset: {
        'seats.$[seat].lockedBy': '',
        'seats.$[seat].lockedAt': '',
        'seats.$[seat].lockExpiry': '',
      },
      $inc: {
        lockedSeats: -seatLabels.length,
        bookedSeats: seatLabels.length,
        totalBookings: 1,
      },
    },
    {
      arrayFilters: [
        {
          'seat.seatLabel': { $in: seatLabels },
          'seat.lockedBy': userId,
        },
      ],
    }
  );

  return result.modifiedCount > 0;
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
 * Cleanup expired locks across all shows
 * @returns {Promise<void>}
 */
showSchema.statics.cleanupExpiredLocks = async function () {
  const now = new Date();

  await this.updateMany(
    {
      'seats.status': 'locked',
      'seats.lockExpiry': { $lt: now },
    },
    {
      $set: {
        'seats.$[seat].status': 'available',
      },
      $unset: {
        'seats.$[seat].lockedBy': '',
        'seats.$[seat].lockedAt': '',
        'seats.$[seat].lockExpiry': '',
      },
    },
    {
      arrayFilters: [
        {
          'seat.status': 'locked',
          'seat.lockExpiry': { $lt: now },
        },
      ],
    }
  );
};

const Show = mongoose.model('Show', showSchema);

module.exports = Show;
