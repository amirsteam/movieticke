const express = require('express');
const ShowController = require('../controllers/ShowController');
const { protect, restrictTo, optionalAuth } = require('../middlewares/auth');
const { validateObjectId } = require('../middlewares/validator');
const {
  validateCreateShow,
  validateBulkShows,
  validateUpdateShow,
  validateCancelShow,
  validateListShows,
} = require('../validators/show.validator');

/**
 * Show Routes
 * Base path: /api/v1/shows
 *
 * Reads are public. Scheduling and changes are for admins and the manager of the
 * show's cinema (checked in ShowService, since the cinema comes from the hall/show).
 */
const router = express.Router();
const staff = [protect, restrictTo('admin', 'cinema_manager')];

router.get('/', validateListShows, ShowController.listShows);
router.post('/', staff, validateCreateShow, ShowController.createShow);
router.post('/bulk', staff, validateBulkShows, ShowController.createShows);
router.get('/:id', validateObjectId(), ShowController.getShow);
router.get('/:id/seats', optionalAuth, validateObjectId(), ShowController.getSeatMap);
router.patch('/:id', staff, validateObjectId(), validateUpdateShow, ShowController.updateShow);
router.patch('/:id/cancel', staff, validateObjectId(), validateCancelShow, ShowController.cancelShow);

module.exports = router;
