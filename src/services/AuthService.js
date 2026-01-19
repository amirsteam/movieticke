const UserRepository = require('../repositories/UserRepository');
const {
  generateTokens,
  generateAccessToken,
  verifyToken,
} = require('../utils/jwt');
const {
  UnauthorizedError,
  BadRequestError,
  ConflictError,
} = require('../utils/errors');
const config = require('../config');

/**
 * Authentication Service
 * Handles authentication business logic
 */
class AuthService {
  /**
   * Register a new user
   * @param {Object} userData - User registration data
   * @returns {Promise<Object>} { user, accessToken, refreshToken }
   */
  async register(userData) {
    // Validate required fields (additional to Joi validation)
    const { email, phone, password, firstName, lastName } = userData;

    if (!email || !phone || !password || !firstName || !lastName) {
      throw new BadRequestError('All required fields must be provided');
    }

    // Check if user already exists (repository will throw ConflictError)
    const user = await UserRepository.createUser({
      email,
      phone,
      password,
      firstName,
      lastName,
      role: userData.role || 'customer', // Default to customer
      preferredLanguage: userData.preferredLanguage || 'ne',
    });

    // Generate tokens
    const { accessToken, refreshToken } = generateTokens(user._id.toString());

    // Store refresh token
    const refreshTokenExpiry = new Date();
    refreshTokenExpiry.setDate(
      refreshTokenExpiry.getDate() +
        parseInt(config.jwt.refreshTokenExpiry.replace('d', ''))
    );

    await UserRepository.addRefreshToken(
      user._id,
      refreshToken,
      refreshTokenExpiry
    );

    // Remove password from response
    user.password = undefined;

    return {
      user,
      accessToken,
      refreshToken,
    };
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

    // Determine if input is email or phone
    const isEmail = emailOrPhone.includes('@');

    // Find user with password
    let user;
    if (isEmail) {
      user = await UserRepository.findByEmailWithPassword(emailOrPhone);
    } else {
      user = await UserRepository.findByPhoneWithPassword(emailOrPhone);
    }

    // Check if user exists
    if (!user) {
      throw new UnauthorizedError('Invalid credentials');
    }

    // Check if account is locked
    if (user.isLocked) {
      throw new UnauthorizedError(
        'Your account is temporarily locked due to multiple failed login attempts. Please try again later.'
      );
    }

    // Check if account is active
    if (!user.isActive) {
      throw new UnauthorizedError(
        'Your account has been deactivated. Please contact support.'
      );
    }

    // Verify password
    const isPasswordCorrect = await user.comparePassword(password);

    if (!isPasswordCorrect) {
      // Increment login attempts
      await user.incLoginAttempts();

      throw new UnauthorizedError('Invalid credentials');
    }

    // Reset login attempts on successful login
    await user.resetLoginAttempts();

    // Update last login
    await UserRepository.updateLastLogin(user._id);

    // Generate tokens
    const { accessToken, refreshToken } = generateTokens(user._id.toString());

    // Store refresh token
    const refreshTokenExpiry = new Date();
    refreshTokenExpiry.setDate(
      refreshTokenExpiry.getDate() +
        parseInt(config.jwt.refreshTokenExpiry.replace('d', ''))
    );

    await UserRepository.addRefreshToken(
      user._id,
      refreshToken,
      refreshTokenExpiry
    );

    // Remove password from response
    user.password = undefined;

    return {
      user,
      accessToken,
      refreshToken,
    };
  }

