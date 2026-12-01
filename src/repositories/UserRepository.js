const BaseRepository = require('./BaseRepository');
const User = require('../models/User.model');
const { ConflictError } = require('../utils/errors');

/** Escape user input for use inside a RegExp. */
const escapeRegex = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Pipeline expression: the user's unexpired sessions, plus `extra`, minus `dropHash`,
 * keeping only the newest `max` (array order is oldest → newest).
 */
const sessionsExpr = ({ now, extra, dropHash, max }) => ({
  $slice: [
    {
      $concatArrays: [
        {
          $filter: {
            input: { $ifNull: ['$refreshTokens', []] },
            cond: {
              $and: [
                { $gt: ['$$this.expiresAt', now] },
                { $ne: ['$$this.tokenHash', dropHash || null] },
              ],
            },
          },
        },
        [extra],
      ],
    },
    -max,
  ],
});

/**
 * User Repository
 * Handles all User model database operations
 */
class UserRepository extends BaseRepository {
  constructor() {
    super(User);
  }

  /**
   * Find an active user by email (including password)
   * @param {string} email
   * @returns {Promise<User|null>}
   */
  async findByEmailWithPassword(email) {
    return this.model.findOne({ email: email.toLowerCase() }).select('+password');
  }

  /**
   * Find an active user by phone (including password)
   * @param {string} phone
   * @returns {Promise<User|null>}
   */
  async findByPhoneWithPassword(phone) {
    return this.model.findOne({ phone }).select('+password');
  }

  /**
   * Check if email is taken (by any user, active or not)
   * @param {string} email
   * @returns {Promise<boolean>}
   */
  async emailExists(email) {
    return this.exists({ email: email.toLowerCase() }, { includeInactive: true });
  }

  /**
   * Check if phone is taken (by any user, active or not)
   * @param {string} phone
   * @returns {Promise<boolean>}
   */
  async phoneExists(phone) {
    return this.exists({ phone }, { includeInactive: true });
  }

  /**
   * Create user, rejecting a taken email or phone with ConflictError
   * @param {Object} userData
   * @returns {Promise<User>}
   */
  async createUser(userData) {
    if (await this.emailExists(userData.email)) {
      throw new ConflictError('Email already registered');
    }

    if (await this.phoneExists(userData.phone)) {
      throw new ConflictError('Phone number already registered');
    }

    return this.create(userData);
  }

  // =====================================
  // Sessions (refresh tokens, stored as SHA-256 hashes)
  // =====================================

  /**
   * Add a session, dropping expired ones and the oldest beyond `maxSessions`. Atomic.
   * @param {string} userId
   * @param {string} tokenHash
   * @param {Date} expiresAt
   * @param {number} maxSessions
   * @returns {Promise<void>}
   */
  async addSession(userId, tokenHash, expiresAt, maxSessions) {
    const now = new Date();
    await this.model.updateOne({ _id: userId }, [
      {
        $set: {
          refreshTokens: sessionsExpr({
            now,
            extra: { tokenHash, createdAt: now, expiresAt },
            max: maxSessions,
          }),
        },
      },
    ]);
  }

  /**
   * Replace an unexpired session with a new one, atomically. Fails (returns false) if
   * the old session is unknown, expired or already rotated, or the user is inactive,
   * so a refresh token can be used exactly once.
   * @returns {Promise<boolean>}
   */
  async rotateSession(userId, oldTokenHash, newTokenHash, expiresAt, maxSessions) {
    const now = new Date();
    const result = await this.model.updateOne(
      {
        _id: userId,
        isActive: { $ne: false },
        refreshTokens: { $elemMatch: { tokenHash: oldTokenHash, expiresAt: { $gt: now } } },
      },
      [
        {
          $set: {
            refreshTokens: sessionsExpr({
              now,
              extra: { tokenHash: newTokenHash, createdAt: now, expiresAt },
              dropHash: oldTokenHash,
              max: maxSessions,
            }),
          },
        },
      ]
    );
    return result.modifiedCount === 1;
  }

  /**
   * Remove one session
   * @param {string} userId
   * @param {string} tokenHash
   */
  async removeSession(userId, tokenHash) {
    await this.model.updateOne({ _id: userId }, { $pull: { refreshTokens: { tokenHash } } });
  }

