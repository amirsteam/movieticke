const Joi = require('joi');
const { validate } = require('../middlewares/validator');
const Hall = require('../models/Hall.model');

/**
 * Hall Validation Schemas (enums come from the Hall model)
 */

const HALL_TYPES = Hall.schema.path('type').enumValues;
const FEATURES = Hall.schema.path('features').caster.enumValues;
const SEAT_TYPES = Hall.schema.path('seatLayout.seats').schema.path('type').enumValues;
const MAX_ROWS = Hall.ROW_LETTERS.length;

const multiplier = Joi.number().min(0.5).max(5);
const price = Joi.number().min(0);

const hallFields = {
  name: Joi.string().trim().min(1).max(50),
  hallNumber: Joi.number().integer().min(1).max(999),
  type: Joi.string().valid(...HALL_TYPES),
  screenSize: Joi.object({ width: Joi.number().positive(), height: Joi.number().positive() }),
  basePrice: price,
  pricing: Joi.object(Object.fromEntries(SEAT_TYPES.map((t) => [t, price]))),
  features: Joi.array().items(Joi.string().valid(...FEATURES)).unique(),
};

/** Generated layout: rows × columns of one type, optionally per-row types and multipliers */
const layoutSchema = Joi.object({
  rows: Joi.number().integer().min(1).max(MAX_ROWS).required(),
  columns: Joi.number().integer().min(1).max(50).required(),
  seatType: Joi.string().valid(...SEAT_TYPES),
  rowTypes: Joi.object().pattern(Joi.string().pattern(/^[A-Z]$/), Joi.string().valid(...SEAT_TYPES)),
  typeMultipliers: Joi.object().pattern(Joi.string().valid(...SEAT_TYPES), multiplier),
  aisles: Joi.array().items(Joi.string().trim().max(50)).max(50),
});

/** Explicit seat, e.g. { row: 'A', number: 3, type: 'vip' } (label defaults to A3) */
const seatSchema = Joi.object({
  row: Joi.string().trim().uppercase().pattern(/^[A-Z]{1,2}$/).required(),
  number: Joi.number().integer().min(1).max(100).required(),
  seatLabel: Joi.string().trim().uppercase().pattern(/^[A-Z0-9]{1,8}$/),
  type: Joi.string().valid(...SEAT_TYPES).default('regular'),
  isActive: Joi.boolean().default(true),
  priceMultiplier: multiplier.default(1),
});

const createHallSchema = Joi.object({
  ...hallFields,
  name: hallFields.name.required(),
  hallNumber: hallFields.hallNumber.required(),
  basePrice: hallFields.basePrice.required(),
  layout: layoutSchema,
  seats: Joi.array().items(seatSchema).min(1).max(1500),
  aisles: Joi.array().items(Joi.string().trim().max(50)).max(50),
})
  .xor('layout', 'seats')
  .messages({ 'object.missing': 'Provide either layout (rows/columns) or seats' });

const updateHallSchema = Joi.object(hallFields)
  .min(1)
  .messages({ 'object.min': 'Provide at least one field to update' });

const updateSeatsSchema = Joi.object({
  seats: Joi.array()
    .items(
      Joi.object({
        seatLabel: Joi.string().trim().uppercase().required(),
        type: Joi.string().valid(...SEAT_TYPES),
        priceMultiplier: multiplier,
        isActive: Joi.boolean(),
      }).or('type', 'priceMultiplier', 'isActive')
    )
    .min(1)
    .max(1500)
    .unique('seatLabel')
    .required(),
});

const maintenanceSchema = Joi.object({
  isMaintenance: Joi.boolean().required(),
});

const listHallsSchema = Joi.object({
  includeInactive: Joi.boolean().default(false),
});

module.exports = {
  validateCreateHall: validate(createHallSchema),
  validateUpdateHall: validate(updateHallSchema),
  validateUpdateSeats: validate(updateSeatsSchema),
  validateMaintenance: validate(maintenanceSchema),
  validateListHalls: validate(listHallsSchema, 'query'),
};
