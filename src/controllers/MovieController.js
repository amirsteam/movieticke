const asyncHandler = require('../utils/asyncHandler');
const MovieService = require('../services/MovieService');
const { sendSuccess, sendCreated, sendPaginatedResponse } = require('../utils/response');

/**
 * Movie Controller
 */

const auditContext = (req) => ({
  actor: req.user,
  ip: req.ip,
  userAgent: req.get('user-agent'),
});

/** @route GET /api/v1/movies */
const listMovies = asyncHandler(async (req, res) => {
  const result = await MovieService.listMovies(req.query, req.user || null);
  sendPaginatedResponse(res, result, 'Movies retrieved successfully');
});

/** @route GET /api/v1/movies/featured */
const listFeatured = asyncHandler(async (req, res) => {
  const result = await MovieService.listFeatured(req.query);
  sendPaginatedResponse(res, result, 'Featured movies retrieved successfully');
});

/** @route GET /api/v1/movies/now-showing */
const listNowShowing = asyncHandler(async (req, res) => {
  const result = await MovieService.listNowShowing(req.query);
  sendPaginatedResponse(res, result, 'Now showing movies retrieved successfully');
});

/** @route GET /api/v1/movies/coming-soon */
const listComingSoon = asyncHandler(async (req, res) => {
  const result = await MovieService.listComingSoon(req.query);
  sendPaginatedResponse(res, result, 'Coming soon movies retrieved successfully');
});

/** @route GET /api/v1/movies/:idOrSlug */
const getMovie = asyncHandler(async (req, res) => {
  const movie = await MovieService.getMovie(req.params.idOrSlug, req.user || null);
  sendSuccess(res, { movie }, 'Movie retrieved successfully');
});

/** @route POST /api/v1/movies */
const createMovie = asyncHandler(async (req, res) => {
  const movie = await MovieService.createMovie(auditContext(req), req.body);
  sendCreated(res, { movie }, 'Movie created successfully');
});

/** @route PATCH /api/v1/movies/:id */
const updateMovie = asyncHandler(async (req, res) => {
  const movie = await MovieService.updateMovie(auditContext(req), req.params.id, req.body);
  sendSuccess(res, { movie }, 'Movie updated successfully');
});

/** @route PATCH /api/v1/movies/:id/status */
const changeStatus = asyncHandler(async (req, res) => {
  const movie = await MovieService.changeStatus(auditContext(req), req.params.id, req.body.status);
  sendSuccess(res, { movie }, 'Movie status updated successfully');
});

/** @route DELETE /api/v1/movies/:id */
const deleteMovie = asyncHandler(async (req, res) => {
  await MovieService.deleteMovie(auditContext(req), req.params.id);
  sendSuccess(res, null, 'Movie deleted successfully');
});

module.exports = {
  listMovies,
  listFeatured,
  listNowShowing,
  listComingSoon,
  getMovie,
  createMovie,
  updateMovie,
  changeStatus,
  deleteMovie,
};
