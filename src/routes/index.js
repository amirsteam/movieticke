const express = require('express');

/**
 * Main API router
 * All feature routes will be mounted here
 */
const router = express.Router();

/**
 * Mounted modules (see docs/*_API.md for every endpoint):
 * - /auth     docs/AUTH_API.md     register, login, sessions, profile, email flows
 * - /admin    docs/AUTH_API.md     user management, audit log
 * - /movies   docs/MOVIES_API.md   catalogue (+ /movies/:idOrSlug/showtimes, docs/SHOWS_API.md)
 * - /cinemas  docs/CINEMAS_API.md  cinemas and /cinemas/:cinemaId/halls
 * - /shows    docs/SHOWS_API.md    scheduling, listings, seat maps
 * - /bookings docs/BOOKINGS_API.md seat holds, pending bookings, my bookings
 * - /payments docs/PAYMENTS_API.md eSewa / Khalti / mock payments and confirmation
 * - /manager  docs/ADMIN_API.md   cinema-manager dashboard, sales, door lists (+ /admin reports)
 */

// Health check for API
router.get('/health', (req, res) => {
  res.status(200).json({
    success: true,
    message: 'API is healthy',
    timestamp: new Date().toISOString(),
  });
});

// Mount feature routes
const authRoutes = require('./auth.routes');
const adminRoutes = require('./admin.routes');
const movieRoutes = require('./movie.routes');
const cinemaRoutes = require('./cinema.routes');
const showRoutes = require('./show.routes');
const bookingRoutes = require('./booking.routes');
const paymentRoutes = require('./payment.routes');
const managerRoutes = require('./manager.routes');

router.use('/auth', authRoutes);
router.use('/admin', adminRoutes);
router.use('/movies', movieRoutes);
router.use('/cinemas', cinemaRoutes);
router.use('/shows', showRoutes);
router.use('/bookings', bookingRoutes);
router.use('/payments', paymentRoutes);
router.use('/manager', managerRoutes);

module.exports = router;
