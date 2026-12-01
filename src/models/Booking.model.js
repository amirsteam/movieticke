const mongoose = require('mongoose');
const { generateReference } = require('../utils/identifiers');

/**
 * Booking Schema
 *
 * Relationship Strategy:
 * - Separate collection
 * - References User, Show (many-to-one for each)
 * - Stores denormalized data for historical accuracy
 * - Payment embedded or referenced based on size
 *
 * Why reference User and Show?
 * - Bookings link users to shows
 * - Enables queries: user's bookings, show's bookings
 * - Each booking belongs to exactly one user and one show
 *
 * Why store denormalized data?
 * - Movie/Cinema/Show details might change
 * - Booking is a historical record (receipt)
 * - Must preserve booking details as they were at booking time
 * - Price, seat info, movie name should never change
 *
 * Why separate collection?
 * - Bookings are temporal and numerous
 * - Independent lifecycle from users/shows
 * - Need complex queries and analytics
 * - Archive old bookings without affecting core entities
 */

const bookingSchema = new mongoose.Schema(
  {
    // References
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'User reference is required'],
      index: true,
    },
    show: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Show',
      required: [true, 'Show reference is required'],
      index: true,
    },

    // Booking Identifier
    bookingNumber: {
      type: String,
      required: true,
      unique: true,
      // Format: BKG-YYYYMMDD-XXXXXX (e.g., BKG-20250119-AB12CD)
    },

    // Seats Information
    seats: [
      {
        seatLabel: {
          type: String,
          required: true,
        },
        type: {
          type: String,
          enum: ['regular', 'premium', 'vip', 'couple', 'wheelchair'],
          required: true,
        },
        price: {
          type: Number,
          required: true,
          min: 0,
        },
      },
    ],
    totalSeats: {
      type: Number,
      required: true,
      min: 1,
    },

    // Pricing (snapshot at booking time)
    pricing: {
      subtotal: {
        type: Number,
        required: true,
        min: 0,
      },
      tax: {
        type: Number,
        default: 0,
        min: 0,
      },
      serviceFee: {
        type: Number,
        default: 0,
        min: 0,
      },
      discount: {
        type: Number,
        default: 0,
        min: 0,
      },
      total: {
        type: Number,
        required: true,
        min: 0,
      },
    },

    // Denormalized Show Data (for historical record)
    showDetails: {
      movieTitle: String,
      movieTitleNepali: String,
      moviePoster: String,
      cinemaName: String,
      cinemaAddress: String,
      hallName: String,
      showDate: Date,
      showTime: Date,
      showType: String, // 2d, 3d, etc.
      language: String,
      duration: Number,
    },

    // Booking Status
    status: {
      type: String,
      enum: {
        values: [
          'pending',           // Seats locked, awaiting payment
          'confirmed',         // Payment successful
          'cancelled',         // Cancelled by user
          'expired',          // Payment timeout
          'refunded',         // Payment refunded
          'completed',        // Show completed
          'no_show',          // User didn't show up
        ],
        message: '{VALUE} is not a valid booking status',
      },
      default: 'pending',
      index: true,
    },

    // Cancellation
    cancellation: {
      cancelledAt: Date,
      cancelledBy: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
      },
      reason: String,
      refundAmount: Number,
      refundStatus: {
        type: String,
        enum: ['pending', 'processed', 'failed'],
      },
    },

    // Contact Information (snapshot from user)
    contactInfo: {
      name: String,
      email: String,
      phone: String,
    },

    // Payment Reference
    payment: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Payment',
    },

    // Booking Metadata
    bookingSource: {
      type: String,
      enum: ['web', 'mobile', 'admin', 'counter'],
      default: 'web',
    },
    deviceInfo: {
      ip: String,
      userAgent: String,
    },

    // Promocode/Discount
    promocode: {
      code: String,
      discountAmount: Number,
    },

    // QR Code for ticket verification
    qrCode: String,

    // Check-in
    checkedIn: {
      type: Boolean,
      default: false,
    },
    checkedInAt: Date,

    // Payment deadline for pending bookings. Never a TTL: when it passes, the expiry job
    // (Milestone 8) sets status 'expired' and releases the seats; the booking is kept.
    expiresAt: Date,

    // Notes (admin or customer service)
    notes: [
      {
        addedBy: {
          type: mongoose.Schema.Types.ObjectId,
          ref: 'User',
        },
        note: String,
        addedAt: {
          type: Date,
          default: Date.now,
        },
      },
    ],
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

