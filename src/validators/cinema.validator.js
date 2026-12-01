const Joi = require('joi');
const { validate, commonSchemas } = require('../middlewares/validator');
const Cinema = require('../models/Cinema.model');
const { SLUG_PATTERN } = require('../utils/slug');

/**
 * Cinema Validation Schemas (enums come from the Cinema model)
 */

const CITIES = Cinema.schema.path('location.city').enumValues;
const PROVINCES = Cinema.schema.path('location.province').enumValues;
const FACILITIES = Cinema.schema.path('facilities').caster.enumValues;

const url = Joi.string().trim().uri({ scheme: ['http', 'https'] }).max(2000);
const time = Joi.string().pattern(/^([01]\d|2[0-3]):[0-5]\d$/).messages({
  'string.pattern.base': 'Time must be HH:MM (24-hour)',
});
const lngLat = Joi.array()
  .ordered(Joi.number().min(-180).max(180).required(), Joi.number().min(-90).max(90).required())
  .length(2)
  .messages({ 'array.length': 'coordinates must be [longitude, latitude]' });

/** Comma-separated or repeated query values → unique array of allowed values */
const listOf = (allowed, label) =>
  Joi.alternatives()
    .try(Joi.array().items(Joi.string()), Joi.string())
    .custom((value, helpers) => {
      const items = (Array.isArray(value) ? value : value.split(','))
        .map((v) => v.trim())
        .filter(Boolean);
      const unknown = items.filter((v) => !allowed.includes(v));
      if (unknown.length) {
        return helpers.message(`Unknown ${label}: ${unknown.join(', ')}`);
      }
      return [...new Set(items)];
    });

/** "lng,lat" → [lng, lat] */
const point = Joi.string()
  .trim()
  .custom((value, helpers) => {
    const parts = value.split(',').map(Number);
    const valid =
      parts.length === 2 &&
      parts.every(Number.isFinite) &&
      Math.abs(parts[0]) <= 180 &&
      Math.abs(parts[1]) <= 90;
    return valid ? parts : helpers.message('near must be "longitude,latitude"');
  });

const locationFields = {
  address: Joi.string().trim().min(1).max(300),
  city: Joi.string().valid(...CITIES),
  province: Joi.string().valid(...PROVINCES),
  landmark: Joi.string().trim().max(200).allow(''),
  coordinates: lngLat.allow(null),
};

const cinemaFields = {
  name: Joi.string().trim().min(1).max(100),
  nameNepali: Joi.string().trim().max(100).allow(''),
  contact: Joi.object({
    phone: Joi.string().trim().min(6).max(30),
    email: Joi.string().trim().email().allow(''),
    website: url.allow(''),
  }),
  facilities: Joi.array().items(Joi.string().valid(...FACILITIES)).unique(),
  images: Joi.array().items(url).max(30),
  logo: url.allow(''),
  operatingHours: Joi.object({ opens: time, closes: time }),
  pricing: Joi.object({ basePrice: Joi.number().min(0) }),
  description: Joi.string().trim().max(2000).allow(''),
  descriptionNepali: Joi.string().trim().max(2000).allow(''),
  isFeatured: Joi.boolean(),
  // A user with role cinema_manager; null unassigns
  manager: commonSchemas.objectId.allow(null),
};

const createCinemaSchema = Joi.object({
  ...cinemaFields,
  name: cinemaFields.name.required(),
  location: Joi.object(locationFields)
    .fork(['address', 'city'], (f) => f.required())
    .required(),
  contact: Joi.object({
    phone: Joi.string().trim().min(6).max(30).required(),
    email: Joi.string().trim().email().allow(''),
    website: url.allow(''),
  }).required(),
});

const updateCinemaSchema = Joi.object({
  ...cinemaFields,
  location: Joi.object(locationFields).min(1),
  regenerateSlug: Joi.boolean(),
})
  .min(1)
  .messages({ 'object.min': 'Provide at least one field to update' });

const listCinemasSchema = Joi.object({
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number().integer().min(1).max(100).default(20),
  city: Joi.string().valid(...CITIES),
  province: Joi.string().valid(...PROVINCES),
  facilities: listOf(FACILITIES, 'facilities'),
  q: Joi.string().trim().min(1).max(100),
  near: point,
  radius: Joi.number().min(0.1).max(200).default(10),
  includeInactive: Joi.boolean().default(false),
})
  .oxor('q', 'near')
  .messages({ 'object.oxor': 'Use either q or near, not both' });

const idOrSlugSchema = Joi.object({
  idOrSlug: Joi.alternatives()
    .try(Joi.string().hex().length(24), Joi.string().max(220).pattern(SLUG_PATTERN))
    .required()
    .messages({ 'alternatives.match': 'Must be a cinema id or slug' }),
});

module.exports = {
  validateCreateCinema: validate(createCinemaSchema),
  validateUpdateCinema: validate(updateCinemaSchema),
  validateListCinemas: validate(listCinemasSchema, 'query'),
  validateCinemaIdOrSlug: validate(idOrSlugSchema, 'params'),
};
