const express = require('express');
const { protect, restrictTo } = require('../middlewares/auth');
const { validateObjectId, validateObjectIds } = require('../middlewares/validator');
const AdminUserController = require('../controllers/AdminUserController');
const PaymentController = require('../controllers/PaymentController');
const ReportController = require('../controllers/ReportController');
const { validateSalesReport, validateLookup } = require('../validators/report.validator');
const { validateListRefunds, validateProcessRefund } = require('../validators/payment.validator');
const {
  validateListUsers,
  validateSearchUsers,
  validateCreateUser,
  validateChangeRole,
  validateAuditLogs,
} = require('../validators/admin.validator');

const router = express.Router();

/**
 * Admin Routes
 * Base path: /api/v1/admin
 * All routes require authentication and the admin role, and are never cached.
 */
router.use(protect, restrictTo('admin'), (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

/**
 * @route   GET /api/v1/admin/dashboard
 * @desc    Users by role, sales today/7d/30d, top movies, occupancy, pending refunds
 */
router.get('/dashboard', ReportController.adminDashboard);

/**
 * @route   GET /api/v1/admin/reports/sales?from&to&groupBy=day|movie|cinema&format=json|csv
 * @desc    Sales report (Nepal days, inclusive); CSV with ?format=csv or Accept: text/csv
 */
router.get('/reports/sales', validateSalesReport, ReportController.adminSales);

/**
 * @route   GET /api/v1/admin/lookup?q=
 * @desc    Find bookings and payments by booking number, transaction id, phone or email
 */
router.get('/lookup', validateLookup, ReportController.lookup);

/**
 * @route   GET /api/v1/admin/users?page&limit&role&isActive
 * @desc    Users of any status, newest first (paginated)
 */
router.get('/users', validateListUsers, AdminUserController.listUsers);

/**
 * @route   POST /api/v1/admin/users
 * @desc    Create an admin or cinema_manager account
 */
router.post('/users', validateCreateUser, AdminUserController.createUser);

/**
 * @route   GET /api/v1/admin/users/search?q&limit
 * @desc    Search users by name or email. Registered before /users/:id.
 */
router.get('/users/search', validateSearchUsers, AdminUserController.searchUsers);

/**
 * @route   GET /api/v1/admin/users/:id
 * @desc    Get a user (active or not)
 */
router.get('/users/:id', validateObjectId(), AdminUserController.getUser);

/**
 * @route   PATCH /api/v1/admin/users/:id/role
 * @desc    Change a user's role (not your own; never demote the last active admin)
 */
router.patch('/users/:id/role', validateObjectId(), validateChangeRole, AdminUserController.changeRole);

/**
 * @route   PATCH /api/v1/admin/users/:id/deactivate
 * @desc    Deactivate a user and end their sessions (not yourself; never the last active admin)
 */
router.patch('/users/:id/deactivate', validateObjectId(), AdminUserController.deactivateUser);

/**
 * @route   PATCH /api/v1/admin/users/:id/activate
 * @desc    Activate a user and clear a login lock
 */
router.patch('/users/:id/activate', validateObjectId(), AdminUserController.activateUser);

/**
 * @route   GET /api/v1/admin/audit-logs?page&limit&action&actor&target
 * @desc    Audit log of admin actions, newest first (paginated)
 */
router.get('/audit-logs', validateAuditLogs, AdminUserController.listAuditLogs);

/**
 * @route   GET /api/v1/admin/refunds?status=pending|completed|all&page&limit
 * @desc    Refunds to process (requested, or flagged requiresRefund) and processed ones
 */
router.get('/refunds', validateListRefunds, PaymentController.listRefunds);

/**
 * @route   PATCH /api/v1/admin/refunds/:paymentId
 * @desc    Mark a refund as processed outside the API, with its reference
 */
router.patch(
  '/refunds/:paymentId',
  validateObjectIds('paymentId'),
  validateProcessRefund,
  PaymentController.processRefund
);

module.exports = router;
