const mongoose = require('mongoose');

/**
 * Audit Log
 *
 * Append-only record of privileged actions (who did what to which record, from where).
 * Written by services, never updated or deleted by the application.
 * Later milestones (refunds, cancellations, cinema/show admin) add their own actions.
 */

const AUDIT_ACTIONS = [
  'user.create',
  'user.role_change',
  'user.deactivate',
  'user.activate',
  'movie.create',
  'movie.update',
  'movie.status_change',
  'movie.delete',
  'cinema.create',
  'cinema.update',
  'cinema.delete',
  'hall.create',
  'hall.update',
  'hall.seats_update',
  'hall.maintenance',
  'hall.delete',
  'show.create',
  'show.update',
  'show.cancel',
  'refund.process',
  'booking.check_in',
];

const AUDIT_TARGET_TYPES = ['User', 'Movie', 'Cinema', 'Hall', 'Show', 'Payment', 'Booking'];

const auditLogSchema = new mongoose.Schema(
  {
    actor: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    actorRole: {
      type: String,
      required: true,
    },
    action: {
      type: String,
      enum: AUDIT_ACTIONS,
      required: true,
    },
    targetType: {
      type: String,
      enum: AUDIT_TARGET_TYPES,
      required: true,
    },
    target: {
      type: mongoose.Schema.Types.ObjectId,
      required: true,
    },
    // e.g. { role: { from: 'customer', to: 'cinema_manager' } }
    changes: mongoose.Schema.Types.Mixed,
    ip: String,
    userAgent: String,
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
  }
);

auditLogSchema.index({ createdAt: -1 });
auditLogSchema.index({ target: 1, createdAt: -1 });
auditLogSchema.index({ actor: 1, createdAt: -1 });
auditLogSchema.index({ action: 1, createdAt: -1 });

const AuditLog = mongoose.model('AuditLog', auditLogSchema);

module.exports = AuditLog;
module.exports.AUDIT_ACTIONS = AUDIT_ACTIONS;
