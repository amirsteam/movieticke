/**
 * Khalti ePayment (KPG-2, web checkout).
 *
 * Source: https://docs.khalti.com/khalti-epayment/ (read 2026-12-01; no version number on
 * the page, footer "© 2025 IME Khalti Limited"). Sandbox base https://dev.khalti.com/api/v2/,
 * production https://khalti.com/api/v2/. Auth header `Authorization: Key <live_secret_key>`
 * (sandbox key from test-admin.khalti.com). Amounts are in paisa, minimum Rs 10 (1000 paisa).
 *   POST /epayment/initiate/ → { pidx, payment_url, expires_at, expires_in }
 *   GET  <return_url>?pidx&status&transaction_id&tidx&amount&total_amount&mobile&purchase_order_id&...
 *   POST /epayment/lookup/ { pidx } → { pidx, total_amount, status, transaction_id, fee, refunded }
 * The docs say to use lookup as the final validation and to treat only "Completed" as
 * success; "Pending"/"Initiated" must be held (not served); "Expired" and "User canceled"
 * come back with HTTP 400 and are failures.
 * Refunds (https://docs.khalti.com/api/refund/) are not wired: the page does not state the
 * HTTP method, so they are processed manually (refund() throws).
 */
const config = require('../../config');
const { PaymentGateway, GatewayError, requestJson, toPaisa } = require('./PaymentGateway');
const { ValidationError } = require('../../utils/errors');

const MIN_AMOUNT_PAISA = 1000;

const STATUS_MAP = {
  Completed: 'success',
  Pending: 'pending',
  Initiated: 'pending',
  Expired: 'cancelled',
  'User canceled': 'cancelled',
  Refunded: 'refunded',
  'Partially Refunded': 'refunded',
};

class KhaltiGateway extends PaymentGateway {
  constructor() {
    super('khalti');
  }

  isConfigured() {
    return Boolean(config.payment.khalti.secretKey);
  }

  headers() {
    return { Authorization: `Key ${config.payment.khalti.secretKey}` };
  }

  /** Request body for /epayment/initiate/ (exported for tests) */
  buildInitiateRequest(payment, booking) {
    const amount = toPaisa(payment.amount);
    if (amount < MIN_AMOUNT_PAISA) {
      throw new ValidationError('Validation failed', [
        { field: 'amount', message: 'Khalti requires at least Rs 10' },
      ]);
    }
    const contact = booking.contactInfo || {};
    return {
      return_url: `${config.payment.publicApiUrl}/payments/khalti/callback`,
      website_url: config.clientUrl,
      amount,
      purchase_order_id: payment.transactionId,
      purchase_order_name: `Movie tickets ${booking.bookingNumber}`,
      customer_info: {
        ...(contact.name && { name: contact.name }),
        ...(contact.email && { email: contact.email }),
        ...(contact.phone && { phone: contact.phone }),
      },
    };
  }

  async initiate(payment, booking) {
    const { status, body } = await requestJson(`${config.payment.khalti.baseUrl}/epayment/initiate/`, {
      method: 'POST',
      headers: this.headers(),
      body: this.buildInitiateRequest(payment, booking),
    });
    if (status !== 200 || !body || !body.pidx || !body.payment_url) {
      throw new GatewayError('Khalti could not start the payment, please try again');
    }
    return {
      redirect: { method: 'GET', url: body.payment_url },
      refs: {
        provider: 'khalti',
        orderId: payment.transactionId,
        khalti: { pidx: body.pidx, purchaseOrderId: payment.transactionId },
        response: { expires_at: body.expires_at, expires_in: body.expires_in },
      },
    };
  }

  /** The redirect identifies the payment; its `status` is never trusted. */
  parseCallback(query) {
    return {
      pidx: query.pidx ? String(query.pidx) : undefined,
      transactionId: query.purchase_order_id ? String(query.purchase_order_id) : undefined,
      signatureValid: null,
    };
  }

  async lookup(payment) {
    const pidx = payment.gateway && payment.gateway.khalti && payment.gateway.khalti.pidx;
    if (!pidx) throw new GatewayError('No Khalti payment to look up', 409);

    const { status, body } = await requestJson(`${config.payment.khalti.baseUrl}/epayment/lookup/`, {
      method: 'POST',
      headers: this.headers(),
      body: { pidx },
    });
    if (!body || !body.status || (status !== 200 && status !== 400)) {
      throw new GatewayError('Khalti lookup failed, please try again');
    }
    return this.normalizeLookup(body);
  }

  /** Lookup body → normalized result (exported for tests) */
  normalizeLookup(body) {
    return {
      status: STATUS_MAP[body.status] || 'pending',
      amount: typeof body.total_amount === 'number' ? body.total_amount / 100 : null,
      gatewayTransactionId: body.transaction_id || null,
      details: {
        pidx: body.pidx,
        status: body.status,
        transaction_id: body.transaction_id,
        fee: body.fee,
        refunded: body.refunded,
      },
    };
  }
}

module.exports = KhaltiGateway;
