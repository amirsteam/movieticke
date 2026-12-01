const defineJob = require('./defineJob');
const config = require('../config');
const Payment = require('../models/Payment.model');
const PaymentService = require('../services/PaymentService');

/**
 * Payments still initiated/pending after PAYMENT_RECONCILE_AFTER_MIN (e.g. the customer
 * closed the browser before the gateway redirect) are looked up with the gateway and
 * settled through the same idempotent path as callbacks.
 * Schedule: every 10 minutes. One failing lookup doesn't stop the others.
 */
module.exports = defineJob('reconcilePayments', async () => {
  const cutoff = new Date(Date.now() - config.jobs.reconcileAfterMinutes * 60 * 1000);
  const stale = await Payment.find({ status: { $in: ['initiated', 'pending'] }, createdAt: { $lte: cutoff } })
    .sort({ createdAt: 1 })
    .limit(config.jobs.batchSize);

  const counts = { checked: stale.length, errors: 0 };
  for (const payment of stale) {
    try {
      const { outcome } = await PaymentService.settle(payment);
      counts[outcome] = (counts[outcome] || 0) + 1;
    } catch (error) {
      counts.errors += 1;
    }
  }
  return counts;
});
