const mongoose = require('mongoose');
const softDelete = require('./plugins/softDelete');
const { slugify } = require('../utils/slug');

/** [longitude, latitude] within valid ranges. */
const isLngLat = (value) =>
  Array.isArray(value) &&
  value.length === 2 &&
  value.every((n) => typeof n === 'number' && Number.isFinite(n)) &&
  Math.abs(value[0]) <= 180 &&
  Math.abs(value[1]) <= 90;

const pointSchema = new mongoose.Schema(
  {
    type: { type: String, enum: ['Point'], default: 'Point', required: true },
    coordinates: {
      type: [Number],
      validate: {
        validator: isLngLat,
        message: 'coordinates must be [longitude, latitude] with longitude in -180..180 and latitude in -90..90',
      },
    },
  },
  { _id: false }
);

/**
 * Cinema Schema (Theater/Multiplex)
 *
 * Relationship Strategy:
 * - Standalone collection
 * - Halls are embedded (composition relationship)
 * - Shows reference Cinema (one-to-many)
 *
 * Why embed Halls?
 * - Halls belong exclusively to one cinema (strong ownership)
 * - Halls are always accessed in context of their cinema
 * - Limited number of halls per cinema (usually 1-10)
 * - Simplifies queries (get cinema with all its halls)
 * - No need to query halls independently
 *
 * Why NOT embed Shows?
 * - Shows are temporal and numerous (100s-1000s)
 * - Shows need independent queries (by movie, by time, etc.)
 * - Would make Cinema documents too large
 * - Shows reference both Cinema AND Movie
 */

