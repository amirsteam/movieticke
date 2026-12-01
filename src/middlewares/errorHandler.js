const config = require('../config');
const { AppError } = require('../utils/errors');
const logger = require('../utils/logger');

/**
 * Global error handling.
 *
 * Every error response has the same shape in every environment:
 *   { success: false, message, errors?, requestId }   (errors: [{ field, message }])
 * In development the body also includes `stack`, and unexpected errors show their
 * real message. Elsewhere unexpected errors are logged and answered with a generic 500.
 */

const fromMongooseValidation = (err) =>
  new AppError(
    'Invalid input data',
    422,
    true,
    Object.values(err.errors).map((e) => ({ field: e.path, message: e.message }))
  );

/**
 * Convert any error into an operational AppError, or null if it is unexpected.
 * @param {Error} err
 * @returns {AppError|null}
 */
const toOperationalError = (err) => {
  if (err instanceof AppError) {
    return err.isOperational ? err : null;
  }

  // Mongoose
  if (err.name === 'CastError') {
    return new AppError(`Invalid ${err.path}: ${err.value}`, 400);
  }
  if (err.name === 'ValidationError' && err.errors) {
    return fromMongooseValidation(err);
  }
  if (err.code === 11000 && err.keyValue) {
    const field = Object.keys(err.keyValue)[0];
    return new AppError(`Duplicate value for ${field}. Please use another value.`, 409);
  }

  // JWT (when verified outside utils/jwt)
  if (err.name === 'TokenExpiredError') {
    return new AppError('Your token has expired. Please log in again.', 401);
  }
  if (err.name === 'JsonWebTokenError') {
    return new AppError('Invalid token. Please log in again.', 401);
  }

  // http-errors style (body-parser: malformed JSON 400, payload too large 413, ...)
  const status = err.statusCode || err.status;
  if (Number.isInteger(status) && status >= 400 && status < 500) {
    const message = err.type === 'entity.parse.failed' ? 'Malformed JSON in request body' : err.message;
    return new AppError(message, status);
  }

  return null;
};

// eslint-disable-next-line no-unused-vars -- Express needs the 4-argument signature
const errorHandler = (err, req, res, next) => {
  const isDev = config.env === 'development';
  const operational = toOperationalError(err);

  if (!operational) {
    (req.log || logger).error({ err }, 'unexpected error');
  }

  const statusCode = operational ? operational.statusCode : 500;
  const message = operational || isDev ? (operational || err).message : 'Something went wrong';

  res.status(statusCode).json({
    success: false,
    message,
    ...(operational && operational.errors && { errors: operational.errors }),
    // Quote this id when reporting a problem; it is on the server's log lines too
    ...(req.id && { requestId: req.id }),
    ...(isDev && { stack: err.stack }),
  });
};

/**
 * Handle unhandled routes (404)
 */
const notFoundHandler = (req, res, next) => {
  next(new AppError(`Cannot ${req.method} ${req.originalUrl}`, 404));
};

module.exports = {
  errorHandler,
  notFoundHandler,
};
