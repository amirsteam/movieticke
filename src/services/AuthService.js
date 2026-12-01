const UserRepository = require('../repositories/UserRepository');
const MailService = require('./MailService');
const {
  generateTokens,
  verifyRefreshToken,
  getTokenExpiration,
} = require('../utils/jwt');
const { sha256, randomToken } = require('../utils/crypto');
const {
  UnauthorizedError,
  BadRequestError,
} = require('../utils/errors');
const config = require('../config');
const logger = require('../utils/logger');

const HOUR = 60 * 60 * 1000;
const MINUTE = 60 * 1000;

/** Run a mail send without letting a mail failure break (or slow down) the request. */
const sendInBackground = (promise, what) => {
  promise.catch((error) => {
    logger.error({ err: error, email: what }, 'failed to send email');
  });
};

/**
 * Authentication Service
 * Handles authentication business logic
 */
class AuthService {
  /**
   * Issue an access/refresh token pair and store the refresh token's hash as a session.
   * The session expiry is the refresh token's own `exp`.
   * @param {string} userId
   * @returns {Promise<{accessToken: string, refreshToken: string}>}
   */
  async issueSession(userId) {
    const tokens = generateTokens(userId.toString());
    await UserRepository.addSession(
      userId,
      sha256(tokens.refreshToken),
      getTokenExpiration(tokens.refreshToken),
      config.auth.maxSessionsPerUser
    );
    return tokens;
  }

  /**
   * Register a new customer, start a session and email a verification link
   * @param {Object} userData - User registration data
   * @returns {Promise<Object>} { user, accessToken, refreshToken }
   */
  async register(userData) {
    const { email, phone, password, firstName, lastName } = userData;

    if (!email || !phone || !password || !firstName || !lastName) {
      throw new BadRequestError('All required fields must be provided');
    }

    // Repository throws ConflictError for a taken email or phone
    const user = await UserRepository.createUser({
      email,
      phone,
      password,
      firstName,
      lastName,
      role: 'customer', // public registration only ever creates customers
      preferredLanguage: userData.preferredLanguage || 'ne',
    });

    const tokens = await this.issueSession(user._id);
    await this.startEmailVerification(user);

    user.password = undefined;
    return { user, ...tokens };
  }

  /**
   * Login user with email/phone and password
   * @param {Object} credentials - { emailOrPhone, password }
   * @returns {Promise<Object>} { user, accessToken, refreshToken }
   */
  async login(credentials) {
    const { emailOrPhone, password } = credentials;

    if (!emailOrPhone || !password) {
      throw new BadRequestError('Please provide email/phone and password');
    }

    const isEmail = emailOrPhone.includes('@');
    const user = isEmail
      ? await UserRepository.findByEmailWithPassword(emailOrPhone)
      : await UserRepository.findByPhoneWithPassword(emailOrPhone);

    // Inactive users are not found (soft delete), so they get the same answer as unknown ones
    if (!user) {
      throw new UnauthorizedError('Invalid credentials');
    }

    if (user.isLocked) {
      throw new UnauthorizedError(
        'Your account is temporarily locked due to multiple failed login attempts. Please try again later.'
      );
    }

    const isPasswordCorrect = await user.comparePassword(password);

    if (!isPasswordCorrect) {
      await user.incLoginAttempts();
      throw new UnauthorizedError('Invalid credentials');
    }

    // Also records lastLogin
    await user.resetLoginAttempts();

    const tokens = await this.issueSession(user._id);

    user.password = undefined;
    return { user, ...tokens };
  }

  /**
   * Exchange a refresh token for a new pair. The old refresh token is consumed
   * atomically, so it works exactly once.
   * @param {string} refreshToken
   * @returns {Promise<Object>} { accessToken, refreshToken }
   */
  async refreshToken(refreshToken) {
    if (!refreshToken) {
      throw new UnauthorizedError('Refresh token is required');
    }

    let decoded;
    try {
      decoded = verifyRefreshToken(refreshToken);
    } catch (error) {
      throw new UnauthorizedError('Invalid or expired refresh token');
    }

    const user = await UserRepository.findOne({ _id: decoded.userId });
    if (!user || user.isLocked) {
      throw new UnauthorizedError('Invalid refresh token');
    }

    const tokens = generateTokens(user._id.toString());
    const rotated = await UserRepository.rotateSession(
      user._id,
      sha256(refreshToken),
      sha256(tokens.refreshToken),
      getTokenExpiration(tokens.refreshToken),
      config.auth.maxSessionsPerUser
    );

    if (!rotated) {
      throw new UnauthorizedError('Invalid refresh token');
    }

    return tokens;
  }

