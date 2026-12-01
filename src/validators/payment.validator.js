const Joi = require('joi');
const { validate, commonSchemas } = require('../middlewares/validator');
const Payment = require('../models/Payment.model');

/**
 * Payment Validation Schemas
 * (whether a method is available depends on configuration; PaymentService checks it)
 */

const STATUSES = Payment.schema.path('status').enumValues;

const initiateSchema = Joi.object({
  bookingId: commonSchemas.objectId.required(),
  method: Joi.string().valid('esewa', 'khalti', 'mock').required(),
});

const verifySchema = Joi.object({
  transactionId: Joi.string().trim().pattern(/^TXN-\d{8}-[A-Z0-9]{10}$/).required().messages({
    'string.pattern.base': 'Invalid transaction id',
  }),
  // Mock gateway only: the simulated outcome
  mockStatus: Joi.string().valid('success', 'pending', 'failed', 'cancelled'),
});

const listSchema = Joi.object({
  status: Joi.string().valid(...STATUSES),
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number().integer().min(1).max(100).default(20),
});

const listRefundsSchema = Joi.object({
  status: Joi.string().valid('pending', 'completed', 'all').default('pending'),
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number().integer().min(1).max(100).default(20),
});

const processRefundSchema = Joi.object({
  // Bank or gateway reference of the refund made outside the API
  reference: Joi.string().trim().min(1).max(200).required(),
  // NPR; defaults to the requested refund, or the full payment for flagged payments
  amount: Joi.number().positive().precision(2),
});

module.exports = {
  validateListRefunds: validate(listRefundsSchema, 'query'),
  validateProcessRefund: validate(processRefundSchema),
  validateInitiate: validate(initiateSchema),
  validateVerify: validate(verifySchema),
  validateListPayments: validate(listSchema, 'query'),
};
