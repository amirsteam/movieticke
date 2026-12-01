const UserRepository = require('../repositories/UserRepository');
const AuditService = require('./AuditService');
const { BadRequestError, ConflictError } = require('../utils/errors');

const LAST_ADMIN_MESSAGE = 'At least one active admin is required';

/**
 * Admin user management.
 *
 * Every mutating method takes the request `context` ({ actor, ip, userAgent }) and
 * records an audit log entry after it succeeds. Safety rules:
 * - admins cannot deactivate themselves or change their own role;
 * - the last active admin cannot be deactivated or demoted.
 *
 * The last-admin rule is checked before the write and re-checked after it. The re-check
 * covers concurrent requests (e.g. two admins deactivating each other): a write that
 * left no active admin is rolled back, so at least one admin always remains.
 */
class AdminUserService {
  async getDashboard() {
    const statistics = await UserRepository.getStatistics();
    return { statistics };
  }

  /**
   * Users of any status, newest first
   * @param {{page: number, limit: number, role?: string, isActive?: boolean}} query
   */
  async listUsers({ page, limit, role, isActive }) {
    const criteria = {};
    if (role) criteria.role = role;
    if (isActive !== undefined) criteria.isActive = isActive ? { $ne: false } : false;

    return UserRepository.paginate(criteria, {
      page,
      limit,
      sort: { createdAt: -1 },
      includeInactive: true,
    });
  }

  /**
   * Users whose name or email contains `q` (literal, case-insensitive)
   */
  async searchUsers({ q, limit }) {
    return UserRepository.search(q, { limit, sort: { createdAt: -1 }, includeInactive: true });
  }

  async getUser(userId) {
    return UserRepository.findById(userId, { includeInactive: true });
  }

  /**
   * Create an admin or cinema_manager account
   */
  async createUser(context, data) {
    const user = await UserRepository.createUser(data);
    await AuditService.record(context, 'user.create', { type: 'User', id: user._id }, { role: data.role });
    user.password = undefined;
    return user;
  }

  async changeRole(context, userId, role) {
    this.ensureNotSelf(context, userId, 'You cannot change your own role');

    const before = await UserRepository.findById(userId, { includeInactive: true });
    if (before.role === role) return before;

    const demotesActiveAdmin = before.role === 'admin' && before.isActive;
    if (demotesActiveAdmin) await this.ensureOtherActiveAdmin();

    const user = await UserRepository.setRole(userId, role);

    if (demotesActiveAdmin) {
      await this.rollBackIfNoAdminLeft(() => UserRepository.setRole(userId, 'admin'));
    }

    await AuditService.record(context, 'user.role_change', { type: 'User', id: userId }, {
      role: { from: before.role, to: role },
    });
    return user;
  }

  /**
   * Deactivate a user and end their sessions. Idempotent.
   */
  async deactivate(context, userId) {
    this.ensureNotSelf(context, userId, 'You cannot deactivate your own account');

    const before = await UserRepository.findById(userId, { includeInactive: true });
    if (!before.isActive) return before;

    const isAdmin = before.role === 'admin';
    if (isAdmin) await this.ensureOtherActiveAdmin();

    const user = await UserRepository.deactivateAccount(userId);

    if (isAdmin) {
      await this.rollBackIfNoAdminLeft(() =>
        UserRepository.updateById(userId, { $set: { isActive: true } }, { includeInactive: true })
      );
    }

    await AuditService.record(context, 'user.deactivate', { type: 'User', id: userId }, {
      isActive: { from: true, to: false },
    });
    return user;
  }

  /**
   * Activate a user (also clears a login lock). Idempotent.
   */
  async activate(context, userId) {
    const before = await UserRepository.findById(userId, { includeInactive: true });
    if (before.isActive && !before.isLocked) return before;

    const user = await UserRepository.activateAccount(userId);
    await AuditService.record(context, 'user.activate', { type: 'User', id: userId }, {
      isActive: { from: before.isActive, to: true },
      ...(before.isLocked && { unlocked: true }),
    });
    return user;
  }

  // =====================================
  // Guards
  // =====================================

  ensureNotSelf(context, userId, message) {
    if (context.actor._id.toString() === userId.toString()) {
      throw new BadRequestError(message);
    }
  }

  async ensureOtherActiveAdmin() {
    if ((await UserRepository.countActiveAdmins()) <= 1) {
      throw new ConflictError(LAST_ADMIN_MESSAGE);
    }
  }

  async rollBackIfNoAdminLeft(rollback) {
    if ((await UserRepository.countActiveAdmins()) === 0) {
      await rollback();
      throw new ConflictError(LAST_ADMIN_MESSAGE);
    }
  }
}

module.exports = new AdminUserService();
