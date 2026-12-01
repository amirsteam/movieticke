const { BadRequestError } = require('../utils/errors');

/**
 * NoSQL-injection guard: reject any request whose body, query or params contain an
 * object key that starts with "$" or contains "." (MongoDB operators and dotted paths),
 * e.g. { "email": { "$ne": null } }. Joi schemas already reject most of these; this
 * catches anything a schema allows through as an object (and future routes).
 *
 * Rejecting (400) instead of silently stripping keeps a tampered request from being
 * processed in a different shape than the client sent.
 */
const MAX_DEPTH = 20;

const findOperatorKey = (value, depth = 0) => {
  if (!value || typeof value !== 'object' || depth > MAX_DEPTH) return null;
  for (const key of Object.keys(value)) {
    if (key.startsWith('$') || key.includes('.')) return key;
    const nested = findOperatorKey(value[key], depth + 1);
    if (nested) return nested;
  }
  return null;
};

const rejectOperators = (req, res, next) => {
  const key = findOperatorKey(req.body) || findOperatorKey(req.query) || findOperatorKey(req.params);
  if (key) {
    next(new BadRequestError(`Field names may not start with "$" or contain "." (got "${key.slice(0, 40)}")`));
    return;
  }
  next();
};

module.exports = rejectOperators;
module.exports.findOperatorKey = findOperatorKey;
