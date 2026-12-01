const Joi = require('joi');
const { validate, commonSchemas } = require('../middlewares/validator');
const { AUDIT_ACTIONS } = require('../models/AuditLog.model');

/**
 * Admin Validation Schemas
 */

const ROLES = ['customer', 'admin', 'cinema_manager'];
const STAFF_ROLES = ['admin', 'cinema_manager'];

const page = Joi.number().integer().min(1).default(1);
const limit = Joi.number().integer().min(1).max(100).default(10);

const name = (label) =>
  Joi.string()
    .trim()
    .min(2)
    .max(50)
    .required()
    .messages({
      'string.empty': `${label} is required`,
      'string.min': `${label} must be at least 2 characters`,
      'string.max': `${label} cannot exceed 50 characters`,
    });

const listUsersSchema = Joi.object({
  page,
  limit,
  role: Joi.string().valid(...ROLES),
  isActive: Joi.boolean(),
});

const searchUsersSchema = Joi.object({
  q: Joi.string().trim().min(1).max(100).required().messages({
    'any.required': 'Search query (q) is required',
    'string.empty': 'Search query (q) is required',
  }),
  limit: Joi.number().integer().min(1).max(50).default(20),
});

const createUserSchema = Joi.object({
  firstName: name('First name'),
  lastName: name('Last name'),
  email: commonSchemas.email.required(),
  phone: commonSchemas.phoneNepali.required(),
  password: commonSchemas.password.required(),
  role: Joi.string()
    .valid(...STAFF_ROLES)
    .required()
    .messages({ 'any.only': 'Role must be admin or cinema_manager' }),
  preferredLanguage: Joi.string().valid('en', 'ne').default('ne'),
});

const changeRoleSchema = Joi.object({
  role: Joi.string()
    .valid(...ROLES)
    .required(),
});

const auditLogsSchema = Joi.object({
  page,
  limit,
  action: Joi.string().valid(...AUDIT_ACTIONS),
  actor: commonSchemas.objectId,
  target: commonSchemas.objectId,
});

module.exports = {
  ROLES,
  validateListUsers: validate(listUsersSchema, 'query'),
  validateSearchUsers: validate(searchUsersSchema, 'query'),
  validateCreateUser: validate(createUserSchema),
  validateChangeRole: validate(changeRoleSchema),
  validateAuditLogs: validate(auditLogsSchema, 'query'),
};
