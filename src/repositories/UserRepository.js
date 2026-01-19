const BaseRepository = require('./BaseRepository');
const User = require('../models/User.model');
const { ConflictError } = require('../utils/errors');

/**
 * User Repository
 * Handles all User model database operations
 */
class UserRepository extends BaseRepository {
  constructor() {
    super(User);
  }

  /**
   * Find user by email (including password)
   * @param {string} email
   * @returns {Promise<User>}
   */
  async findByEmailWithPassword(email) {
    return this.model.findOne({ email: email.toLowerCase() }).select('+password');
  }

  /**
   * Find user by phone (including password)
   * @param {string} phone
   * @returns {Promise<User>}
   */
  async findByPhoneWithPassword(phone) {
    return this.model.findOne({ phone }).select('+password');
  }

  /**
   * Check if email already exists
   * @param {string} email
   * @returns {Promise<boolean>}
   */
  async emailExists(email) {
    return this.exists({ email: email.toLowerCase() });
  }

  /**
   * Check if phone already exists
   * @param {string} phone
   * @returns {Promise<boolean>}
   */
  async phoneExists(phone) {
    return this.exists({ phone });
  }

  /**
   * Create user with validation
   * @param {Object} userData
   * @returns {Promise<User>}
   */
  async createUser(userData) {
    // Check for existing email
    if (await this.emailExists(userData.email)) {
      throw new ConflictError('Email already registered');
    }

    // Check for existing phone
    if (await this.phoneExists(userData.phone)) {
      throw new ConflictError('Phone number already registered');
    }

    // Create user
    return this.create(userData);
  }

  /**
   * Update user's refresh tokens
   * @param {string} userId
   * @param {string} refreshToken
   * @param {Date} expiresAt
   * @returns {Promise<User>}
   */
  async addRefreshToken(userId, refreshToken, expiresAt) {
    return this.model.findByIdAndUpdate(
      userId,
      {
        $push: {
          refreshTokens: {
            token: refreshToken,
            createdAt: new Date(),
            expiresAt,
          },
        },
      },
      { new: true }
    );
  }

  /**
   * Remove refresh token
   * @param {string} userId
   * @param {string} refreshToken
   * @returns {Promise<User>}
   */
  async removeRefreshToken(userId, refreshToken) {
    return this.model.findByIdAndUpdate(
      userId,
      {
        $pull: {
          refreshTokens: { token: refreshToken },
        },
      },
      { new: true }
    );
  }

  /**
   * Remove all refresh tokens (logout from all devices)
   * @param {string} userId
   * @returns {Promise<User>}
   */
  async removeAllRefreshTokens(userId) {
    return this.model.findByIdAndUpdate(
      userId,
      {
        $set: { refreshTokens: [] },
      },
      { new: true }
    );
  }

  /**
   * Verify refresh token exists
   * @param {string} userId
   * @param {string} refreshToken
   * @returns {Promise<boolean>}
   */
  async verifyRefreshToken(userId, refreshToken) {
    const user = await this.model.findOne({
      _id: userId,
      'refreshTokens.token': refreshToken,
    });

    return !!user;
  }

  /**
   * Update last login timestamp
   * @param {string} userId
   * @returns {Promise<User>}
   */
  async updateLastLogin(userId) {
    return this.model.findByIdAndUpdate(
      userId,
      {
        $set: { lastLogin: new Date() },
      },
      { new: true }
    );
  }

  /**
   * Get users by role
   * @param {string} role
   * @param {Object} options
   * @returns {Promise<User[]>}
   */
  async findByRole(role, options = {}) {
    return this.findAll({ role }, options);
  }

  /**
   * Update user profile
   * @param {string} userId
   * @param {Object} updates
   * @returns {Promise<User>}
   */
  async updateProfile(userId, updates) {
    // Prevent updating sensitive fields
    const allowedUpdates = [
      'firstName',
      'lastName',
      'dateOfBirth',
      'gender',
      'avatar',
      'preferredLanguage',
      'preferredCinemas',
    ];

    const filteredUpdates = {};
    Object.keys(updates).forEach((key) => {
      if (allowedUpdates.includes(key)) {
        filteredUpdates[key] = updates[key];
      }
    });

    return this.updateById(userId, filteredUpdates);
  }

  /**
   * Change password
   * @param {string} userId
   * @param {string} newPassword
   * @returns {Promise<User>}
   */
  async changePassword(userId, newPassword) {
    const user = await this.findById(userId);
    user.password = newPassword; // Will be hashed by pre-save hook
    user.passwordChangedAt = Date.now();
    return user.save();
  }

  /**
   * Deactivate user account
   * @param {string} userId
   * @returns {Promise<User>}
   */
  async deactivateAccount(userId) {
    return this.updateById(userId, { isActive: false });
  }

  /**
   * Activate user account
   * @param {string} userId
   * @returns {Promise<User>}
   */
  async activateAccount(userId) {
    return this.updateById(userId, {
      isActive: true,
      loginAttempts: 0,
      lockUntil: null,
    });
  }

  /**
   * Mark email as verified
   * @param {string} userId
   * @returns {Promise<User>}
   */
  async verifyEmail(userId) {
    return this.updateById(userId, { isEmailVerified: true });
  }

  /**
   * Mark phone as verified
   * @param {string} userId
   * @returns {Promise<User>}
   */
  async verifyPhone(userId) {
    return this.updateById(userId, { isPhoneVerified: true });
  }

  /**
   * Get user statistics
   * @returns {Promise<Object>}
   */
  async getStatistics() {
    return this.model.aggregate([
      {
        $group: {
          _id: '$role',
          count: { $sum: 1 },
          active: {
            $sum: { $cond: ['$isActive', 1, 0] },
          },
        },
      },
    ]);
  }

  /**
   * Search users by name or email
   * @param {string} query
   * @param {Object} options
   * @returns {Promise<User[]>}
   */
  async search(query, options = {}) {
    const searchRegex = new RegExp(query, 'i');

    return this.findAll(
      {
        $or: [
          { firstName: searchRegex },
          { lastName: searchRegex },
          { email: searchRegex },
        ],
      },
      options
    );
  }
}

module.exports = new UserRepository();
