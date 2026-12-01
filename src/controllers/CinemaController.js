const asyncHandler = require('../utils/asyncHandler');
const CinemaService = require('../services/CinemaService');
const HallService = require('../services/HallService');
const { sendSuccess, sendCreated, sendPaginatedResponse } = require('../utils/response');

/**
 * Cinema and Hall Controller
 */

const auditContext = (req) => ({
  actor: req.user,
  ip: req.ip,
  userAgent: req.get('user-agent'),
});

// =====================================
// Cinemas
// =====================================

/** @route GET /api/v1/cinemas */
const listCinemas = asyncHandler(async (req, res) => {
  const result = await CinemaService.listCinemas(req.query, req.user || null);
  sendPaginatedResponse(res, result, 'Cinemas retrieved successfully');
});

/** @route GET /api/v1/cinemas/:idOrSlug */
const getCinema = asyncHandler(async (req, res) => {
  const cinema = await CinemaService.getCinema(req.params.idOrSlug, req.user || null);
  sendSuccess(res, { cinema }, 'Cinema retrieved successfully');
});

/** @route POST /api/v1/cinemas */
const createCinema = asyncHandler(async (req, res) => {
  const cinema = await CinemaService.createCinema(auditContext(req), req.body);
  sendCreated(res, { cinema }, 'Cinema created successfully');
});

/** @route PATCH /api/v1/cinemas/:id */
const updateCinema = asyncHandler(async (req, res) => {
  const cinema = await CinemaService.updateCinema(auditContext(req), req.params.id, req.body);
  sendSuccess(res, { cinema }, 'Cinema updated successfully');
});

/** @route DELETE /api/v1/cinemas/:id */
const deleteCinema = asyncHandler(async (req, res) => {
  await CinemaService.deleteCinema(auditContext(req), req.params.id);
  sendSuccess(res, null, 'Cinema deleted successfully');
});

// =====================================
// Halls (/cinemas/:cinemaId/halls)
// =====================================

/** @route GET /api/v1/cinemas/:cinemaId/halls */
const listHalls = asyncHandler(async (req, res) => {
  const halls = await HallService.listHalls(req.params.cinemaId, req.query);
  sendSuccess(res, { halls }, 'Halls retrieved successfully');
});

/** @route GET /api/v1/cinemas/:cinemaId/halls/:hallId */
const getHall = asyncHandler(async (req, res) => {
  const hall = await HallService.getHall(req.params.cinemaId, req.params.hallId);
  sendSuccess(res, { hall }, 'Hall retrieved successfully');
});

/** @route GET /api/v1/cinemas/:cinemaId/halls/:hallId/layout */
const getHallLayout = asyncHandler(async (req, res) => {
  const layout = await HallService.getLayout(req.params.cinemaId, req.params.hallId);
  sendSuccess(res, { layout }, 'Hall layout retrieved successfully');
});

/** @route POST /api/v1/cinemas/:cinemaId/halls */
const createHall = asyncHandler(async (req, res) => {
  const hall = await HallService.createHall(auditContext(req), req.params.cinemaId, req.body);
  sendCreated(res, { hall }, 'Hall created successfully');
});

/** @route PATCH /api/v1/cinemas/:cinemaId/halls/:hallId */
const updateHall = asyncHandler(async (req, res) => {
  const hall = await HallService.updateHall(
    auditContext(req),
    req.params.cinemaId,
    req.params.hallId,
    req.body
  );
  sendSuccess(res, { hall }, 'Hall updated successfully');
});

/** @route PATCH /api/v1/cinemas/:cinemaId/halls/:hallId/seats */
const updateHallSeats = asyncHandler(async (req, res) => {
  const result = await HallService.updateSeats(
    auditContext(req),
    req.params.cinemaId,
    req.params.hallId,
    req.body
  );
  sendSuccess(res, result, 'Seats updated successfully');
});

/** @route PATCH /api/v1/cinemas/:cinemaId/halls/:hallId/maintenance */
const setHallMaintenance = asyncHandler(async (req, res) => {
  const result = await HallService.setMaintenance(
    auditContext(req),
    req.params.cinemaId,
    req.params.hallId,
    req.body.isMaintenance
  );
  sendSuccess(res, result, 'Hall maintenance status updated');
});

/** @route DELETE /api/v1/cinemas/:cinemaId/halls/:hallId */
const deleteHall = asyncHandler(async (req, res) => {
  await HallService.deleteHall(auditContext(req), req.params.cinemaId, req.params.hallId);
  sendSuccess(res, null, 'Hall deleted successfully');
});

module.exports = {
  listCinemas,
  getCinema,
  createCinema,
  updateCinema,
  deleteCinema,
  listHalls,
  getHall,
  getHallLayout,
  createHall,
  updateHall,
  updateHallSeats,
  setHallMaintenance,
  deleteHall,
};
