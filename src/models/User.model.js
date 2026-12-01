const mongoose = require('mongoose');
const softDelete = require('./plugins/softDelete');
const bcrypt = require('bcryptjs');
const config = require('../config');

/**
 * User Schema
 *
 * Relationship Strategy:
 * - Standalone collection (no embedding)
 * - Bookings reference User (one-to-many)
 * - Auth tokens stored here for session management
 *
 * Why standalone?
 * - Users are frequently queried independently
 * - User authentication needs to be fast
 * - Profile updates shouldn't affect bookings
 * - Enables efficient user management
 */

const SENSITIVE_FIELDS = [
  'password',
  'refreshTokens',
  'passwordResetToken',
  'passwordResetExpires',
  'emailVerificationToken',
  'emailVerificationExpires',
];

const userSchema = new mongoose.Schema(
  {
    // Basic Information
    firstName: {
      type: String,
      required: [true, 'First name is required'],
      trim: true,
      maxlength: [50, 'First name cannot exceed 50 characters'],
    },
    lastName: {
      type: String,
      required: [true, 'Last name is required'],
      trim: true,
      maxlength: [50, 'Last name cannot exceed 50 characters'],
    },
    email: {
      type: String,
      required: [true, 'Email is required'],
      unique: true,
      lowercase: true,
      trim: true,
      // Lenient shape check only (something@domain.tld). Joi validates the format at the API.
      match: [/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'Please provide a valid email'],
    },
    phone: {
      type: String,
      required: [true, 'Phone number is required'],
      unique: true,
      match: [/^(98|97)\d{8}$/, 'Please provide a valid Nepali phone number'],
    },

    // Authentication
    password: {
      type: String,
      required: [true, 'Password is required'],
      minlength: [8, 'Password must be at least 8 characters'],
      select: false, // Don't return password in queries by default
    },
    passwordChangedAt: Date,
    // One-time link tokens: only the SHA-256 hash is stored, never the token itself.
    passwordResetToken: { type: String, select: false },
    passwordResetExpires: { type: Date, select: false },
    emailVerificationToken: { type: String, select: false },
    emailVerificationExpires: { type: Date, select: false },

    // Role & Status
    role: {
      type: String,
      enum: {
        values: ['customer', 'admin', 'cinema_manager'],
        message: '{VALUE} is not a valid role',
      },
      default: 'customer',
    },
    isActive: {
      type: Boolean,
      default: true,
    },
    isEmailVerified: {
      type: Boolean,
      default: false,
    },
    isPhoneVerified: {
      type: Boolean,
      default: false,
    },

    // Profile
    dateOfBirth: Date,
    gender: {
      type: String,
      enum: ['male', 'female', 'other', 'prefer_not_to_say'],
    },
    avatar: String,

    // Preferences (Nepali context)
    preferredLanguage: {
      type: String,
      enum: ['en', 'ne'], // English, Nepali
      default: 'ne',
    },
    preferredCinemas: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Cinema',
      },
    ],

    // Session Management: one entry per active refresh token (SHA-256 hash, never the
    // token). Hidden from queries unless selected with '+refreshTokens'.
    refreshTokens: {
      type: [
        {
          _id: false,
          tokenHash: { type: String, required: true },
          createdAt: { type: Date, default: Date.now },
          expiresAt: { type: Date, required: true },
        },
      ],
      select: false,
    },

    // Metadata
    lastLogin: Date,
    loginAttempts: {
      type: Number,
      default: 0,
    },
    lockUntil: Date,
  },
  {
    timestamps: true, // Adds createdAt and updatedAt
    toJSON: {
      virtuals: true,
      // Defense in depth: never serialize secrets, even when they were selected.
      transform: (doc, ret) => {
        SENSITIVE_FIELDS.forEach((field) => delete ret[field]);
        return ret;
      },
    },
    toObject: { virtuals: true },
  }
);

// =====================================
// Indexes
// =====================================

userSchema.index({ role: 1, isActive: 1 });
userSchema.index({ createdAt: -1 });

// =====================================
// Virtual Fields
// =====================================

userSchema.virtual('fullName').get(function () {
  return `${this.firstName} ${this.lastName}`;
});

// Virtual populate for bookings
userSchema.virtual('bookings', {
  ref: 'Booking',
  localField: '_id',
  foreignField: 'user',
});

// Check if account is locked
userSchema.virtual('isLocked').get(function () {
  return !!(this.lockUntil && this.lockUntil > Date.now());
});

// =====================================
// Middleware (Hooks)
// =====================================

// Hash password before saving
userSchema.pre('save', async function (next) {
  // Only hash if password is modified
  if (!this.isModified('password')) return next();

  // Hash password with the configured bcrypt cost (BCRYPT_ROUNDS, default 12)
  this.password = await bcrypt.hash(this.password, config.security.bcryptRounds);

  // Set password changed timestamp
  if (!this.isNew) {
    this.passwordChangedAt = Date.now() - 1000; // Subtract 1 sec to handle JWT timing
  }

  next();
});

// Soft delete: find*/countDocuments hide inactive users unless { includeInactive: true }
userSchema.plugin(softDelete);

// =====================================
// Instance Methods
// =====================================

/**
 * Compare provided password with stored hash
 * @param {string} candidatePassword - Password to check
 * @returns {Promise<boolean>}
 */
userSchema.methods.comparePassword = async function (candidatePassword) {
  return await bcrypt.compare(candidatePassword, this.password);
};

/**
 * Check if password was changed after JWT was issued
 * @param {number} JWTTimestamp - JWT issued timestamp
 * @returns {boolean}
 */
userSchema.methods.changedPasswordAfter = function (JWTTimestamp) {
  if (this.passwordChangedAt) {
    const changedTimestamp = parseInt(
      this.passwordChangedAt.getTime() / 1000,
      10
    );
    return JWTTimestamp < changedTimestamp;
  }
  return false;
};

/**
 * Increment login attempts and lock if necessary
 * @returns {Promise<void>}
 */
userSchema.methods.incLoginAttempts = async function () {
  // Reset attempts if lock has expired
  if (this.lockUntil && this.lockUntil < Date.now()) {
    return this.updateOne({
      $set: { loginAttempts: 1 },
      $unset: { lockUntil: 1 },
    });
  }

  const updates = { $inc: { loginAttempts: 1 } };

  // Lock account after 5 failed attempts for 2 hours
  const maxAttempts = 5;
  const lockTime = 2 * 60 * 60 * 1000; // 2 hours

  if (this.loginAttempts + 1 >= maxAttempts && !this.isLocked) {
    updates.$set = { lockUntil: Date.now() + lockTime };
  }

  return this.updateOne(updates);
};

/**
 * Reset login attempts
 * @returns {Promise<void>}
 */
userSchema.methods.resetLoginAttempts = async function () {
  return this.updateOne({
    $set: { loginAttempts: 0, lastLogin: Date.now() },
    $unset: { lockUntil: 1 },
  });
};

// =====================================
// Static Methods
// =====================================

/**
 * Find user by email (case-insensitive)
 * @param {string} email
 * @returns {Promise<User>}
 */
userSchema.statics.findByEmail = function (email) {
  return this.findOne({ email: email.toLowerCase() });
};

/**
 * Find user by phone
 * @param {string} phone
 * @returns {Promise<User>}
 */
userSchema.statics.findByPhone = function (phone) {
  return this.findOne({ phone });
};

const User = mongoose.model('User', userSchema);

module.exports = User;