bookingSchema.index({ user: 1, createdAt: -1 });
bookingSchema.index({ show: 1, status: 1 });
bookingSchema.index({ status: 1, createdAt: -1 });
bookingSchema.index({ status: 1, expiresAt: 1 }); // expiry job: pending bookings past their deadline
// At most one pending booking per user and show (makes POST /bookings idempotent under races)
bookingSchema.index(
  { user: 1, show: 1 },
  { unique: true, partialFilterExpression: { status: 'pending' }, name: 'one_pending_booking_per_show' }
);
bookingSchema.index({ 'showDetails.showDate': 1 });
bookingSchema.index({ createdAt: -1 });

// =====================================
// Virtual Fields
// =====================================

// Check if booking is active
bookingSchema.virtual('isActive').get(function () {
  return ['confirmed', 'pending'].includes(this.status);
});

// Check if booking can be cancelled
bookingSchema.virtual('isCancellable').get(function () {
  const showTime = this.showDetails?.showTime;
  if (this.status !== 'confirmed' || !showTime) return false;

  // Can cancel up to 2 hours before show
  const twoHoursBefore = new Date(showTime.getTime() - 2 * 60 * 60 * 1000);
  return new Date() < twoHoursBefore;
});

// Check if booking is past
bookingSchema.virtual('isPast').get(function () {
  const showTime = this.showDetails?.showTime;
  return Boolean(showTime) && showTime < new Date();
});

// Seat labels as array
bookingSchema.virtual('seatLabels').get(function () {
  return (this.seats || []).map((s) => s.seatLabel).join(', ');
});

// =====================================
// Middleware (Hooks)
// =====================================

// Generate the booking number before validation, because the field is required
bookingSchema.pre('validate', function () {
  if (this.isNew && !this.bookingNumber) {
    this.bookingNumber = generateReference('BKG', 6);
  }
});

// Set expiry for pending bookings
bookingSchema.pre('save', function (next) {
  if (this.isNew && this.status === 'pending' && !this.expiresAt) {
    // Expire after 10 minutes
    this.expiresAt = new Date(Date.now() + 10 * 60 * 1000);
  }
  next();
});

// Remove expiry when booking is confirmed
bookingSchema.pre('save', function (next) {
  if (this.isModified('status') && this.status === 'confirmed') {
    this.expiresAt = undefined;
  }
  next();
});

// =====================================
// Instance Methods
// =====================================

/**
 * Confirm booking (after successful payment)
 * @param {string} paymentId - Payment ID
 * @returns {Promise<Booking>}
 */
bookingSchema.methods.confirm = async function (paymentId) {
  this.status = 'confirmed';
  this.payment = paymentId;
  this.expiresAt = undefined;
  return this.save();
};

/**
 * Cancel booking
 * @param {string} userId - User cancelling
 * @param {string} reason - Cancellation reason
 * @returns {Promise<Booking>}
 */
bookingSchema.methods.cancel = async function (userId, reason) {
  if (!this.isCancellable) {
    throw new Error('Booking cannot be cancelled');
  }

  this.status = 'cancelled';
  this.cancellation = {
    cancelledAt: new Date(),
    cancelledBy: userId,
    reason,
    refundAmount: this.pricing.total,
    refundStatus: 'pending',
  };

  return this.save();
};

/**
 * Mark as expired
 * @returns {Promise<Booking>}
 */
bookingSchema.methods.expire = async function () {
  this.status = 'expired';
  return this.save();
};

/**
 * Check-in booking (at cinema)
 * @returns {Promise<Booking>}
 */
