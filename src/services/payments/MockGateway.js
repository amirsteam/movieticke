const config = require('../../config');
const { PaymentGateway } = require('./PaymentGateway');

/**
 * Deterministic gateway for tests and local development (PAYMENT_MODE=mock).
 *
 * lookup() reports 'pending' (the customer hasn't paid) until an outcome is set:
 *   MockGateway.setOutcome(transactionId, { status: 'success' })              // full amount
 *   MockGateway.setOutcome(transactionId, { status: 'failed' })
 *   MockGateway.setOutcome(transactionId, { status: 'success', amount: 1 })   // mismatch
 * POST /payments/verify on a mock payment sets { status: mockStatus || 'success' } first,
 * unless an outcome is already set, i.e. "the customer paid, then verified". The
 * reconciliation job never sets one, so abandoned mock payments stay pending.
 */
class MockGateway extends PaymentGateway {
  constructor() {
    super('mock');
    this.outcomes = new Map();
  }

  isConfigured() {
    return config.payment.mode === 'mock';
  }

  setOutcome(transactionId, outcome) {
    this.outcomes.set(transactionId, outcome);
  }

  hasOutcome(transactionId) {
    return this.outcomes.has(transactionId);
  }

  clear() {
    this.outcomes.clear();
  }

  async initiate(payment) {
    return {
      redirect: {
        method: 'GET',
        url: `${config.clientUrl}/payment/mock?transactionId=${encodeURIComponent(payment.transactionId)}`,
      },
      refs: { provider: 'mock', orderId: payment.transactionId },
    };
  }

  parseCallback(query) {
    return { transactionId: query.transactionId ? String(query.transactionId) : undefined, signatureValid: null };
  }

  async lookup(payment) {
    const outcome = this.outcomes.get(payment.transactionId) || {};
    const status = outcome.status || 'pending';
    return {
      status,
      amount: outcome.amount !== undefined ? outcome.amount : status === 'success' ? payment.amount : null,
      gatewayTransactionId: status === 'success' ? `MOCK-${payment.transactionId}` : null,
      details: { mock: true, status },
    };
  }

  async refund(payment, amount) {
    return { refundTransactionId: `MOCK-REFUND-${payment.transactionId}-${Math.round(amount * 100)}` };
  }
}

module.exports = MockGateway;
