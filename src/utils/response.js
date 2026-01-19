/**
 * Standardized API response utilities
 * Ensures consistent response format across all endpoints
 */

/**
 * Send success response
 * @param {Object} res - Express response object
 * @param {*} data - Response data
 * @param {string} message - Success message
 * @param {number} statusCode - HTTP status code
 */
const sendSuccess = (res, data, message = 'Success', statusCode = 200) => {
  res.status(statusCode).json({
    success: true,
    message,
    data,
  });
};

/**
 * Send paginated response
 * @param {Object} res - Express response object
 * @param {Object} result - Paginated result from repository
 * @param {string} message - Success message
 */
const sendPaginatedResponse = (res, result, message = 'Success') => {
  res.status(200).json({
    success: true,
    message,
    data: result.data,
    pagination: result.pagination,
  });
};

/**
 * Send created response (201)
 * @param {Object} res - Express response object
 * @param {*} data - Created resource data
 * @param {string} message - Success message
 */
const sendCreated = (res, data, message = 'Resource created successfully') => {
  sendSuccess(res, data, message, 201);
};

/**
 * Send no content response (204)
 * @param {Object} res - Express response object
 */
const sendNoContent = (res) => {
  res.status(204).send();
};

module.exports = {
  sendSuccess,
  sendPaginatedResponse,
  sendCreated,
  sendNoContent,
};
