const Joi = require('joi');
const { validate } = require('../middlewares/validator');
const Movie = require('../models/Movie.model');
const { SLUG_PATTERN } = require('../utils/slug');

/**
 * Movie Validation Schemas
 * Enum values come from the Movie model, so the two never drift.
 */

const enumOf = (path) => Movie.schema.path(path).enumValues;
const arrayEnumOf = (path) => Movie.schema.path(path).caster.enumValues;

const LANGUAGES = enumOf('language');
const RATINGS = enumOf('rating');
const STATUSES = enumOf('status');
const GENRES = arrayEnumOf('genre');
const SUBTITLES = arrayEnumOf('subtitles');

const SORTS = {
  releaseDate: { releaseDate: 1 },
  '-releaseDate': { releaseDate: -1 },
  popularity: { popularity: 1 },
  '-popularity': { popularity: -1 },
  rating: { averageRating: 1 },
  '-rating': { averageRating: -1 },
  title: { title: 1 },
  '-title': { title: -1 },
};

const url = Joi.string().trim().uri({ scheme: ['http', 'https'] }).max(2000);

/** Fields shared by create and update; `required` marks the create-only requirements. */
const movieFields = {
  title: Joi.string().trim().min(1).max(200),
  titleNepali: Joi.string().trim().max(200).allow(''),
  description: Joi.string().trim().min(1).max(2000),
  descriptionNepali: Joi.string().trim().max(2000).allow(''),
  duration: Joi.number().integer().min(1).max(600),
  releaseDate: Joi.date().iso(),
  language: Joi.string().valid(...LANGUAGES),
  subtitles: Joi.array().items(Joi.string().valid(...SUBTITLES)).unique(),
  genre: Joi.array().items(Joi.string().valid(...GENRES)).min(1).unique(),
  rating: Joi.string().valid(...RATINGS),
  director: Joi.string().trim().min(1).max(200),
  cast: Joi.array()
    .items(
      Joi.object({
        name: Joi.string().trim().min(1).max(200).required(),
        role: Joi.string().trim().max(200).allow(''),
        image: url.allow(''),
      })
    )
    .max(100),
  producers: Joi.array().items(Joi.string().trim().max(200)).max(50),
  productionHouse: Joi.string().trim().max(200).allow(''),
  country: Joi.string().trim().max(100),
  poster: url,
  banner: url.allow(''),
  trailer: url.allow(''),
  gallery: Joi.array().items(url).max(50),
  isFeatured: Joi.boolean(),
  tags: Joi.array().items(Joi.string().trim().lowercase().max(50)).max(30).unique(),
  metaDescription: Joi.string().trim().max(300).allow(''),
};

const REQUIRED_ON_CREATE = [
  'title',
  'description',
  'duration',
  'releaseDate',
  'language',
  'genre',
  'rating',
  'director',
  'poster',
];

const createMovieSchema = Joi.object({
  ...movieFields,
  // A new movie starts as coming_soon (or now_showing once released); see PATCH /:id/status
  status: Joi.string().valid('coming_soon', 'now_showing'),
}).fork(REQUIRED_ON_CREATE, (field) => field.required());

const updateMovieSchema = Joi.object({
  ...movieFields,
  // Keep the slug stable on title edits unless explicitly asked to regenerate it
  regenerateSlug: Joi.boolean(),
})
  .min(1)
  .messages({ 'object.min': 'Provide at least one field to update' });

const statusSchema = Joi.object({
  status: Joi.string()
    .valid(...STATUSES)
    .required(),
});

const pagination = {
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number().integer().min(1).max(100).default(20),
};

const listMoviesSchema = Joi.object({
  ...pagination,
  status: Joi.string().valid(...STATUSES),
  genre: Joi.string().valid(...GENRES),
  language: Joi.string().valid(...LANGUAGES),
  rating: Joi.string().valid(...RATINGS),
  q: Joi.string().trim().min(1).max(100),
  sort: Joi.string().valid(...Object.keys(SORTS)),
  includeInactive: Joi.boolean().default(false),
});

const simpleListSchema = Joi.object(pagination);

const idOrSlugSchema = Joi.object({
  idOrSlug: Joi.alternatives()
    .try(Joi.string().hex().length(24), Joi.string().max(220).pattern(SLUG_PATTERN))
    .required()
    .messages({ 'alternatives.match': 'Must be a movie id or slug' }),
});

module.exports = {
  SORTS,
  validateCreateMovie: validate(createMovieSchema),
  validateUpdateMovie: validate(updateMovieSchema),
  validateMovieStatus: validate(statusSchema),
  validateListMovies: validate(listMoviesSchema, 'query'),
  validateSimpleList: validate(simpleListSchema, 'query'),
  validateIdOrSlug: validate(idOrSlugSchema, 'params'),
};
