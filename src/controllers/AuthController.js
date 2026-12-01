const asyncHandler = require('../utils/asyncHandler');
const AuthService = require('../services/AuthService');
const { sendSuccess, sendCreated } = require('../utils/response');

/**
 * Authentication Controller
 * Handles HTTP requests for authentication
 */

/**
 * Register a new user
 * @route POST /api/v1/auth/register
 * @access Public
 */
const register = asyncHandler(async (req, res) => {
  const { user, accessToken, refreshToken } = await AuthService.register(
    req.body
  );

  sendCreated(
    res,
    {
      user,
      accessToken,
      refreshToken,
    },
    'Registration successful'
  );
});

/**
 * Login user
 * @route POST /api/v1/auth/login
 * @access Public
 */
const login = asyncHandler(async (req, res) => {
  const { user, accessToken, refreshToken } = await AuthService.login(req.body);

  sendSuccess(
    res,
    {
      user,
      accessToken,
      refreshToken,
    },
    'Login successful'
  );
});

/**
 * Refresh access token
 * @route POST /api/v1/auth/refresh-token
 * @access Public
 */
const refreshToken = asyncHandler(async (req, res) => {
  const { refreshToken } = req.body;

  const tokens = await AuthService.refreshToken(refreshToken);

  sendSuccess(res, tokens, 'Token refreshed successfully');
});

/**
 * Logout user
 * @route POST /api/v1/auth/logout
 * @access Private
 */
const logout = asyncHandler(async (req, res) => {
  const { refreshToken } = req.body;

  await AuthService.logout(req.user._id, refreshToken);

  sendSuccess(res, null, 'Logout successful');
});

/**
 * Logout from all devices
 * @route POST /api/v1/auth/logout-all
 * @access Private
 */
const logoutAll = asyncHandler(async (req, res) => {
  await AuthService.logoutAll(req.user._id);

  sendSuccess(res, null, 'Logged out from all devices');
});

/**
 * Get current user profile
 * @route GET /api/v1/auth/me
 * @access Private
 */
const getCurrentUser = asyncHandler(async (req, res) => {
  const user = await AuthService.getCurrentUser(req.user._id);

  sendSuccess(res, { user }, 'User profile retrieved successfully');
});

/**
 * Update user profile
 * @route PATCH /api/v1/auth/me
 * @access Private
 */
const updateProfile = asyncHandler(async (req, res) => {
  const user = await AuthService.updateProfile(req.user._id, req.body);

  sendSuccess(res, { user }, 'Profile updated successfully');
});

/**
 * Change password
 * @route PATCH /api/v1/auth/change-password
 * @access Private
 */
const changePassword = asyncHandler(async (req, res) => {
  const { currentPassword, newPassword } = req.body;

  await AuthService.changePassword(req.user._id, currentPassword, newPassword);

  sendSuccess(res, null, 'Password changed successfully. Please log in again with your new password.');
});

/**
 * Verify email with the token from the emailed link
 * @route GET /api/v1/auth/verify-email/:token
 * @access Public
 */
const verifyEmail = asyncHandler(async (req, res) => {
  const { token } = req.params;

  await AuthService.verifyEmail(token);

  sendSuccess(res, null, 'Email verified successfully');
});

/**
 * Send a new email verification link to the logged-in user
 * @route POST /api/v1/auth/resend-verification
 * @access Private
 */
const resendVerification = asyncHandler(async (req, res) => {
  await AuthService.resendVerification(req.user._id);

  sendSuccess(res, null, 'Verification email sent');
});

/**
 * Request password reset. The response is the same whether or not the email is registered.
 * @route POST /api/v1/auth/forgot-password
 * @access Public
 */
const forgotPassword = asyncHandler(async (req, res) => {
  const { email } = req.body;

  await AuthService.requestPasswordReset(email);

  sendSuccess(
    res,
    null,
    'If an account exists for this email, a password reset link has been sent'
  );
});

/**
 * Reset password with the token from the emailed link; ends all sessions
 * @route POST /api/v1/auth/reset-password/:token
 * @access Public
 */
const resetPassword = asyncHandler(async (req, res) => {
  const { token } = req.params;
  const { password } = req.body;

  await AuthService.resetPassword(token, password);

  sendSuccess(res, null, 'Password reset successful. Please log in with your new password.');
});

module.exports = {
  register,
  login,
  refreshToken,
  logout,
  logoutAll,
  getCurrentUser,
  updateProfile,
  changePassword,
  verifyEmail,
  resendVerification,
  forgotPassword,
  resetPassword,
};
