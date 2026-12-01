const asyncHandler = require('../utils/asyncHandler');
const PaymentService = require('../services/PaymentService');
const AuditService = require('../services/AuditService');
const { availableMethods } = require('../services/payments');
const config = require('../config');
const { sendSuccess, sendCreated, sendPaginatedResponse } = require('../utils/response');

/**
 * Payment Controller
 */

/** Where the browser lands after a gateway redirect */
const clientResultUrl = ({ outcome, payment, booking }) => {
  const url = new URL(`${config.clientUrl}/payment/result`);
  url.searchParams.set('outcome', outcome);
  url.searchParams.set('transactionId', payment.transactionId);
  if (booking) url.searchParams.set('bookingId', booking._id.toString());
  return url.toString();
};

/** @route GET /api/v1/payments/methods */
const listMethods = (req, res) => {
  sendSuccess(res, { methods: availableMethods() }, 'Available payment methods');
};

/** @route POST /api/v1/payments/initiate */
const initiate = asyncHandler(async (req, res) => {
  const result = await PaymentService.initiate(req.user, req.body, {
    ip: req.ip,
    userAgent: req.get('user-agent'),
  });
  sendCreated(res, result, 'Payment initiated; redirect the customer to the gateway');
});

/** @route GET /api/v1/payments/:method/callback (esewa, khalti, mock) */
const callback = (method) =>
  asyncHandler(async (req, res) => {
    const result = await PaymentService.handleCallback(method, req.query);
    res.redirect(302, clientResultUrl(result));
  });

/** @route POST /api/v1/payments/verify */
const verify = asyncHandler(async (req, res) => {
  const result = await PaymentService.verify(req.user, req.body);
  sendSuccess(res, result, `Payment ${result.outcome}`);
});

/** @route GET /api/v1/payments/me */
const listMine = asyncHandler(async (req, res) => {
  const result = await PaymentService.listMine(req.user, req.query);
  sendPaginatedResponse(res, result, 'Payments retrieved successfully');
});

/** @route GET /api/v1/payments/:id */
const getPayment = asyncHandler(async (req, res) => {
  const payment = await PaymentService.getPayment(req.user, req.params.id);
  sendSuccess(res, { payment }, 'Payment retrieved successfully');
});

/** @route GET /api/v1/admin/refunds (admin) */
const listRefunds = asyncHandler(async (req, res) => {
  const result = await PaymentService.listRefunds(req.query);
  sendPaginatedResponse(res, result, 'Refunds retrieved successfully');
});

/** @route PATCH /api/v1/admin/refunds/:paymentId (admin) */
const processRefund = asyncHandler(async (req, res) => {
  const payment = await PaymentService.completeRefund(req.params.paymentId, req.body);
  await AuditService.record(
    { actor: req.user, ip: req.ip, userAgent: req.get('user-agent') },
    'refund.process',
    { type: 'Payment', id: payment._id },
    { amount: payment.refund.amount, reference: req.body.reference }
  );
  sendSuccess(res, { payment }, 'Refund marked as processed');
});

module.exports = {
  listRefunds,
  processRefund,
  listMethods,
  initiate,
  esewaCallback: callback('esewa'),
  khaltiCallback: callback('khalti'),
  verify,
  listMine,
  getPayment,
};
