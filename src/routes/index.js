const express = require('express');

/**
 * Main API router
 * All feature routes will be mounted here
 */
const router = express.Router();

/**
 * API route structure (to be implemented):
 *
 * Authentication & Users:
 * - POST   /api/v1/auth/register
 * - POST   /api/v1/auth/login
 * - POST   /api/v1/auth/refresh
 * - GET    /api/v1/users/profile
 *
 * Movies:
 * - GET    /api/v1/movies
 * - GET    /api/v1/movies/:id
 * - POST   /api/v1/movies (admin)
 * - PATCH  /api/v1/movies/:id (admin)
 * - DELETE /api/v1/movies/:id (admin)
 *
 * Cinemas/Theaters:
 * - GET    /api/v1/cinemas
 * - GET    /api/v1/cinemas/:id
 * - POST   /api/v1/cinemas (admin)
 *
 * Showtimes:
 * - GET    /api/v1/showtimes
 * - POST   /api/v1/showtimes (admin)
 *
 * Bookings:
 * - POST   /api/v1/bookings
 * - GET    /api/v1/bookings/:id
 * - GET    /api/v1/bookings/user/me
 * - PATCH  /api/v1/bookings/:id/cancel
 *
 * Payments:
 * - POST   /api/v1/payments/initiate
 * - POST   /api/v1/payments/verify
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

router.use('/auth', authRoutes);
router.use('/admin', adminRoutes);

// TODO: Mount additional routes as they are implemented
// const movieRoutes = require('./movie.routes');
// const cinemaRoutes = require('./cinema.routes');
// const showRoutes = require('./show.routes');
// const bookingRoutes = require('./booking.routes');
// const paymentRoutes = require('./payment.routes');
// router.use('/movies', movieRoutes);
// router.use('/cinemas', cinemaRoutes);
// router.use('/shows', showRoutes);
// router.use('/bookings', bookingRoutes);
// router.use('/payments', paymentRoutes);

module.exports = router;
