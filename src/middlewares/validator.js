const Joi = require('joi');
const { ValidationError } = require('../utils/errors');

/**
 * Validation middleware factory
 * Creates middleware to validate request data using Joi schemas
 * @param {Object} schema - Joi validation schema
 * @param {string} property - Request property to validate (body, params, query)
 * @returns {Function} Express middleware
 */
const validate = (schema, property = 'body') => {
  return (req, res, next) => {
    const { error, value } = schema.validate(req[property], {
      abortEarly: false, // Collect all errors
      stripUnknown: true, // Remove unknown properties
    });

    if (error) {
      const errors = error.details.map(detail => ({
        field: detail.path.join('.'),
        message: detail.message,
      }));

      return next(new ValidationError('Validation failed', errors));
    }

    // Replace request property with validated and sanitized value
    req[property] = value;
    next();
  };
};

/**
 * Common validation schemas
 */
const commonSchemas = {
  // MongoDB ObjectId validation
  objectId: Joi.string()
    .regex(/^[0-9a-fA-F]{24}$/)
    .message('Invalid ID format'),

  // Email validation
  email: Joi.string()
    .email()
    .lowercase()
    .trim(),

  // Phone number validation (Nepal)
  phoneNepali: Joi.string()
    .pattern(/^(98|97)\d{8}$/)
    .message('Invalid Nepali phone number format'),

  // Password validation
  password: Joi.string()
    .min(8)
    .pattern(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)/)
    .message('Password must be at least 8 characters with uppercase, lowercase, and number'),

  // Pagination
  pagination: Joi.object({
    page: Joi.number().integer().min(1).default(1),
    limit: Joi.number().integer().min(1).max(100).default(10),
    sort: Joi.string(),
  }),

  // Date validation
  date: Joi.date().iso(),

  // URL validation
  url: Joi.string().uri(),
};

/**
 * Validate ObjectId in params
 */
const validateObjectId = (paramName = 'id') => {
  return validate(
    Joi.object({
      [paramName]: commonSchemas.objectId.required(),
    }),
    'params'
  );
};

/**
 * Validate several ObjectId route params at once, e.g. validateObjectIds('cinemaId', 'hallId').
 * Use this (not two validateObjectId calls) on routes with more than one param:
 * validate() replaces req.params with the validated object, so a schema that names only
 * one param strips the others.
 */
const validateObjectIds = (...paramNames) =>
  validate(
    Joi.object(
      Object.fromEntries(paramNames.map((name) => [name, commonSchemas.objectId.required()]))
    ),
    'params'
  );

/**
 * Validate pagination query params
 */
const validatePagination = () => {
  return validate(commonSchemas.pagination, 'query');
};

module.exports = {
  validate,
  validateObjectId,
  validateObjectIds,
  validatePagination,
  commonSchemas,
};
