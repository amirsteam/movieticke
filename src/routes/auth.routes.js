const express = require('express');
const AuthController = require('../controllers/AuthController');
const { protect, authRateLimit } = require('../middlewares/auth');
const {
  validateRegister,
  validateLogin,
  validateRefreshToken,
  validateChangePassword,
  validateUpdateProfile,
  validateForgotPassword,
  validateResetPassword,
  validateLogout,
} = require('../validators/auth.validator');

const router = express.Router();

/**
 * Authentication Routes
 * Base path: /api/v1/auth
 */

/**
 * @route   POST /api/v1/auth/register
 * @desc    Register a new user
 * @access  Public
 */
router.post('/register', validateRegister, AuthController.register);

/**
 * @route   POST /api/v1/auth/login
 * @desc    Login user
 * @access  Public
 * @note    Rate limited to 5 requests per 15 minutes
 */
router.post('/login', authRateLimit, validateLogin, AuthController.login);

/**
 * @route   POST /api/v1/auth/refresh-token
 * @desc    Refresh access token using refresh token
 * @access  Public
 */
router.post('/refresh-token', validateRefreshToken, AuthController.refreshToken);

/**
 * @route   POST /api/v1/auth/logout
 * @desc    Logout user (invalidate refresh token)
 * @access  Private
 */
router.post('/logout', protect, validateLogout, AuthController.logout);

/**
 * @route   POST /api/v1/auth/logout-all
 * @desc    Logout from all devices
 * @access  Private
 */
router.post('/logout-all', protect, AuthController.logoutAll);

/**
 * @route   GET /api/v1/auth/me
 * @desc    Get current user profile
 * @access  Private
 */
router.get('/me', protect, AuthController.getCurrentUser);

/**
 * @route   PATCH /api/v1/auth/me
 * @desc    Update user profile
 * @access  Private
 */
router.patch('/me', protect, validateUpdateProfile, AuthController.updateProfile);

/**
 * @route   PATCH /api/v1/auth/change-password
 * @desc    Change password
 * @access  Private
 */
router.patch(
  '/change-password',
  protect,
  validateChangePassword,
  AuthController.changePassword
);

/**
 * @route   GET /api/v1/auth/verify-email/:token
 * @desc    Verify email address
 * @access  Public
 * @note    Placeholder - Not yet implemented
 */
router.get('/verify-email/:token', AuthController.verifyEmail);

/**
 * @route   POST /api/v1/auth/forgot-password
 * @desc    Request password reset
 * @access  Public
 * @note    Placeholder - Not yet implemented
 */
router.post(
  '/forgot-password',
  validateForgotPassword,
  AuthController.forgotPassword
);

/**
 * @route   POST /api/v1/auth/reset-password/:token
 * @desc    Reset password using token
 * @access  Public
 * @note    Placeholder - Not yet implemented
 */
router.post(
  '/reset-password/:token',
  validateResetPassword,
  AuthController.resetPassword
);

module.exports = router;
