const express = require('express');
const CinemaController = require('../controllers/CinemaController');
const { protect, restrictTo, optionalAuth, canManageCinema } = require('../middlewares/auth');
const { validateObjectId, validateObjectIds } = require('../middlewares/validator');
const {
  validateCreateCinema,
  validateUpdateCinema,
  validateListCinemas,
  validateCinemaIdOrSlug,
} = require('../validators/cinema.validator');
const {
  validateCreateHall,
  validateUpdateHall,
  validateUpdateSeats,
  validateMaintenance,
  validateListHalls,
} = require('../validators/hall.validator');

/**
 * Cinema Routes
 * Base path: /api/v1/cinemas
 *
 * Public reads; admin creates and deletes; admin or the cinema's manager
 * (canManageCinema) updates the cinema and manages its halls.
 * Param ids are validated before canManageCinema looks the cinema up.
 */
const router = express.Router();
const halls = express.Router({ mergeParams: true });

const staff = [protect, restrictTo('admin', 'cinema_manager')];

// =====================================
// Halls: /cinemas/:cinemaId/halls
// =====================================
const cinemaParam = validateObjectIds('cinemaId');
const hallParams = validateObjectIds('cinemaId', 'hallId');

halls.use(staff);
halls.get('/', cinemaParam, canManageCinema, validateListHalls, CinemaController.listHalls);
halls.post('/', cinemaParam, canManageCinema, validateCreateHall, CinemaController.createHall);
halls.get('/:hallId', hallParams, canManageCinema, CinemaController.getHall);
halls.get('/:hallId/layout', hallParams, canManageCinema, CinemaController.getHallLayout);
halls.patch('/:hallId', hallParams, canManageCinema, validateUpdateHall, CinemaController.updateHall);
halls.patch(
  '/:hallId/seats',
  hallParams,
  canManageCinema,
  validateUpdateSeats,
  CinemaController.updateHallSeats
);
halls.patch(
  '/:hallId/maintenance',
  hallParams,
  canManageCinema,
  validateMaintenance,
  CinemaController.setHallMaintenance
);
halls.delete('/:hallId', hallParams, canManageCinema, CinemaController.deleteHall);

router.use('/:cinemaId/halls', halls);

// =====================================
// Cinemas
// =====================================

// Public (optionalAuth: admins also see inactive cinemas and the manager field)
router.get('/', optionalAuth, validateListCinemas, CinemaController.listCinemas);
router.get('/:idOrSlug', optionalAuth, validateCinemaIdOrSlug, CinemaController.getCinema);

router.post('/', protect, restrictTo('admin'), validateCreateCinema, CinemaController.createCinema);
router.patch(
  '/:id',
  staff,
  validateObjectId(),
  canManageCinema,
  validateUpdateCinema,
  CinemaController.updateCinema
);
router.delete('/:id', protect, restrictTo('admin'), validateObjectId(), CinemaController.deleteCinema);

module.exports = router;
