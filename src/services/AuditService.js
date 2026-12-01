const AuditLogRepository = require('../repositories/AuditLogRepository');

/**
 * Records privileged actions. Services call record() after the action succeeded.
 *
 * `context` is the request context built by the controller:
 *   { actor: req.user, ip: req.ip, userAgent: req.get('user-agent') }
 */
class AuditService {
  /**
   * @param {{actor: Object, ip?: string, userAgent?: string}} context
   * @param {string} action - one of AuditLog.AUDIT_ACTIONS
   * @param {{type: string, id: string}} target
   * @param {Object} [changes]
   */
  async record(context, action, target, changes) {
    return AuditLogRepository.create({
      actor: context.actor._id,
      actorRole: context.actor.role,
      action,
      targetType: target.type,
      target: target.id,
      changes,
      ip: context.ip,
      userAgent: context.userAgent,
    });
  }

  /**
   * Newest first, filtered by action/actor/target
   * @param {{page: number, limit: number, action?: string, actor?: string, target?: string}} query
   */
  async list({ page, limit, action, actor, target }) {
    const criteria = {};
    if (action) criteria.action = action;
    if (actor) criteria.actor = actor;
    if (target) criteria.target = target;

    return AuditLogRepository.paginate(criteria, {
      page,
      limit,
      sort: { createdAt: -1 },
      populate: { path: 'actor', select: 'firstName lastName email role' },
    });
  }
}

module.exports = new AuditService();
