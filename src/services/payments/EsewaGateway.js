/**
 * eSewa ePay v2.
 *
 * SOURCE STATUS (read before enabling in production): the official page
 * https://developer.esewa.com.np (ePay v2) is rendered client-side and could not be read
 * when this was written (2026-12-01). What is implemented is the scheme that several
 * independent integration guides agree on:
 *   - the browser POSTs a form to the ePay v2 form URL with amount, tax_amount, total_amount,
 *     transaction_uuid, product_code, product_service_charge, product_delivery_charge,
 *     success_url, failure_url, signed_field_names and signature;
 *   - signature = base64(HMAC-SHA256(secret, "<f1>=<v1>,<f2>=<v2>,...")) over the fields
 *     listed in signed_field_names, in that order ("total_amount,transaction_uuid,product_code");
 *   - success_url receives ?data=<base64 JSON> with transaction_code, status, total_amount,
 *     transaction_uuid, product_code, signed_field_names and signature (same scheme);
 *   - the transaction status API is a GET with product_code, total_amount and
 *     transaction_uuid, returning a status such as COMPLETE, PENDING, FULL_REFUND,
 *     PARTIAL_REFUND, AMBIGUOUS, NOT_FOUND or CANCELED.
 * Sources disagree on the sandbox host of the status API, so NO URL, product code or key
 * is hard-coded: the gateway stays disabled until ESEWA_FORM_URL, ESEWA_STATUS_URL,
 * ESEWA_PRODUCT_CODE and ESEWA_SECRET_KEY are set from the official docs. Verify the whole
 * flow in eSewa's sandbox first. Refunds are manual (refund() throws).
 */
const crypto = require('crypto');
const config = require('../../config');
const { PaymentGateway, GatewayError, requestJson } = require('./PaymentGateway');

const SIGNED_FIELDS = ['total_amount', 'transaction_uuid', 'product_code'];

const STATUS_MAP = {
  COMPLETE: 'success',
  PENDING: 'pending',
  AMBIGUOUS: 'pending',
  NOT_FOUND: 'failed',
  CANCELED: 'cancelled',
  FULL_REFUND: 'refunded',
  PARTIAL_REFUND: 'refunded',
};

/**
 * base64(HMAC-SHA256(secret, "name=value,name=value,...")) over `signedFieldNames`
 * @param {Object} fields
 * @param {string[]} signedFieldNames
 * @param {string} secret
 */
const sign = (fields, signedFieldNames, secret) => {
  const message = signedFieldNames.map((name) => `${name}=${fields[name]}`).join(',');
  return crypto.createHmac('sha256', secret).update(message).digest('base64');
};

const safeEqual = (a, b) => {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
};

class EsewaGateway extends PaymentGateway {
  constructor() {
    super('esewa');
  }

  isConfigured() {
    const { productCode, secretKey, formUrl, statusUrl } = config.payment.esewa;
    return Boolean(productCode && secretKey && formUrl && statusUrl);
  }

  /** Form fields for the browser POST (exported for tests) */
  buildForm(payment) {
    const { productCode, secretKey } = config.payment.esewa;
    const totalAmount = String(payment.amount);
    const callback = `${config.payment.publicApiUrl}/payments/esewa/callback`;
    const fields = {
      amount: totalAmount,
      tax_amount: '0',
      product_service_charge: '0',
      product_delivery_charge: '0',
      total_amount: totalAmount,
      transaction_uuid: payment.transactionId,
      product_code: productCode,
      success_url: callback,
      // eSewa adds nothing we can rely on to the failure redirect, so carry our id
      failure_url: `${callback}?transactionId=${encodeURIComponent(payment.transactionId)}&result=failure`,
      signed_field_names: SIGNED_FIELDS.join(','),
    };
    fields.signature = sign(fields, SIGNED_FIELDS, secretKey);
    return fields;
  }

  async initiate(payment) {
    const fields = this.buildForm(payment);
    return {
      redirect: { method: 'POST', url: config.payment.esewa.formUrl, fields },
      refs: {
        provider: 'esewa',
        orderId: payment.transactionId,
        eSewa: {
          productId: fields.product_code,
          totalAmount: fields.total_amount,
          successUrl: fields.success_url,
          failureUrl: fields.failure_url,
        },
      },
    };
  }

  /**
   * Decode and check the success redirect (?data=base64 JSON). A bad signature means the
   * redirect was not produced by eSewa. The outcome still comes only from lookup().
   */
  parseCallback(query) {
    if (!query.data) {
      return { transactionId: query.transactionId ? String(query.transactionId) : undefined, signatureValid: null };
    }
    let data;
    try {
      data = JSON.parse(Buffer.from(String(query.data), 'base64').toString('utf8'));
    } catch (error) {
      return { transactionId: undefined, signatureValid: false };
    }
    return { transactionId: data.transaction_uuid, signatureValid: this.verifySignature(data) };
  }

  /** Check a signed payload (callback data) against its own signed_field_names */
  verifySignature(data) {
    if (!data || typeof data.signed_field_names !== 'string' || !data.signature) return false;
    const names = data.signed_field_names.split(',').map((n) => n.trim()).filter(Boolean);
    if (!names.length || names.some((name) => data[name] === undefined)) return false;
    return safeEqual(sign(data, names, config.payment.esewa.secretKey), data.signature);
  }

  async lookup(payment) {
    const { productCode, statusUrl } = config.payment.esewa;
    const totalAmount = (payment.gateway && payment.gateway.eSewa && payment.gateway.eSewa.totalAmount)
      || String(payment.amount);
    const url = new URL(statusUrl);
    url.searchParams.set('product_code', productCode);
    url.searchParams.set('total_amount', totalAmount);
    url.searchParams.set('transaction_uuid', payment.transactionId);

    const { status, body } = await requestJson(url.toString());
    if (status !== 200 || !body || !body.status) {
      throw new GatewayError('eSewa status check failed, please try again');
    }
    return this.normalizeLookup(body);
  }

  normalizeLookup(body) {
    const amount = Number(body.total_amount);
    return {
      status: STATUS_MAP[body.status] || 'pending',
      amount: Number.isFinite(amount) ? amount : null,
      gatewayTransactionId: body.ref_id || body.transaction_code || null,
      details: { status: body.status, ref_id: body.ref_id, transaction_uuid: body.transaction_uuid },
    };
  }
}

module.exports = EsewaGateway;
module.exports.sign = sign;
module.exports.SIGNED_FIELDS = SIGNED_FIELDS;
