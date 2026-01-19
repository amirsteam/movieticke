const express = require('express');
const { protect, restrictTo } = require('../middlewares/auth');
const asyncHandler = require('../utils/asyncHandler');
const { sendSuccess } = require('../utils/response');
const UserRepository = require('../repositories/UserRepository');

const router = express.Router();

/**
 * Admin Routes
 * Base path: /api/v1/admin
 * All routes require authentication and admin role
 */

// Apply authentication and admin role check to all routes
router.use(protect);
router.use(restrictTo('admin'));

/**
 * @route   GET /api/v1/admin/dashboard
 * @desc    Get admin dashboard statistics
 * @access  Private (Admin only)
 */
router.get(
  '/dashboard',
  asyncHandler(async (req, res) => {
    const statistics = await UserRepository.getStatistics();

    sendSuccess(
      res,
      {
        statistics,
        message: 'Welcome to the admin dashboard',
      },
      'Admin dashboard data retrieved successfully'
    );
  })
);

/**
 * @route   GET /api/v1/admin/users
 * @desc    Get all users with pagination
 * @access  Private (Admin only)
 */
router.get(
  '/users',
  asyncHandler(async (req, res) => {
    const { page = 1, limit = 10, role, isActive } = req.query;

    const criteria = {};
    if (role) criteria.role = role;
    if (isActive !== undefined) criteria.isActive = isActive === 'true';

    const result = await UserRepository.paginate(criteria, {
      page: parseInt(page),
      limit: parseInt(limit),
      sort: { createdAt: -1 },
    });

    sendSuccess(res, result, 'Users retrieved successfully');
  })
);

/**
 * @route   GET /api/v1/admin/users/:id
 * @desc    Get user by ID
 * @access  Private (Admin only)
 */
router.get(
  '/users/:id',
  asyncHandler(async (req, res) => {
    const user = await UserRepository.findById(req.params.id);

    sendSuccess(res, { user }, 'User retrieved successfully');
  })
);

/**
 * @route   PATCH /api/v1/admin/users/:id/deactivate
 * @desc    Deactivate user account
 * @access  Private (Admin only)
 */
router.patch(
  '/users/:id/deactivate',
  asyncHandler(async (req, res) => {
    const user = await UserRepository.deactivateAccount(req.params.id);

    sendSuccess(res, { user }, 'User account deactivated successfully');
  })
);

/**
 * @route   PATCH /api/v1/admin/users/:id/activate
 * @desc    Activate user account
 * @access  Private (Admin only)
 */
router.patch(
  '/users/:id/activate',
  asyncHandler(async (req, res) => {
    const user = await UserRepository.activateAccount(req.params.id);

    sendSuccess(res, { user }, 'User account activated successfully');
  })
);

/**
 * @route   GET /api/v1/admin/users/search
 * @desc    Search users by name or email
 * @access  Private (Admin only)
 */
router.get(
  '/users/search',
  asyncHandler(async (req, res) => {
    const { q } = req.query;

    if (!q) {
      return sendSuccess(res, { users: [] }, 'Please provide a search query');
    }

    const users = await UserRepository.search(q, {
      limit: 20,
      sort: { createdAt: -1 },
    });

    sendSuccess(res, { users }, `Found ${users.length} users`);
  })
);

module.exports = router;