  /**
   * Refresh access token using refresh token
   * @param {string} refreshToken
   * @returns {Promise<Object>} { accessToken, refreshToken }
   */
  async refreshToken(refreshToken) {
    if (!refreshToken) {
      throw new UnauthorizedError('Refresh token is required');
    }

    // Verify refresh token
    let decoded;
    try {
      decoded = verifyToken(refreshToken);
    } catch (error) {
      throw new UnauthorizedError('Invalid or expired refresh token');
    }

    // Check if refresh token exists in database
    const isValid = await UserRepository.verifyRefreshToken(
      decoded.userId,
      refreshToken
    );

    if (!isValid) {
      throw new UnauthorizedError('Invalid refresh token');
    }

    // Check if user still exists
    const user = await UserRepository.findById(decoded.userId);

    if (!user) {
      throw new UnauthorizedError('User no longer exists');
    }

    if (!user.isActive) {
      throw new UnauthorizedError('Account is deactivated');
    }

    // Generate new tokens
    const { accessToken, refreshToken: newRefreshToken } = generateTokens(
      user._id.toString()
    );

    // Remove old refresh token and add new one
    await UserRepository.removeRefreshToken(user._id, refreshToken);

    const refreshTokenExpiry = new Date();
    refreshTokenExpiry.setDate(
      refreshTokenExpiry.getDate() +
        parseInt(config.jwt.refreshTokenExpiry.replace('d', ''))
    );

    await UserRepository.addRefreshToken(
      user._id,
      newRefreshToken,
      refreshTokenExpiry
    );

    return {
      accessToken,
      refreshToken: newRefreshToken,
    };
  }

  /**
   * Logout user (invalidate refresh token)
   * @param {string} userId
   * @param {string} refreshToken
   * @returns {Promise<void>}
   */
  async logout(userId, refreshToken) {
    if (refreshToken) {
      await UserRepository.removeRefreshToken(userId, refreshToken);
    }
  }

  /**
   * Logout from all devices
   * @param {string} userId
   * @returns {Promise<void>}
   */
  async logoutAll(userId) {
    await UserRepository.removeAllRefreshTokens(userId);
  }

  /**
   * Change password
   * @param {string} userId
   * @param {string} currentPassword
   * @param {string} newPassword
   * @returns {Promise<void>}
   */
  async changePassword(userId, currentPassword, newPassword) {
    // Get user with password
    const user = await UserRepository.model
      .findById(userId)
      .select('+password');

    if (!user) {
      throw new UnauthorizedError('User not found');
    }

    // Verify current password
    const isPasswordCorrect = await user.comparePassword(currentPassword);

    if (!isPasswordCorrect) {
      throw new UnauthorizedError('Current password is incorrect');
    }

    // Check if new password is same as current
    const isSamePassword = await user.comparePassword(newPassword);

    if (isSamePassword) {
      throw new BadRequestError('New password must be different from current password');
    }

    // Update password
    await UserRepository.changePassword(userId, newPassword);

    // Logout from all devices for security
    await this.logoutAll(userId);
  }

  /**
   * Get current user profile
   * @param {string} userId
   * @returns {Promise<User>}
   */
  async getCurrentUser(userId) {
    const user = await UserRepository.findById(userId, {
      populate: 'preferredCinemas',
    });

    if (!user) {
      throw new UnauthorizedError('User not found');
    }

    return user;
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

  /**
   * Verify email (placeholder for email verification flow)
   * @param {string} token - Email verification token
   * @returns {Promise<Object>}
   */
  async verifyEmail(token) {
    // TODO: Implement email verification token logic
    // For now, this is a placeholder
    throw new Error('Email verification not yet implemented');
  }

  /**
   * Request password reset (placeholder)
   * @param {string} email
   * @returns {Promise<void>}
   */
  async requestPasswordReset(email) {
    // TODO: Implement password reset token generation and email sending
    // For now, this is a placeholder
    throw new Error('Password reset not yet implemented');
  }

  /**
   * Reset password using token (placeholder)
   * @param {string} token
   * @param {string} newPassword
   * @returns {Promise<void>}
   */
  async resetPassword(token, newPassword) {
    // TODO: Implement password reset verification and update
    // For now, this is a placeholder
    throw new Error('Password reset not yet implemented');
  }
}

module.exports = new AuthService();
