/**
 * Async handler wrapper for Express route handlers
 * Eliminates the need for try-catch blocks in async controllers
 * Automatically passes errors to the error handling middleware
 *
 * @param {Function} fn - Async function to wrap
 * @returns {Function} Express middleware
 *
 * @example
 * router.get('/users', asyncHandler(async (req, res) => {
 *   const users = await User.find();
 *   res.json(users);
 * }));
 */
const asyncHandler = (fn) => {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
};

module.exports = asyncHandler;
