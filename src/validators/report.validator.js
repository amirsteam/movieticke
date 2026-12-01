const Joi = require('joi');
const { validate } = require('../middlewares/validator');
const { DATE_PATTERN, nepalDateString } = require('../utils/time');

/**
 * Report Validation Schemas. Dates are Nepal calendar days (YYYY-MM-DD), inclusive.
 */

const nepalDate = Joi.string().pattern(DATE_PATTERN).messages({
  'string.pattern.base': 'Dates must be YYYY-MM-DD (Nepal calendar day)',
});

const salesSchema = Joi.object({
  from: nepalDate.default(() => nepalDateString(new Date(Date.now() - 29 * 24 * 60 * 60 * 1000))),
  to: nepalDate.default(() => nepalDateString()),
  groupBy: Joi.string().valid('day', 'movie', 'cinema').default('day'),
  format: Joi.string().valid('json', 'csv'),
});

const lookupSchema = Joi.object({
  q: Joi.string().trim().min(3).max(100).required(),
});

module.exports = {
  validateSalesReport: validate(salesSchema, 'query'),
  validateLookup: validate(lookupSchema, 'query'),
};
