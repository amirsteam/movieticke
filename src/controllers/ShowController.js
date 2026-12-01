const asyncHandler = require('../utils/asyncHandler');
const ShowService = require('../services/ShowService');
const { sendSuccess, sendCreated, sendPaginatedResponse } = require('../utils/response');

/**
 * Show Controller
 */

const auditContext = (req) => ({
  actor: req.user,
  ip: req.ip,
  userAgent: req.get('user-agent'),
});

/** @route GET /api/v1/shows */
const listShows = asyncHandler(async (req, res) => {
  const result = await ShowService.listShows(req.query);
  sendPaginatedResponse(res, result, 'Shows retrieved successfully');
});

/** @route GET /api/v1/shows/:id */
const getShow = asyncHandler(async (req, res) => {
  const show = await ShowService.getShow(req.params.id);
  sendSuccess(res, { show }, 'Show retrieved successfully');
});

/** @route GET /api/v1/shows/:id/seats */
const getSeatMap = asyncHandler(async (req, res) => {
  const seatMap = await ShowService.getSeatMap(req.params.id, req.user || null);
  sendSuccess(res, { seatMap }, 'Seat map retrieved successfully');
});

/** @route GET /api/v1/movies/:idOrSlug/showtimes */
const getShowtimes = asyncHandler(async (req, res) => {
  const showtimes = await ShowService.getShowtimes(req.params.idOrSlug, req.query);
  sendSuccess(res, showtimes, 'Showtimes retrieved successfully');
});

/** @route POST /api/v1/shows */
const createShow = asyncHandler(async (req, res) => {
  const show = await ShowService.createShow(auditContext(req), req.body);
  sendCreated(res, { show }, 'Show scheduled successfully');
});

/** @route POST /api/v1/shows/bulk */
const createShows = asyncHandler(async (req, res) => {
  const shows = await ShowService.createShows(auditContext(req), req.body);
  sendCreated(res, { shows }, `${shows.length} shows scheduled successfully`);
});

/** @route PATCH /api/v1/shows/:id */
const updateShow = asyncHandler(async (req, res) => {
  const show = await ShowService.updateShow(auditContext(req), req.params.id, req.body);
  sendSuccess(res, { show }, 'Show updated successfully');
});

/** @route PATCH /api/v1/shows/:id/cancel */
const cancelShow = asyncHandler(async (req, res) => {
  const show = await ShowService.cancelShow(auditContext(req), req.params.id, req.body);
  sendSuccess(res, { show }, 'Show cancelled');
});

module.exports = {
  listShows,
  getShow,
  getSeatMap,
  getShowtimes,
  createShow,
  createShows,
  updateShow,
  cancelShow,
};
