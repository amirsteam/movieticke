const express = require('express');
const MovieController = require('../controllers/MovieController');
const ShowController = require('../controllers/ShowController');
const { validateShowtimes } = require('../validators/show.validator');
const { protect, restrictTo, optionalAuth } = require('../middlewares/auth');
const { validateObjectId } = require('../middlewares/validator');
const {
  validateCreateMovie,
  validateUpdateMovie,
  validateMovieStatus,
  validateListMovies,
  validateSimpleList,
  validateIdOrSlug,
} = require('../validators/movie.validator');

const router = express.Router();

/**
 * Movie Routes
 * Base path: /api/v1/movies
 * Fixed paths are registered before /:idOrSlug.
 */

const adminOnly = [protect, restrictTo('admin')];

// Public (optionalAuth: admins additionally see inactive movies)
router.get('/', optionalAuth, validateListMovies, MovieController.listMovies);
router.get('/featured', validateSimpleList, MovieController.listFeatured);
router.get('/now-showing', validateSimpleList, MovieController.listNowShowing);
router.get('/coming-soon', validateSimpleList, MovieController.listComingSoon);
router.get('/:idOrSlug', optionalAuth, validateIdOrSlug, MovieController.getMovie);
router.get('/:idOrSlug/showtimes', validateIdOrSlug, validateShowtimes, ShowController.getShowtimes);

// Admin
router.post('/', adminOnly, validateCreateMovie, MovieController.createMovie);
router.patch('/:id', adminOnly, validateObjectId(), validateUpdateMovie, MovieController.updateMovie);
router.patch(
  '/:id/status',
  adminOnly,
  validateObjectId(),
  validateMovieStatus,
  MovieController.changeStatus
);
router.delete('/:id', adminOnly, validateObjectId(), MovieController.deleteMovie);

module.exports = router;