  /**
   * Remove all sessions (logout from all devices)
   * @param {string} userId
   */
  async removeAllSessions(userId) {
    await this.model.updateOne({ _id: userId }, { $set: { refreshTokens: [] } });
  }

  /**
   * Stored sessions of a user (for tests and admin tooling)
   * @param {string} userId
   * @returns {Promise<Array<{tokenHash: string, createdAt: Date, expiresAt: Date}>>}
   */
  async getSessions(userId) {
    const user = await this.model
      .findById(userId)
      .setOptions({ includeInactive: true })
      .select('+refreshTokens')
      .lean();
    return user ? user.refreshTokens || [] : [];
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
   * Change password (hashed by the pre-save hook, which also sets passwordChangedAt)
   * @param {string} userId
   * @param {string} newPassword
   * @returns {Promise<User>}
   */
  async changePassword(userId, newPassword) {
    const user = await this.findById(userId);
    user.password = newPassword;
    return user.save();
  }

  // =====================================
  // Account status and role (admin)
  // =====================================

  /**
   * Deactivate a user and end all their sessions. Works on already-inactive users.
   * @param {string} userId
   * @returns {Promise<User>}
   */
  async deactivateAccount(userId) {
    return this.updateById(
      userId,
      { $set: { isActive: false, refreshTokens: [] } },
      { includeInactive: true }
    );
  }

  /**
   * Activate a user (also clears a login lock)
   * @param {string} userId
   * @returns {Promise<User>}
   */
  async activateAccount(userId) {
    return this.updateById(
      userId,
      { $set: { isActive: true, loginAttempts: 0 }, $unset: { lockUntil: 1 } },
      { includeInactive: true }
    );
  }

  /**
   * Set a user's role
   * @param {string} userId
   * @param {string} role
   * @returns {Promise<User>}
   */
  async setRole(userId, role) {
    return this.updateById(userId, { $set: { role } }, { includeInactive: true });
  }

  /**
   * Number of active admins
   * @returns {Promise<number>}
   */
  async countActiveAdmins() {
    return this.count({ role: 'admin' });
  }

  // =====================================
  // One-time tokens (email verification, password reset); hashes only
  // =====================================

  async setEmailVerificationToken(userId, tokenHash, expiresAt) {
    await this.model.updateOne(
      { _id: userId },
      { $set: { emailVerificationToken: tokenHash, emailVerificationExpires: expiresAt } }
    );
  }

  /**
   * Find the active user owning an unexpired email verification token
   * @param {string} tokenHash
   * @returns {Promise<User|null>}
   */
  async findByEmailVerificationToken(tokenHash) {
    return this.model.findOne({
      emailVerificationToken: tokenHash,
      emailVerificationExpires: { $gt: new Date() },
    });
  }

  /**
   * Mark email as verified and consume the verification token
   * @param {string} userId
   */
  async verifyEmail(userId) {
    await this.model.updateOne(
      { _id: userId },
      {
        $set: { isEmailVerified: true },
        $unset: { emailVerificationToken: 1, emailVerificationExpires: 1 },
      }
    );
  }

  async setPasswordResetToken(userId, tokenHash, expiresAt) {
    await this.model.updateOne(
      { _id: userId },
      { $set: { passwordResetToken: tokenHash, passwordResetExpires: expiresAt } }
    );
  }

  /**
   * Find the active user owning an unexpired password reset token
   * @param {string} tokenHash
   * @returns {Promise<User|null>}
   */
  async findByPasswordResetToken(tokenHash) {
    return this.model.findOne({
      passwordResetToken: tokenHash,
      passwordResetExpires: { $gt: new Date() },
    });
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
   * User counts per role, total and active. A missing isActive counts as active,
   * matching the soft-delete filter.
   * @returns {Promise<Array<{_id: string, count: number, active: number}>>}
   */
  async getStatistics() {
    return this.model.aggregate([
      {
        $group: {
          _id: '$role',
          count: { $sum: 1 },
          active: {
            $sum: { $cond: [{ $ne: ['$isActive', false] }, 1, 0] },
          },
        },
      },
      { $sort: { _id: 1 } },
    ]);
  }

  /**
   * Search users by name or email (the query is matched literally, case-insensitive)
   * @param {string} query
   * @param {Object} options - findAll options (limit, sort, includeInactive, ...)
   * @returns {Promise<User[]>}
   */
  async search(query, options = {}) {
    const searchRegex = new RegExp(escapeRegex(query), 'i');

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
