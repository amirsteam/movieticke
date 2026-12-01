const asyncHandler = require('../utils/asyncHandler');
const AdminUserService = require('../services/AdminUserService');
const AuditService = require('../services/AuditService');
const { sendSuccess, sendCreated, sendPaginatedResponse } = require('../utils/response');

/**
 * Admin Controller (user management and audit log)
 * All routes are admin-only (see routes/admin.routes.js).
 */

/** Who did it and from where, for the audit log. */
const auditContext = (req) => ({
  actor: req.user,
  ip: req.ip,
  userAgent: req.get('user-agent'),
});

/**
 * @route GET /api/v1/admin/dashboard
 */
const getDashboard = asyncHandler(async (req, res) => {
  const { statistics } = await AdminUserService.getDashboard();

  sendSuccess(res, { statistics }, 'Admin dashboard data retrieved successfully');
});

/**
 * @route GET /api/v1/admin/users
 */
const listUsers = asyncHandler(async (req, res) => {
  const result = await AdminUserService.listUsers(req.query);

  sendPaginatedResponse(res, result, 'Users retrieved successfully');
});

/**
 * @route GET /api/v1/admin/users/search
 */
const searchUsers = asyncHandler(async (req, res) => {
  const users = await AdminUserService.searchUsers(req.query);

  sendSuccess(res, { users }, `Found ${users.length} users`);
});

/**
 * @route GET /api/v1/admin/users/:id
 */
const getUser = asyncHandler(async (req, res) => {
  const user = await AdminUserService.getUser(req.params.id);

  sendSuccess(res, { user }, 'User retrieved successfully');
});

/**
 * @route POST /api/v1/admin/users
 */
const createUser = asyncHandler(async (req, res) => {
  const user = await AdminUserService.createUser(auditContext(req), req.body);

  sendCreated(res, { user }, 'User created successfully');
});

/**
 * @route PATCH /api/v1/admin/users/:id/role
 */
const changeRole = asyncHandler(async (req, res) => {
  const user = await AdminUserService.changeRole(auditContext(req), req.params.id, req.body.role);

  sendSuccess(res, { user }, 'User role updated successfully');
});

/**
 * @route PATCH /api/v1/admin/users/:id/deactivate
 */
const deactivateUser = asyncHandler(async (req, res) => {
  const user = await AdminUserService.deactivate(auditContext(req), req.params.id);

  sendSuccess(res, { user }, 'User account deactivated successfully');
});

/**
 * @route PATCH /api/v1/admin/users/:id/activate
 */
const activateUser = asyncHandler(async (req, res) => {
  const user = await AdminUserService.activate(auditContext(req), req.params.id);

  sendSuccess(res, { user }, 'User account activated successfully');
});

/**
 * @route GET /api/v1/admin/audit-logs
 */
const listAuditLogs = asyncHandler(async (req, res) => {
  const result = await AuditService.list(req.query);

  sendPaginatedResponse(res, result, 'Audit log retrieved successfully');
});

module.exports = {
  getDashboard,
  listUsers,
  searchUsers,
  getUser,
  createUser,
  changeRole,
  deactivateUser,
  activateUser,
  listAuditLogs,
};
