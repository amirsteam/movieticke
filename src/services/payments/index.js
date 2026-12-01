const EsewaGateway = require('./EsewaGateway');
const KhaltiGateway = require('./KhaltiGateway');
const MockGateway = require('./MockGateway');

/**
 * Gateway registry. One instance per gateway, keyed by Payment.paymentMethod.
 * A method is offered only when its gateway is configured.
 */
const gateways = {
  esewa: new EsewaGateway(),
  khalti: new KhaltiGateway(),
  mock: new MockGateway(),
};

/** @returns {import('./PaymentGateway').PaymentGateway|null} */
const getGateway = (method) => {
  const gateway = gateways[method];
  return gateway && gateway.isConfigured() ? gateway : null;
};

/** Gateway for an existing payment, even if it has since been switched off */
const gatewayFor = (payment) => gateways[payment.paymentMethod] || null;

const availableMethods = () => Object.keys(gateways).filter((m) => gateways[m].isConfigured());

module.exports = { gateways, getGateway, gatewayFor, availableMethods };
