const Joi = require('joi');
const { validate, commonSchemas } = require('../middlewares/validator');
const Show = require('../models/Show.model');
const Cinema = require('../models/Cinema.model');
const { DATE_PATTERN } = require('../utils/time');

/**
 * Show Validation Schemas
 */

const SHOW_TYPES = Show.schema.path('showType').enumValues;
const SEAT_TYPES = Show.schema.path('seats').schema.path('type').enumValues;
const CITIES = Cinema.schema.path('location.city').enumValues;

const futureTime = Joi.date().iso().greater('now').messages({
  'date.greater': 'Start time must be in the future',
});
const nepalDate = Joi.string().pattern(DATE_PATTERN).messages({
  'string.pattern.base': 'Date must be YYYY-MM-DD (Nepal calendar day)',
});
const price = Joi.number().min(0);

/** Fields every new show may set (besides movie, hall and start time) */
const showFields = {
  showType: Joi.string().valid(...SHOW_TYPES).required(),
  // Defaults to the movie's language
  language: Joi.string().trim().min(1).max(50),
  subtitles: Joi.array().items(Joi.string().trim().max(50)).unique().max(10),
  // Defaults to the hall's basePrice / pricing
  basePrice: price,
  pricing: Joi.object(Object.fromEntries(SEAT_TYPES.map((t) => [t, price]))),
  // 'scheduled' = created but not on sale yet
  status: Joi.string().valid('scheduled', 'open_for_booking').default('open_for_booking'),
  isPremiere: Joi.boolean(),
};

const createShowSchema = Joi.object({
  movie: commonSchemas.objectId.required(),
  hall: commonSchemas.objectId.required(),
  startTime: futureTime.required(),
  ...showFields,
});

const bulkShowSchema = Joi.object({
  movie: commonSchemas.objectId.required(),
  hall: commonSchemas.objectId.required(),
  startTimes: Joi.array().items(futureTime).min(1).max(100).unique((a, b) => a.getTime() === b.getTime()).required(),
  ...showFields,
});

const updateShowSchema = Joi.object({
  startTime: futureTime,
  basePrice: price,
  pricing: showFields.pricing,
  language: showFields.language,
  subtitles: showFields.subtitles,
  isPremiere: Joi.boolean(),
  // Pause sales ('scheduled') or (re)open them ('open_for_booking')
  status: Joi.string().valid('scheduled', 'open_for_booking'),
})
  .min(1)
  .messages({ 'object.min': 'Provide at least one field to update' });

const cancelShowSchema = Joi.object({
  reason: Joi.string().trim().max(500),
});

const listShowsSchema = Joi.object({
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number().integer().min(1).max(100).default(20),
  movie: commonSchemas.objectId,
  cinema: commonSchemas.objectId,
  city: Joi.string().valid(...CITIES),
  date: nepalDate,
  showType: Joi.string().valid(...SHOW_TYPES),
  language: Joi.string().trim().max(50),
  includeSoldOut: Joi.boolean().default(false),
});

const showtimesSchema = Joi.object({
  date: nepalDate,
  city: Joi.string().valid(...CITIES),
});

module.exports = {
  validateCreateShow: validate(createShowSchema),
  validateBulkShows: validate(bulkShowSchema),
  validateUpdateShow: validate(updateShowSchema),
  validateCancelShow: validate(cancelShowSchema),
  validateListShows: validate(listShowsSchema, 'query'),
  validateShowtimes: validate(showtimesSchema, 'query'),
};
