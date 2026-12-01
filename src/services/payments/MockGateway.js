const config = require('../../config');
const { PaymentGateway } = require('./PaymentGateway');

/**
 * Deterministic gateway for tests and local development (PAYMENT_MODE=mock).
 *
 * lookup() reports success for the payment's full amount unless an outcome was set:
 *   MockGateway.setOutcome(transactionId, { status: 'failed' })
 *   MockGateway.setOutcome(transactionId, { status: 'success', amount: 1 })   // mismatch
 * Locally, POST /payments/verify { transactionId, mockStatus } sets the outcome first.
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
    const status = outcome.status || 'success';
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
