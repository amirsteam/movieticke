const Joi = require('joi');
const { validate, commonSchemas } = require('../middlewares/validator');
const Booking = require('../models/Booking.model');

/**
 * Booking Validation Schemas
 * (MAX_SEATS_PER_BOOKING is enforced by BookingService, from config)
 */

const STATUSES = Booking.schema.path('status').enumValues;

const seatLabels = Joi.array()
  .items(Joi.string().trim().uppercase().pattern(/^[A-Z0-9]{1,8}$/))
  .min(1)
  .max(50)
  .unique();

const seatSelectionSchema = Joi.object({
  showId: commonSchemas.objectId.required(),
  seatLabels: seatLabels.required(),
});

const releaseSchema = Joi.object({
  showId: commonSchemas.objectId.required(),
  // Omit to release every seat you hold on the show
  seatLabels,
});

const myBookingsSchema = Joi.object({
  scope: Joi.string().valid('upcoming', 'past', 'all').default('all'),
  status: Joi.string().valid(...STATUSES),
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number().integer().min(1).max(100).default(20),
});

const cancelSchema = Joi.object({
  reason: Joi.string().trim().max(500),
});

const checkInSchema = Joi.object({
  token: Joi.string().trim().max(2000).required(),
});

module.exports = {
  validateCancel: validate(cancelSchema),
  validateCheckIn: validate(checkInSchema),
  validateSeatSelection: validate(seatSelectionSchema),
  validateRelease: validate(releaseSchema),
  validateMyBookings: validate(myBookingsSchema, 'query'),
};
