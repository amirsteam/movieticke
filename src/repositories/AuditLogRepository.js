const BaseRepository = require('./BaseRepository');
const AuditLog = require('../models/AuditLog.model');

/**
 * Audit Log Repository (append-only: create and read)
 */
class AuditLogRepository extends BaseRepository {
  constructor() {
    super(AuditLog);
  }
}

module.exports = new AuditLogRepository();