  /**
   * Logout (end the session of this refresh token)
   * @param {string} userId
   * @param {string} [refreshToken]
   * @returns {Promise<void>}
   */
  async logout(userId, refreshToken) {
    if (refreshToken) {
      await UserRepository.removeSession(userId, sha256(refreshToken));
    }
  }

  /**
   * Logout from all devices
   * @param {string} userId
   * @returns {Promise<void>}
   */
  async logoutAll(userId) {
    await UserRepository.removeAllSessions(userId);
  }

  /**
   * Change password; ends every session
   * @param {string} userId
   * @param {string} currentPassword
   * @param {string} newPassword
   * @returns {Promise<void>}
   */
  async changePassword(userId, currentPassword, newPassword) {
    const user = await UserRepository.model.findById(userId).select('+password');

    if (!user) {
      throw new UnauthorizedError('User not found');
    }

    if (!(await user.comparePassword(currentPassword))) {
      throw new UnauthorizedError('Current password is incorrect');
    }

    if (await user.comparePassword(newPassword)) {
      throw new BadRequestError('New password must be different from current password');
    }

    await UserRepository.changePassword(userId, newPassword);
    await this.logoutAll(userId);
  }

  /**
   * Get current user profile
   * @param {string} userId
   * @returns {Promise<User>}
   */
  async getCurrentUser(userId) {
    return UserRepository.findById(userId, { populate: 'preferredCinemas' });
  }

  /**
   * Update user profile
   * @param {string} userId
   * @param {Object} updates
   * @returns {Promise<User>}
   */
  async updateProfile(userId, updates) {
    return UserRepository.updateProfile(userId, updates);
  }

  // =====================================
  // Email verification
  // =====================================

  /**
   * Create a verification token (only its hash is stored) and email the link
   * @param {User} user
   */
  async startEmailVerification(user) {
    const token = randomToken();
    await UserRepository.setEmailVerificationToken(
      user._id,
      sha256(token),
      new Date(Date.now() + config.auth.emailVerificationTtlHours * HOUR)
    );
    sendInBackground(MailService.sendEmailVerification(user, token), 'verification');
  }

  /**
   * Verify an email address with the token from the emailed link
   * @param {string} token
   * @returns {Promise<void>}
   */
  async verifyEmail(token) {
    const user = await UserRepository.findByEmailVerificationToken(sha256(token));
    if (!user) {
      throw new BadRequestError('Verification link is invalid or has expired');
    }
    await UserRepository.verifyEmail(user._id);
  }

  /**
   * Send a new verification link to the logged-in user (replaces any previous link)
   * @param {string} userId
   * @returns {Promise<void>}
   */
  async resendVerification(userId) {
    const user = await UserRepository.findById(userId);
    if (user.isEmailVerified) {
      throw new BadRequestError('Email is already verified');
    }
    await this.startEmailVerification(user);
  }

  // =====================================
  // Password reset
  // =====================================

  /**
   * Email a reset link if an active account has this email. Behaves identically
   * (same response, no waiting on mail) whether or not it does.
   * @param {string} email
   * @returns {Promise<void>}
   */
  async requestPasswordReset(email) {
    const user = await UserRepository.findOne({ email: email.toLowerCase() });
    if (!user) return;

    const token = randomToken();
    await UserRepository.setPasswordResetToken(
      user._id,
      sha256(token),
      new Date(Date.now() + config.auth.passwordResetTtlMinutes * MINUTE)
    );
    sendInBackground(MailService.sendPasswordReset(user, token), 'password reset');
  }

  /**
   * Set a new password with a reset token. Consumes the token, clears a login lock
   * and ends every session.
   * @param {string} token
   * @param {string} newPassword
   * @returns {Promise<void>}
   */
  async resetPassword(token, newPassword) {
    const user = await UserRepository.findByPasswordResetToken(sha256(token));
    if (!user) {
      throw new BadRequestError('Reset link is invalid or has expired');
    }

    user.password = newPassword; // hashed by the pre-save hook, which sets passwordChangedAt
    user.passwordResetToken = undefined;
    user.passwordResetExpires = undefined;
    user.loginAttempts = 0;
    user.lockUntil = undefined;
    await user.save();
    await this.logoutAll(user._id);
  }
}

module.exports = new AuthService();
