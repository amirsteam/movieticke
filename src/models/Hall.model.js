const mongoose = require('mongoose');
const softDelete = require('./plugins/softDelete');

/**
 * Hall Schema (Screen/Auditorium within a Cinema)
 *
 * Relationship Strategy:
 * - Separate collection (NOT embedded in Cinema)
 * - References Cinema (many-to-one)
 * - Seat layout embedded as subdocument
 * - Shows reference Hall (one-to-many)
 *
 * Why separate collection (not embedded)?
 * - Halls need to be queried independently for shows
 * - Seat layout can be complex and large
 * - Easier to manage hall-specific operations
 * - Better for updates without loading entire cinema
 * - Flexible for future features (hall-specific pricing, etc.)
 *
 * Why embed seat layout?
 * - Seats belong exclusively to the hall
 * - Seat layout is static (rarely changes)
 * - Always accessed together with hall info
 * - Efficient for rendering seat maps
 * - Limited size (typical hall: 100-300 seats)
 */

const seatSchema = new mongoose.Schema(
  {
    row: {
      type: String,
      required: true,
      uppercase: true,
      maxlength: 2,
    },
    number: {
      type: Number,
      required: true,
      min: 1,
    },
    seatLabel: {
      type: String,
      required: true,
      // e.g., "A1", "B5", "C10"
    },
    type: {
      type: String,
      enum: ['regular', 'premium', 'vip', 'couple', 'wheelchair'],
      default: 'regular',
    },
    isActive: {
      type: Boolean,
      default: true,
    },
    // Pricing multiplier for this seat type
    priceMultiplier: {
      type: Number,
      default: 1.0,
      min: 0.5,
      max: 5,
    },
  },
  { _id: false }
);