const cinemaSchema = new mongoose.Schema(
  {
    // Basic Information
    name: {
      type: String,
      required: [true, 'Cinema name is required'],
      trim: true,
      maxlength: [100, 'Cinema name cannot exceed 100 characters'],
    },
    nameNepali: {
      type: String,
      trim: true,
      maxlength: [100, 'Nepali name cannot exceed 100 characters'],
    },
    slug: {
      type: String,
      unique: true,
      lowercase: true,
    },

    // Location (Nepal-specific)
    location: {
      address: {
        type: String,
        required: [true, 'Address is required'],
      },
      city: {
        type: String,
        required: [true, 'City is required'],
        enum: [
          'Kathmandu',
          'Lalitpur',
          'Bhaktapur',
          'Pokhara',
          'Biratnagar',
          'Birgunj',
          'Dharan',
          'Bharatpur',
          'Hetauda',
          'Janakpur',
          'Butwal',
          'Nepalgunj',
          'Dhangadhi',
          'Other',
        ],
      },
      province: {
        type: String,
        enum: [
          'Koshi',
          'Madhesh',
          'Bagmati',
          'Gandaki',
          'Lumbini',
          'Karnali',
          'Sudurpashchim',
        ],
      },
      landmark: String,
      // Optional GeoJSON point. Absent unless set: an empty Point breaks the 2dsphere index.
      coordinates: {
        type: pointSchema,
        default: undefined,
      },
    },

    // Contact Information
    contact: {
      phone: {
        type: String,
        required: [true, 'Phone number is required'],
      },
      email: String,
      website: String,
    },

    // Facilities & Amenities
    facilities: [
      {
        type: String,
        enum: [
          'parking',
          'food_court',
          '3d_capability',
          'wheelchair_accessible',
          'restrooms',
          'atm',
          'online_booking',
          'card_payment',
          'mobile_payment',
        ],
      },
    ],

    // Media
    images: [String],
    logo: String,

    // Status
    isActive: {
      type: Boolean,
      default: true,
    },
    isFeatured: {
      type: Boolean,
      default: false,
    },

    // Business Information
    operatingHours: {
      opens: String, // e.g., "09:00"
      closes: String, // e.g., "23:00"
    },
    pricing: {
      basePrice: {
        type: Number,
        min: 0,
        default: 0,
      },
      // Actual pricing will be per show/hall
    },

    // Metadata
    description: String,
    descriptionNepali: String,
    rating: {
      type: Number,
      default: 0,
      min: 0,
      max: 5,
    },
    totalReviews: {
      type: Number,
      default: 0,
    },

    // Manager/Owner (for cinema_manager role)
    manager: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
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

cinemaSchema.index({ 'location.city': 1, isActive: 1 });
cinemaSchema.index({ 'location.coordinates': '2dsphere' });
cinemaSchema.index({ isFeatured: 1, isActive: 1 });
cinemaSchema.index({ name: 1 });

// Text search (GET /cinemas?q=). 'none' = no English stemming, for Nepali place names.
cinemaSchema.index(
  {
    name: 'text',
    nameNepali: 'text',
    'location.address': 'text',
    'location.city': 'text',
  },
  {
    name: 'cinema_text_search',
    default_language: 'none',
    language_override: 'textSearchLanguage',
    weights: { name: 10, nameNepali: 10, 'location.city': 3, 'location.address': 2 },
  }
);

// =====================================
// Virtual Fields
// =====================================

// Virtual populate for halls (stored in separate collection for flexibility)
cinemaSchema.virtual('halls', {
  ref: 'Hall',
  localField: '_id',
  foreignField: 'cinema',
});

// Virtual populate for shows
cinemaSchema.virtual('shows', {
  ref: 'Show',
  localField: '_id',
  foreignField: 'cinema',
});

// Full address formatted
cinemaSchema.virtual('fullAddress').get(function () {
  if (!this.location?.address) return undefined;
  return [this.location.address, this.location.city].filter(Boolean).join(', ');
});

// =====================================
// Middleware (Hooks)
// =====================================

// Fallback slug for documents created outside CinemaService (which assigns readable,
// de-duplicated "name-city" slugs): name, city and the id suffix.
cinemaSchema.pre('validate', function () {
  if (!this.slug && this.name) {
    const base = slugify(`${this.name} ${this.location?.city || ''}`, { fallback: 'cinema' });
    this.slug = `${base}-${this._id.toString().slice(-6)}`;
  }
});

// Soft delete: find*/countDocuments hide inactive cinemas unless { includeInactive: true }
cinemaSchema.plugin(softDelete);

// =====================================
// Instance Methods
// =====================================

/**
 * Update cinema rating
 * @param {number} newRating - New rating value
 * @returns {Promise<void>}
 */
cinemaSchema.methods.updateRating = async function (newRating) {
  const totalRating = this.rating * this.totalReviews;
  this.totalReviews += 1;
  this.rating = (totalRating + newRating) / this.totalReviews;
  return this.save();
};

/**
 * Check if cinema is operational
 * @returns {boolean}
 */
cinemaSchema.methods.isOperational = function () {
  return this.isActive;
};

/**
 * Get distance from given coordinates
 * @param {number} longitude
 * @param {number} latitude
 * @returns {Promise<number>} Distance in meters
 */
cinemaSchema.methods.getDistanceFrom = async function (longitude, latitude) {
  if (!this.location.coordinates?.coordinates) {
    return null;
  }

  const [cinemaLong, cinemaLat] = this.location.coordinates.coordinates;

  // Haversine formula for distance calculation
  const R = 6371e3; // Earth's radius in meters
  const φ1 = (cinemaLat * Math.PI) / 180;
  const φ2 = (latitude * Math.PI) / 180;
  const Δφ = ((latitude - cinemaLat) * Math.PI) / 180;
  const Δλ = ((longitude - cinemaLong) * Math.PI) / 180;

  const a =
    Math.sin(Δφ / 2) * Math.sin(Δφ / 2) +
    Math.cos(φ1) * Math.cos(φ2) * Math.sin(Δλ / 2) * Math.sin(Δλ / 2);

  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

  return R * c; // Distance in meters
};

// =====================================
// Static Methods
// =====================================

/**
 * Find cinema by slug
 * @param {string} slug
 * @returns {Promise<Cinema>}
 */
cinemaSchema.statics.findBySlug = function (slug) {
  return this.findOne({ slug }).populate('halls');
};

/**
 * Find cinemas by city
 * @param {string} city
 * @returns {Promise<Cinema[]>}
 */
cinemaSchema.statics.findByCity = function (city) {
  return this.find({ 'location.city': city, isActive: true }).sort({ name: 1 });
};

/**
 * Find nearby cinemas using geospatial query
 * @param {number} longitude
 * @param {number} latitude
 * @param {number} radiusInKm - Search radius in kilometers
 * @returns {Promise<Cinema[]>}
 */
cinemaSchema.statics.findNearby = function (
  longitude,
  latitude,
  radiusInKm = 10
) {
  return this.find({
    'location.coordinates': {
      $near: {
        $geometry: {
          type: 'Point',
          coordinates: [longitude, latitude],
        },
        $maxDistance: radiusInKm * 1000, // Convert to meters
      },
    },
  });
};

/**
 * Get featured cinemas
 * @param {number} limit
 * @returns {Promise<Cinema[]>}
 */
cinemaSchema.statics.getFeatured = function (limit = 10) {
  return this.find({ isFeatured: true })
    .sort({ rating: -1 })
    .limit(limit)
    .populate('halls');
};

/**
 * Search cinemas by text
 * @param {string} query
 * @returns {Promise<Cinema[]>}
 */
cinemaSchema.statics.search = function (query) {
  return this.find(
    { $text: { $search: query } },
    { score: { $meta: 'textScore' } }
  ).sort({ score: { $meta: 'textScore' } });
};

const Cinema = mongoose.model('Cinema', cinemaSchema);

module.exports = Cinema;
