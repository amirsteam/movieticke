const mongoose = require('mongoose');

/**
 * Movie Schema
 *
 * Relationship Strategy:
 * - Standalone collection (no embedding in other models)
 * - Shows reference Movie (one-to-many)
 * - Stores rich metadata including Nepali-specific fields
 *
 * Why standalone?
 * - Movies are reused across multiple shows and cinemas
 * - Frequent queries for movie listings
 * - Movie data changes independently of shows
 * - Enables efficient movie catalog management
 * - Single source of truth for movie information
 */

const movieSchema = new mongoose.Schema(
  {
    // Basic Information
    title: {
      type: String,
      required: [true, 'Movie title is required'],
      trim: true,
      maxlength: [200, 'Title cannot exceed 200 characters'],
    },
    titleNepali: {
      type: String,
      trim: true,
      maxlength: [200, 'Nepali title cannot exceed 200 characters'],
    },
    description: {
      type: String,
      required: [true, 'Description is required'],
      maxlength: [2000, 'Description cannot exceed 2000 characters'],
    },
    descriptionNepali: {
      type: String,
      maxlength: [2000, 'Nepali description cannot exceed 2000 characters'],
    },

    // Movie Metadata
    duration: {
      type: Number,
      required: [true, 'Duration is required'],
      min: [1, 'Duration must be at least 1 minute'],
      // Duration in minutes
    },
    releaseDate: {
      type: Date,
      required: [true, 'Release date is required'],
    },
    language: {
      type: String,
      required: [true, 'Language is required'],
      enum: [
        'Nepali',
        'Hindi',
        'English',
        'Newari',
        'Maithili',
        'Other',
      ],
    },
    subtitles: [
      {
        type: String,
        enum: ['English', 'Nepali', 'Hindi', 'None'],
      },
    ],

    // Classification
    genre: [
      {
        type: String,
        required: true,
        enum: [
          'Action',
          'Comedy',
          'Drama',
          'Horror',
          'Romance',
          'Thriller',
          'Sci-Fi',
          'Documentary',
          'Animation',
          'Musical',
          'Historical',
          'Social',
        ],
      },
    ],
    rating: {
      type: String,
      required: true,
      enum: {
        values: ['U', 'U/A', 'A', 'S'], // Universal, Universal/Adult, Adult, Special (Nepal Film Censor Board)
        message: '{VALUE} is not a valid rating',
      },
      default: 'U',
    },

    // Production Details
    director: {
      type: String,
      required: [true, 'Director name is required'],
    },
    cast: [
      {
        name: String,
        role: String,
        image: String,
      },
    ],
    producers: [String],
    productionHouse: String,
    country: {
      type: String,
      default: 'Nepal',
    },

    // Media Assets
    poster: {
      type: String,
      required: [true, 'Poster image is required'],
      // URL to poster image
    },
    banner: String, // Wide banner for hero sections
    trailer: String, // YouTube/video URL
    gallery: [String], // Additional images

    // Status
    status: {
      type: String,
      enum: {
        values: ['coming_soon', 'now_showing', 'ended', 'archived'],
        message: '{VALUE} is not a valid status',
      },
      default: 'coming_soon',
    },
    isActive: {
      type: Boolean,
      default: true,
    },
    isFeatured: {
      type: Boolean,
      default: false,
    },

    // Business Metrics
    popularity: {
      type: Number,
      default: 0,
      min: 0,
    },
    totalBookings: {
      type: Number,
      default: 0,
      min: 0,
    },
    averageRating: {
      type: Number,
      default: 0,
      min: 0,
      max: 5,
    },
    totalReviews: {
      type: Number,
      default: 0,
      min: 0,
    },

    // SEO & Metadata
    slug: {
      type: String,
      unique: true,
      lowercase: true,
    },
    tags: [String],
    metaDescription: String,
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

movieSchema.index({ title: 1 });
movieSchema.index({ slug: 1 });
movieSchema.index({ status: 1, isActive: 1 });
movieSchema.index({ releaseDate: -1 });
movieSchema.index({ genre: 1 });
movieSchema.index({ language: 1 });
movieSchema.index({ popularity: -1 });
movieSchema.index({ isFeatured: 1, status: 1 });
movieSchema.index({ createdAt: -1 });

// Text search index for title and description
movieSchema.index({
  title: 'text',
  titleNepali: 'text',
  description: 'text',
  tags: 'text',
});

// =====================================
// Virtual Fields
// =====================================

// Virtual populate for shows
movieSchema.virtual('shows', {
  ref: 'Show',
  localField: '_id',
  foreignField: 'movie',
});

// Virtual for duration in hours and minutes
movieSchema.virtual('durationFormatted').get(function () {
  const hours = Math.floor(this.duration / 60);
  const minutes = this.duration % 60;
  return hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`;
});

// Virtual for checking if movie is currently showing
movieSchema.virtual('isNowShowing').get(function () {
  return this.status === 'now_showing' && this.isActive;
});

// Virtual for checking if movie is upcoming
movieSchema.virtual('isComingSoon').get(function () {
  return this.status === 'coming_soon' && this.releaseDate > new Date();
});

// =====================================
// Middleware (Hooks)
// =====================================

// Generate slug before saving
movieSchema.pre('save', function (next) {
  if (this.isModified('title') && !this.slug) {
    this.slug = this.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '');

    // Add ID suffix to ensure uniqueness
    if (this._id) {
      this.slug = `${this.slug}-${this._id.toString().slice(-6)}`;
    }
  }
  next();
});

// Update status based on release date
movieSchema.pre('save', function (next) {
  const now = new Date();
  const releaseDate = new Date(this.releaseDate);

  // Auto-update status if coming soon movie has been released
  if (this.status === 'coming_soon' && releaseDate <= now) {
    this.status = 'now_showing';
  }

  next();
});

// Default query: only active movies
movieSchema.pre(/^find/, function (next) {
  if (!this.getOptions().includeInactive) {
    this.find({ isActive: { $ne: false } });
  }
  next();
});

// =====================================
// Instance Methods
// =====================================

/**
 * Increment total bookings count
 * @param {number} count - Number to increment by
 * @returns {Promise<void>}
 */
movieSchema.methods.incrementBookings = async function (count = 1) {
  this.totalBookings += count;
  this.popularity += count * 2; // Bookings contribute more to popularity
  return this.save();
};

/**
 * Update average rating
 * @param {number} newRating - New rating value
 * @returns {Promise<void>}
 */
movieSchema.methods.updateRating = async function (newRating) {
  const totalRating = this.averageRating * this.totalReviews;
  this.totalReviews += 1;
  this.averageRating = (totalRating + newRating) / this.totalReviews;
  return this.save();
};

/**
 * Check if movie is bookable
 * @returns {boolean}
 */
movieSchema.methods.isBookable = function () {
  return this.isActive && this.status === 'now_showing';
};

// =====================================
// Static Methods
// =====================================

/**
 * Find movie by slug
 * @param {string} slug
 * @returns {Promise<Movie>}
 */
movieSchema.statics.findBySlug = function (slug) {
  return this.findOne({ slug });
};

/**
 * Get featured movies
 * @param {number} limit
 * @returns {Promise<Movie[]>}
 */
movieSchema.statics.getFeatured = function (limit = 10) {
  return this.find({ isFeatured: true, status: 'now_showing' })
    .sort({ popularity: -1 })
    .limit(limit);
};

/**
 * Get now showing movies
 * @param {Object} options - Query options
 * @returns {Promise<Movie[]>}
 */
movieSchema.statics.getNowShowing = function (options = {}) {
  return this.find({ status: 'now_showing' })
    .sort({ popularity: -1, releaseDate: -1 })
    .limit(options.limit || 20);
};

/**
 * Get coming soon movies
 * @param {Object} options - Query options
 * @returns {Promise<Movie[]>}
 */
movieSchema.statics.getComingSoon = function (options = {}) {
  return this.find({
    status: 'coming_soon',
    releaseDate: { $gt: new Date() },
  })
    .sort({ releaseDate: 1 })
    .limit(options.limit || 20);
};

/**
 * Search movies by text
 * @param {string} query - Search query
 * @returns {Promise<Movie[]>}
 */
movieSchema.statics.search = function (query) {
  return this.find(
    { $text: { $search: query } },
    { score: { $meta: 'textScore' } }
  ).sort({ score: { $meta: 'textScore' } });
};

const Movie = mongoose.model('Movie', movieSchema);

module.exports = Movie;
