const express = require('express');
const ReportController = require('../controllers/ReportController');
const { protect, restrictTo } = require('../middlewares/auth');
const { validateObjectId } = require('../middlewares/validator');
const { validateSalesReport } = require('../validators/report.validator');

/**
 * Cinema-manager Routes
 * Base path: /api/v1/manager
 * Everything is limited to the cinemas whose manager is the current user.
 */
const router = express.Router();

router.use(protect, (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

router.get('/dashboard', restrictTo('cinema_manager'), ReportController.managerDashboard);
router.get('/reports/sales', restrictTo('cinema_manager'), validateSalesReport, ReportController.managerSales);
// Admins may use the door list too
router.get(
  '/shows/:id/bookings',
  restrictTo('cinema_manager', 'admin'),
  validateObjectId(),
  ReportController.showAttendees
);

module.exports = router;
