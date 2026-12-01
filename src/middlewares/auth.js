const asyncHandler = require('../utils/asyncHandler');
const { UnauthorizedError, ForbiddenError, NotFoundError } = require('../utils/errors');
const { verifyAccessToken, extractTokenFromHeader } = require('../utils/jwt');
const config = require('../config');
const User = require('../models/User.model');

/**
 * Authentication and Authorization Middleware
 */

/**
 * Protect routes - requires valid JWT token
 * Attaches user object to req.user
 *
 * Usage:
 * router.get('/profile', protect, getProfile)
 */
const protect = asyncHandler(async (req, res, next) => {
  // 1. Extract token from Authorization header
  const token = extractTokenFromHeader(req.headers.authorization);

  if (!token) {
    throw new UnauthorizedError('You are not logged in. Please log in to access this resource.');
  }

  // 2. Verify token (access tokens only; refresh tokens are rejected)
  let decoded;
  try {
    decoded = verifyAccessToken(token);
  } catch (error) {
    throw new UnauthorizedError(error.message);
  }

  // 3. Check if user still exists
  const user = await User.findById(decoded.userId).select('+password');

  if (!user) {
    throw new UnauthorizedError('The user belonging to this token no longer exists.');
  }

  // 4. Check if user is active
  if (!user.isActive) {
    throw new UnauthorizedError('Your account has been deactivated. Please contact support.');
  }

  // 5. Check if account is locked
  if (user.isLocked) {
    throw new UnauthorizedError('Your account is temporarily locked due to multiple failed login attempts.');
  }

  // 6. Check if user changed password after token was issued
  const tokenIssuedAt = decoded.iat;
  if (user.changedPasswordAfter(tokenIssuedAt)) {
    throw new UnauthorizedError('User recently changed password. Please log in again.');
  }

  // 7. Attach user to request object (without password)
  user.password = undefined;
  req.user = user;

  next();
});

/**
 * Restrict access to specific roles
 * Must be used after protect middleware
 *
 * Usage:
 * router.delete('/movies/:id', protect, restrictTo('admin'), deleteMovie)
 * router.post('/cinemas', protect, restrictTo('admin', 'cinema_manager'), createCinema)
 *
 * @param {...string} roles - Allowed roles
 * @returns {Function} Middleware function
 */
const restrictTo = (...roles) => {
  return (req, res, next) => {
    // Check if user exists (should be set by protect middleware)
    if (!req.user) {
      throw new UnauthorizedError('You must be logged in to access this resource.');
    }

    // Check if user's role is allowed
    if (!roles.includes(req.user.role)) {
      throw new ForbiddenError('You do not have permission to perform this action.');
    }

    next();
  };
};

/**
 * Optional authentication - attaches user if token is valid, but doesn't require it
 * Useful for endpoints that behave differently for authenticated vs. unauthenticated users
 *
 * Usage:
 * router.get('/movies', optionalAuth, getMovies) // Shows personalized results if logged in
 */
const optionalAuth = asyncHandler(async (req, res, next) => {
  try {
    const token = extractTokenFromHeader(req.headers.authorization);

    if (token) {
      const decoded = verifyAccessToken(token);
      const user = await User.findById(decoded.userId);

      if (user && user.isActive && !user.isLocked) {
        user.password = undefined;
        req.user = user;
      }
    }
  } catch (error) {
    // Silently fail for optional auth
    // Continue without user
  }

  next();
});

/**
 * Check if authenticated user is the resource owner or admin
 * Useful for operations where users can only modify their own resources
 *
 * Usage:
 * router.patch('/users/:id', protect, isOwnerOrAdmin, updateUser)
 *
 * @param {string} paramName - Name of the route parameter containing resource owner ID (default: 'id')
 * @returns {Function} Middleware function
 */
const isOwnerOrAdmin = (paramName = 'id') => {
  return (req, res, next) => {
    if (!req.user) {
      throw new UnauthorizedError('You must be logged in to access this resource.');
    }

    const resourceOwnerId = req.params[paramName];

    // Allow if user is admin or owner
    if (req.user.role === 'admin' || req.user._id.toString() === resourceOwnerId) {
      return next();
    }

    throw new ForbiddenError('You do not have permission to perform this action.');
  };
};

/**
 * Rate limits for authentication endpoints (stricter than the general /api limit).
 * Both are skipped under NODE_ENV=test.
 *
 * - authRateLimit: 5 FAILED requests per 15 minutes per IP (successes don't count).
 *   For guessing attacks: login, refresh-token, reset-password, verify-email.
 * - emailRateLimit: 5 requests per hour per IP, counting successes. For endpoints that
 *   send email and always answer 200 (forgot-password, resend-verification), where
 *   skipping successes would never limit anything.
 */
const rateLimit = require('express-rate-limit');

const skipInTest = () => config.env === 'test';

const authRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  message: 'Too many failed attempts from this IP, please try again after 15 minutes.',
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  skip: skipInTest,
});

const emailRateLimit = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 5,
  message: 'Too many email requests from this IP, please try again later.',
  standardHeaders: true,
  legacyHeaders: false,
  skip: skipInTest,
});

/**
 * Verify email middleware
 * Requires user to have verified email
 *
 * Usage:
 * router.post('/bookings', protect, requireEmailVerification, createBooking)
 */
const requireEmailVerification = (req, res, next) => {
  if (!req.user) {
    throw new UnauthorizedError('You must be logged in to access this resource.');
  }

  if (!req.user.isEmailVerified) {
    throw new ForbiddenError('Please verify your email address to continue.');
  }

  next();
};

/**
 * Check if user can manage a specific cinema
 * For cinema_manager role - can only manage assigned cinemas
 *
 * Usage:
 * router.patch('/cinemas/:id', protect, canManageCinema, updateCinema)
 */
const canManageCinema = asyncHandler(async (req, res, next) => {
  if (!req.user) {
    throw new UnauthorizedError('You must be logged in to access this resource.');
  }

  // Admin can manage all cinemas
  if (req.user.role === 'admin') {
    return next();
  }

  // Cinema manager can only manage their assigned (active) cinema. The cinema id comes
  // from /cinemas/:id or the nested /cinemas/:cinemaId/... routes; validate it first.
  if (req.user.role === 'cinema_manager') {
    const Cinema = require('../models/Cinema.model');
    const cinemaId = req.params.cinemaId || req.params.id;
    const cinema = cinemaId ? await Cinema.findById(cinemaId).select('manager') : null;

    if (!cinema) {
      throw new NotFoundError('Cinema not found');
    }

    if (cinema.manager && cinema.manager.toString() === req.user._id.toString()) {
      return next();
    }
  }

  throw new ForbiddenError('You do not have permission to manage this cinema.');
});

module.exports = {
  protect,
  restrictTo,
  optionalAuth,
  isOwnerOrAdmin,
  authRateLimit,
  emailRateLimit,
  requireEmailVerification,
  canManageCinema,
};