bookingSchema.methods.checkIn = async function () {
  if (this.status !== 'confirmed') {
    throw new Error('Only confirmed bookings can be checked in');
  }

  if (this.isPast) {
    throw new Error('Cannot check in for past shows');
  }

  this.checkedIn = true;
  this.checkedInAt = new Date();
  return this.save();
};

/**
 * Mark booking as completed (after show ends)
 * @returns {Promise<Booking>}
 */
bookingSchema.methods.complete = async function () {
  if (this.status === 'confirmed') {
    this.status = 'completed';
    return this.save();
  }
};

/**
 * Add note to booking
 * @param {string} userId - User adding note
 * @param {string} note - Note content
 * @returns {Promise<Booking>}
 */
bookingSchema.methods.addNote = async function (userId, note) {
  this.notes.push({
    addedBy: userId,
    note,
    addedAt: new Date(),
  });
  return this.save();
};

/**
 * Generate ticket data for QR code
 * @returns {Object}
 */
bookingSchema.methods.generateTicketData = function () {
  return {
    bookingNumber: this.bookingNumber,
    userId: this.user,
    showId: this.show,
    seats: this.seats.map((s) => s.seatLabel),
    showTime: this.showDetails.showTime,
    cinema: this.showDetails.cinemaName,
    movie: this.showDetails.movieTitle,
  };
};

// =====================================
// Static Methods
// =====================================

/**
 * Find booking by booking number
 * @param {string} bookingNumber
 * @returns {Promise<Booking>}
 */
bookingSchema.statics.findByBookingNumber = function (bookingNumber) {
  return this.findOne({ bookingNumber }).populate('user show payment');
};

/**
 * Find user's bookings
 * @param {string} userId
 * @param {Object} options
 * @returns {Promise<Booking[]>}
 */
bookingSchema.statics.findByUser = function (userId, options = {}) {
  const query = { user: userId };

  if (options.status) {
    query.status = options.status;
  }

  return this.find(query)
    .sort({ createdAt: -1 })
    .populate('show')
    .limit(options.limit || 50);
};

/**
 * Find show's bookings
 * @param {string} showId
 * @returns {Promise<Booking[]>}
 */
bookingSchema.statics.findByShow = function (showId) {
  return this.find({ show: showId, status: 'confirmed' })
    .populate('user')
    .sort({ createdAt: -1 });
};

/**
 * Get upcoming bookings for user
 * @param {string} userId
 * @returns {Promise<Booking[]>}
 */
bookingSchema.statics.getUpcoming = function (userId) {
  return this.find({
    user: userId,
    status: 'confirmed',
    'showDetails.showTime': { $gt: new Date() },
  })
    .sort({ 'showDetails.showTime': 1 })
    .populate('show');
};

/**
 * Get past bookings for user
 * @param {string} userId
 * @returns {Promise<Booking[]>}
 */
bookingSchema.statics.getPast = function (userId) {
  return this.find({
    user: userId,
    status: { $in: ['confirmed', 'completed'] },
    'showDetails.showTime': { $lt: new Date() },
  })
    .sort({ 'showDetails.showTime': -1 })
    .limit(20);
};

/**
 * Expire pending bookings (cleanup job)
 * @returns {Promise<void>}
 */
bookingSchema.statics.expirePendingBookings = async function () {
  const now = new Date();

  await this.updateMany(
    {
      status: 'pending',
      expiresAt: { $lt: now },
    },
    {
      $set: { status: 'expired' },
    }
  );
};

/**
 * Complete past bookings (cleanup job)
 * @returns {Promise<void>}
 */
bookingSchema.statics.completePastBookings = async function () {
  const now = new Date();

  await this.updateMany(
    {
      status: 'confirmed',
      'showDetails.showTime': { $lt: now },
      checkedIn: true,
    },
    {
      $set: { status: 'completed' },
    }
  );

  // Mark no-shows
  await this.updateMany(
    {
      status: 'confirmed',
      'showDetails.showTime': { $lt: now },
      checkedIn: false,
    },
    {
      $set: { status: 'no_show' },
    }
  );
};

const Booking = mongoose.model('Booking', bookingSchema);

module.exports = Booking;
