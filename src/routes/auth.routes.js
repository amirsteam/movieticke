const express = require('express');
const AuthController = require('../controllers/AuthController');
const { protect, authRateLimit, emailRateLimit } = require('../middlewares/auth');
const {
  validateRegister,
  validateLogin,
  validateRefreshToken,
  validateChangePassword,
  validateUpdateProfile,
  validateForgotPassword,
  validateResetPassword,
  validateLogout,
  validateTokenParam,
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
router.post('/refresh-token', authRateLimit, validateRefreshToken, AuthController.refreshToken);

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
 * @desc    Verify email address with the token from the emailed link
 * @access  Public
 */
router.get('/verify-email/:token', authRateLimit, validateTokenParam, AuthController.verifyEmail);

/**
 * @route   POST /api/v1/auth/resend-verification
 * @desc    Email a new verification link to the logged-in user
 * @access  Private
 */
router.post('/resend-verification', emailRateLimit, protect, AuthController.resendVerification);

/**
 * @route   POST /api/v1/auth/forgot-password
 * @desc    Email a password reset link (same response whether or not the email exists)
 * @access  Public
 */
router.post(
  '/forgot-password',
  emailRateLimit,
  validateForgotPassword,
  AuthController.forgotPassword
);

/**
 * @route   POST /api/v1/auth/reset-password/:token
 * @desc    Reset password using the token from the emailed link; ends all sessions
 * @access  Public
 */
router.post(
  '/reset-password/:token',
  authRateLimit,
  validateTokenParam,
  validateResetPassword,
  AuthController.resetPassword
);

module.exports = router;
