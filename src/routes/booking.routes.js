const express = require('express');
const BookingController = require('../controllers/BookingController');
const { protect, restrictTo } = require('../middlewares/auth');
const { validateObjectId } = require('../middlewares/validator');
const {
  validateSeatSelection,
  validateRelease,
  validateMyBookings,
  validateCancel,
  validateCheckIn,
} = require('../validators/booking.validator');

/**
 * Booking Routes
 * Base path: /api/v1/bookings
 * All routes require a logged-in user. /me and /lock-seats are registered before /:id.
 */
const router = express.Router();

router.use(protect);

router.post('/lock-seats', validateSeatSelection, BookingController.lockSeats);
router.delete('/lock-seats', validateRelease, BookingController.releaseSeats);
router.post('/', validateSeatSelection, BookingController.createBooking);
router.get('/me', validateMyBookings, BookingController.listMyBookings);
router.post('/check-in', restrictTo('admin', 'cinema_manager'), validateCheckIn, BookingController.checkIn);
router.get('/:id', validateObjectId(), BookingController.getBooking);
router.get('/:id/ticket', validateObjectId(), BookingController.getTicket);
router.patch('/:id/cancel', validateObjectId(), validateCancel, BookingController.cancelBooking);

module.exports = router;
