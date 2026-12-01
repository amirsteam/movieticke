const asyncHandler = require('../utils/asyncHandler');
const ReportService = require('../services/ReportService');
const { toCsv } = require('../utils/csv');
const { sendSuccess } = require('../utils/response');

/**
 * Reports (admin and cinema-manager views)
 */

/** CSV when ?format=csv, or when the client prefers text/csv over JSON */
const wantsCsv = (req) =>
  req.query.format === 'csv' || (!req.query.format && req.accepts(['application/json', 'text/csv']) === 'text/csv');

const sendSales = (req, res, report, scope) => {
  if (!wantsCsv(req)) {
    sendSuccess(res, report, 'Sales report generated');
    return;
  }
  const filename = `sales-${scope}-${report.groupBy}-${report.from}-to-${report.to}.csv`;
  res
    .status(200)
    .set('Content-Type', 'text/csv; charset=utf-8')
    .set('Content-Disposition', `attachment; filename="${filename}"`)
    .set('Cache-Control', 'no-store')
    .send(toCsv(report.rows, ReportService.salesColumns(report.groupBy)));
};

/** @route GET /api/v1/admin/dashboard */
const adminDashboard = asyncHandler(async (req, res) => {
  sendSuccess(res, await ReportService.adminDashboard(), 'Admin dashboard data retrieved successfully');
});

/** @route GET /api/v1/admin/reports/sales */
const adminSales = asyncHandler(async (req, res) => {
  sendSales(req, res, await ReportService.sales(req.query), 'all');
});

/** @route GET /api/v1/admin/lookup */
const lookup = asyncHandler(async (req, res) => {
  sendSuccess(res, await ReportService.lookup(req.query.q), 'Lookup results');
});

/** @route GET /api/v1/manager/dashboard */
const managerDashboard = asyncHandler(async (req, res) => {
  sendSuccess(res, await ReportService.managerDashboard(req.user), 'Manager dashboard data retrieved successfully');
});

/** @route GET /api/v1/manager/reports/sales */
const managerSales = asyncHandler(async (req, res) => {
  sendSales(req, res, await ReportService.managerSales(req.user, req.query), 'my-cinemas');
});

/** @route GET /api/v1/manager/shows/:id/bookings */
const showAttendees = asyncHandler(async (req, res) => {
  sendSuccess(res, await ReportService.showAttendees(req.user, req.params.id), 'Show bookings retrieved successfully');
});

module.exports = {
  adminDashboard,
  adminSales,
  lookup,
  managerDashboard,
  managerSales,
  showAttendees,
};
