/**
 * Custom error classes for different types of application errors
 * Follows best practices for error handling in Express applications
 */

/**
 * Base Application Error
 */
class AppError extends Error {
  /**
   * @param {string} message - safe to show to the client
   * @param {number} statusCode
   * @param {boolean} [isOperational=true] - false: a bug; answered as a generic 500
   * @param {Array<{field: string, message: string}>} [errors] - per-field details
   */
  constructor(message, statusCode, isOperational = true, errors) {
    super(message);
    this.name = this.constructor.name;
    this.statusCode = statusCode;
    this.isOperational = isOperational;
    this.status = `${statusCode}`.startsWith('4') ? 'fail' : 'error';
    if (errors) this.errors = errors;
    Error.captureStackTrace(this, this.constructor);
  }
}

/**
 * 400 Bad Request
 */
class BadRequestError extends AppError {
  constructor(message = 'Bad Request') {
    super(message, 400);
  }
}

/**
 * 401 Unauthorized
 */
class UnauthorizedError extends AppError {
  constructor(message = 'Unauthorized') {
    super(message, 401);
  }
}

/**
 * 403 Forbidden
 */
class ForbiddenError extends AppError {
  constructor(message = 'Forbidden') {
    super(message, 403);
  }
}

/**
 * 404 Not Found
 */
class NotFoundError extends AppError {
  constructor(message = 'Resource not found') {
    super(message, 404);
  }
}

/**
 * 409 Conflict
 */
class ConflictError extends AppError {
  /**
   * @param {string} [message]
   * @param {Array<Object>} [errors] - details, e.g. [{ field: 'seatLabels', seatLabel: 'A1', message }]
   */
  constructor(message = 'Resource already exists', errors) {
    super(message, 409, true, errors);
  }
}

/**
 * 422 Unprocessable Entity (Validation Error)
 */
class ValidationError extends AppError {
  constructor(message = 'Validation failed', errors = []) {
    super(message, 422);
    this.errors = errors;
  }
}

/**
 * 500 Internal Server Error
 */
class InternalServerError extends AppError {
  constructor(message = 'Internal Server Error') {
    super(message, 500, false);
  }
}

module.exports = {
  AppError,
  BadRequestError,
  UnauthorizedError,
  ForbiddenError,
  NotFoundError,
  ConflictError,
  ValidationError,
  InternalServerError,
};
