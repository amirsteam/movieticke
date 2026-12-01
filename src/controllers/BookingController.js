const asyncHandler = require('../utils/asyncHandler');
const BookingService = require('../services/BookingService');
const { sendSuccess, sendCreated, sendPaginatedResponse } = require('../utils/response');

/**
 * Booking Controller
 */

/** @route POST /api/v1/bookings/lock-seats */
const lockSeats = asyncHandler(async (req, res) => {
  const hold = await BookingService.lockSeats(req.user, req.body);
  sendSuccess(res, hold, 'Seats held');
});

/** @route DELETE /api/v1/bookings/lock-seats */
const releaseSeats = asyncHandler(async (req, res) => {
  const result = await BookingService.releaseSeats(req.user, req.body);
  sendSuccess(res, result, 'Seats released');
});

/** @route POST /api/v1/bookings */
const createBooking = asyncHandler(async (req, res) => {
  const { booking, created } = await BookingService.createBooking(req.user, req.body, {
    ip: req.ip,
    userAgent: req.get('user-agent'),
  });
  if (created) {
    sendCreated(res, { booking }, 'Booking created; complete payment before it expires');
  } else {
    sendSuccess(res, { booking }, 'Existing pending booking returned');
  }
});

/** @route GET /api/v1/bookings/me */
const listMyBookings = asyncHandler(async (req, res) => {
  const result = await BookingService.listMyBookings(req.user, req.query);
  sendPaginatedResponse(res, result, 'Bookings retrieved successfully');
});

/** @route GET /api/v1/bookings/:id */
const getBooking = asyncHandler(async (req, res) => {
  const booking = await BookingService.getBooking(req.user, req.params.id);
  sendSuccess(res, { booking }, 'Booking retrieved successfully');
});

module.exports = {
  lockSeats,
  releaseSeats,
  createBooking,
  listMyBookings,
  getBooking,
};
