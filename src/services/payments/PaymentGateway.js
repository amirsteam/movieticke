const config = require('../../config');
const { AppError } = require('../../utils/errors');

/**
 * Payment gateway interface.
 *
 * Every gateway turns its own vocabulary into one normalized lookup result, so
 * PaymentService never sees gateway-specific statuses:
 *
 *   { status: 'success' | 'pending' | 'failed' | 'cancelled' | 'refunded',
 *     amount: number|null,            // NPR actually paid, as the gateway reports it
 *     gatewayTransactionId: string|null,
 *     details: Object }               // non-secret fields worth keeping on the payment
 *
 * Methods:
 *   isConfigured()                  → boolean (offered to customers only when true)
 *   initiate(payment, booking)      → { redirect: { method: 'GET'|'POST', url, fields? }, refs }
 *                                     `refs` are merged into payment.gateway
 *   parseCallback(query)            → { transactionId?, pidx?, signatureValid: boolean|null }
 *                                     identifies the payment only; never trusted for the outcome
 *   lookup(payment)                 → normalized result (server-to-server, authoritative)
 *   refund(payment, amount)         → { refundTransactionId }
 */
class PaymentGateway {
  constructor(name) {
    this.name = name;
  }

  isConfigured() {
    return false;
  }

  async initiate() {
    throw new Error(`${this.name}: initiate not implemented`);
  }

  parseCallback() {
    throw new Error(`${this.name}: parseCallback not implemented`);
  }

  async lookup() {
    throw new Error(`${this.name}: lookup not implemented`);
  }

  async refund() {
    throw new GatewayError(`${this.name}: refunds through the API are not supported; refund manually`, 501);
  }
}

/** A gateway call failed. The message is safe to show; raw gateway bodies are not exposed. */
class GatewayError extends AppError {
  constructor(message = 'The payment gateway could not be reached, please try again', statusCode = 502) {
    super(message, statusCode);
  }
}

/**
 * JSON request to a gateway with a timeout. Returns { status, body } for any HTTP status
 * (some gateways answer 400 with a meaningful body); throws GatewayError on network errors.
 */
const requestJson = async (url, { method = 'GET', headers = {}, body } = {}) => {
  let response;
  try {
    response = await fetch(url, {
      method,
      headers: { Accept: 'application/json', ...(body && { 'Content-Type': 'application/json' }), ...headers },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(config.payment.timeoutMs),
    });
  } catch (error) {
    throw new GatewayError();
  }
  const text = await response.text();
  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch (error) {
    parsed = null;
  }
  return { status: response.status, body: parsed };
};

/** NPR (up to 2 decimals) → integer paisa */
const toPaisa = (npr) => Math.round(Number(npr) * 100);

module.exports = { PaymentGateway, GatewayError, requestJson, toPaisa };