const hallSchema = new mongoose.Schema(
  {
    // Basic Information
    name: {
      type: String,
      required: [true, 'Hall name is required'],
      trim: true,
      maxlength: [50, 'Hall name cannot exceed 50 characters'],
    },
    hallNumber: {
      type: Number,
      required: true,
      min: 1,
    },

    // Cinema Reference
    cinema: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Cinema',
      required: [true, 'Cinema reference is required'],
      index: true,
    },

    // Hall Specifications
    capacity: {
      type: Number,
      required: [true, 'Capacity is required'],
      min: 1,
    },
    type: {
      type: String,
      enum: ['2d', '3d', 'imax', '4dx', 'standard'],
      default: 'standard',
    },
    screenSize: {
      width: Number, // in feet
      height: Number,
    },

    // Seat Layout (Embedded)
    seatLayout: {
      rows: {
        type: Number,
        required: true,
        min: 1,
      },
      columns: {
        type: Number,
        required: true,
        min: 1,
      },
      seats: [seatSchema],
      aisles: [
        {
          type: String,
          // e.g., ["after-row-D", "after-column-5"]
        },
      ],
    },

    // Pricing
    basePrice: {
      type: Number,
      required: [true, 'Base price is required'],
      min: 0,
    },
    pricing: {
      regular: Number,
      premium: Number,
      vip: Number,
      couple: Number,
      wheelchair: Number,
    },

    // Features
    features: [
      {
        type: String,
        enum: [
          'dolby_atmos',
          'surround_sound',
          'recliner_seats',
          'air_conditioned',
          'wheelchair_accessible',
        ],
      },
    ],

    // Status
    isActive: {
      type: Boolean,
      default: true,
    },
    isMaintenance: {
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

hallSchema.index({ cinema: 1, hallNumber: 1 }, { unique: true });
hallSchema.index({ cinema: 1, isActive: 1 });
hallSchema.index({ type: 1 });

// =====================================
// Virtual Fields
// =====================================

// Virtual populate for shows
hallSchema.virtual('shows', {
  ref: 'Show',
  localField: '_id',
  foreignField: 'hall',
});

// Active seats count
hallSchema.virtual('activeSeatsCount').get(function () {
  if (!this.seatLayout?.seats) return 0;
  return this.seatLayout.seats.filter((seat) => seat.isActive).length;
});

// Hall display name
hallSchema.virtual('displayName').get(function () {
  return `${this.name} (Hall ${this.hallNumber})`;
});

// =====================================
// Middleware (Hooks)
// =====================================

// Validate capacity matches seat count
hallSchema.pre('save', function (next) {
  if (this.seatLayout?.seats) {
    const activeSeats = this.seatLayout.seats.filter(
      (seat) => seat.isActive
    ).length;

    if (this.capacity !== activeSeats) {
      this.capacity = activeSeats;
    }
  }
  next();
});

// Generate seat labels if not provided
hallSchema.pre('save', function (next) {
  if (this.seatLayout?.seats) {
    this.seatLayout.seats.forEach((seat) => {
      if (!seat.seatLabel) {
        seat.seatLabel = `${seat.row}${seat.number}`;
      }
    });
  }
  next();
});

// Soft delete: find*/countDocuments hide inactive halls (and halls under maintenance) unless { includeInactive: true }
hallSchema.plugin(softDelete, { extraFilter: { isMaintenance: false } });

// =====================================
// Instance Methods
// =====================================

/**
 * Get price for specific seat type
 * @param {string} seatType - Type of seat
 * @returns {number} Price
 */
hallSchema.methods.getPriceForSeat = function (seatType) {
  if (this.pricing && this.pricing[seatType]) {
    return this.pricing[seatType];
  }

  // Fallback to base price with multiplier
  const seat = this.seatLayout.seats.find((s) => s.type === seatType);
  const multiplier = seat?.priceMultiplier || 1.0;

  return Math.round(this.basePrice * multiplier);
};

/**
 * Get seat by label
 * @param {string} seatLabel - Seat label (e.g., "A1")
 * @returns {Object|null} Seat object
 */
hallSchema.methods.getSeatByLabel = function (seatLabel) {
  if (!this.seatLayout?.seats) return null;
  return this.seatLayout.seats.find((seat) => seat.seatLabel === seatLabel);
};

/**
 * Check if hall is bookable
 * @returns {boolean}
 */
hallSchema.methods.isBookable = function () {
  return this.isActive && !this.isMaintenance && this.capacity > 0;
};

/**
 * Get seats by type
 * @param {string} type - Seat type
 * @returns {Array} Array of seats
 */
hallSchema.methods.getSeatsByType = function (type) {
  if (!this.seatLayout?.seats) return [];
  return this.seatLayout.seats.filter(
    (seat) => seat.type === type && seat.isActive
  );
};

/**
 * Calculate total price for given seats
 * @param {Array<string>} seatLabels - Array of seat labels
 * @returns {number} Total price
 */
hallSchema.methods.calculatePriceForSeats = function (seatLabels) {
  let total = 0;

  seatLabels.forEach((label) => {
    const seat = this.getSeatByLabel(label);
    if (seat && seat.isActive) {
      total += this.getPriceForSeat(seat.type);
    }
  });

  return total;
};

// =====================================
// Static Methods
// =====================================

/**
 * Find halls by cinema
 * @param {string} cinemaId - Cinema ID
 * @returns {Promise<Hall[]>}
 */
hallSchema.statics.findByCinema = function (cinemaId) {
  return this.find({ cinema: cinemaId }).sort({ hallNumber: 1 });
};

/**
 * Find hall by cinema and hall number
 * @param {string} cinemaId - Cinema ID
 * @param {number} hallNumber - Hall number
 * @returns {Promise<Hall>}
 */
hallSchema.statics.findByCinemaAndNumber = function (cinemaId, hallNumber) {
  return this.findOne({ cinema: cinemaId, hallNumber });
};

/**
 * Get halls with specific features
 * @param {Array<string>} features - Array of features
 * @returns {Promise<Hall[]>}
 */
hallSchema.statics.findByFeatures = function (features) {
  return this.find({ features: { $all: features } }).populate('cinema');
};

/**
 * Generate standard seat layout
 * @param {number} rows - Number of rows
 * @param {number} seatsPerRow - Seats per row
 * @param {Object} options - Layout options
 * @returns {Object} Seat layout
 */
hallSchema.statics.generateSeatLayout = function (
  rows,
  seatsPerRow,
  options = {}
) {
  const seats = [];
  const rowLetters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

  for (let i = 0; i < rows; i++) {
    const row = rowLetters[i] || `${rowLetters[rowLetters.length - 1]}${i - rowLetters.length + 1}`;

    for (let j = 1; j <= seatsPerRow; j++) {
      seats.push({
        row,
        number: j,
        seatLabel: `${row}${j}`,
        type: options.seatType || 'regular',
        isActive: true,
        priceMultiplier: 1.0,
      });
    }
  }

  return {
    rows,
    columns: seatsPerRow,
    seats,
    aisles: options.aisles || [],
  };
};

const Hall = mongoose.model('Hall', hallSchema);

module.exports = Hall;
