const config = require('../../src/config');
const EsewaGateway = require('../../src/services/payments/EsewaGateway');
const { GatewayError } = require('../../src/services/payments/PaymentGateway');

const { sign } = EsewaGateway;

/**
 * eSewa ePay v2 signing and callback checks (HTTP mocked).
 *
 * NOTE: the official eSewa doc page could not be read when this was written (see the header
 * of EsewaGateway.js), so the vector below is computed with Node's crypto for the scheme
 * base64(HMAC-SHA256(secret, "total_amount=...,transaction_uuid=...,product_code=...")).
 * It pins the implementation; re-check it against the example in eSewa's docs.
 */

const SANDBOX_LIKE = {
  productCode: 'EPAYTEST',
  secretKey: '8gBm/:&EnhH.1/q',
  formUrl: 'https://esewa.test/api/epay/main/v2/form',
  statusUrl: 'https://esewa.test/api/epay/transaction/status/',
};

const gateway = new EsewaGateway();
const original = { ...config.payment.esewa };
beforeEach(() => Object.assign(config.payment.esewa, SANDBOX_LIKE));
afterEach(() => Object.assign(config.payment.esewa, original));

const payment = { transactionId: 'TXN-20261201-ABCDEF1234', amount: 1186.5 };
const encode = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64');
const respond = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('signature', () => {
  test('HMAC-SHA256 over "name=value" pairs in signed_field_names order, base64', () => {
    const fields = { total_amount: '100', transaction_uuid: '11-201-13', product_code: 'EPAYTEST' };

    expect(sign(fields, ['total_amount', 'transaction_uuid', 'product_code'], '8gBm/:&EnhH.1/q'))
      .toBe('5DZywcrTKD0gia/rsSMcrRHmJl+4Tbol6S+lWgdJ94E=');
  });

  test('field order matters', () => {
    const fields = { total_amount: '100', transaction_uuid: '11-201-13', product_code: 'EPAYTEST' };

    expect(sign(fields, ['product_code', 'total_amount', 'transaction_uuid'], 'k'))
      .not.toBe(sign(fields, ['total_amount', 'transaction_uuid', 'product_code'], 'k'));
  });
});

describe('form', () => {
  test('builds the signed form for the browser POST', async () => {
    const { redirect, refs } = await gateway.initiate(payment);

    expect(redirect).toMatchObject({ method: 'POST', url: SANDBOX_LIKE.formUrl });
    expect(redirect.fields).toMatchObject({
      amount: '1186.5',
      tax_amount: '0',
      product_service_charge: '0',
      product_delivery_charge: '0',
      total_amount: '1186.5',
      transaction_uuid: payment.transactionId,
      product_code: 'EPAYTEST',
      signed_field_names: 'total_amount,transaction_uuid,product_code',
    });
    expect(redirect.fields.success_url).toMatch(/\/payments\/esewa\/callback$/);
    expect(redirect.fields.failure_url).toContain(`transactionId=${payment.transactionId}`);
    expect(gateway.verifySignature(redirect.fields)).toBe(true);
    expect(refs.eSewa).toMatchObject({ productId: 'EPAYTEST', totalAmount: '1186.5' });
  });

  test('is not offered until all four settings are present', () => {
    expect(gateway.isConfigured()).toBe(true);
    config.payment.esewa.statusUrl = undefined;
    expect(gateway.isConfigured()).toBe(false);
  });
});

describe('callback', () => {
  const callbackData = (overrides = {}) => {
    const data = {
      transaction_code: '000AWEO',
      status: 'COMPLETE',
      total_amount: '1186.5',
      transaction_uuid: payment.transactionId,
      product_code: 'EPAYTEST',
      signed_field_names: 'transaction_code,status,total_amount,transaction_uuid,product_code,signed_field_names',
      ...overrides,
    };
    data.signature = sign(data, data.signed_field_names.split(','), SANDBOX_LIKE.secretKey);
    return data;
  };

  test('accepts a correctly signed payload and identifies the payment', () => {
    expect(gateway.parseCallback({ data: encode(callbackData()) })).toEqual({
      transactionId: payment.transactionId,
      signatureValid: true,
    });
  });

  test('rejects a tampered payload', () => {
    const data = { ...callbackData(), total_amount: '1' };

    expect(gateway.parseCallback({ data: encode(data) }).signatureValid).toBe(false);
  });

  test('rejects a payload signed with another key', () => {
    const data = callbackData();
    data.signature = sign(data, data.signed_field_names.split(','), 'another-key');

    expect(gateway.parseCallback({ data: encode(data) }).signatureValid).toBe(false);
  });

  test('rejects garbage and missing signed fields', () => {
    expect(gateway.parseCallback({ data: 'not base64 json' }).signatureValid).toBe(false);
    const data = callbackData();
    delete data.status;
    expect(gateway.parseCallback({ data: encode(data) }).signatureValid).toBe(false);
  });

  test('the failure redirect carries only our transaction id', () => {
    expect(gateway.parseCallback({ transactionId: payment.transactionId, result: 'failure' })).toEqual({
      transactionId: payment.transactionId,
      signatureValid: null,
    });
  });
});

describe('lookup (status API)', () => {
  test('GETs the status URL with product_code, total_amount and transaction_uuid', async () => {
    const fetch = jest.spyOn(global, 'fetch').mockResolvedValue(
      respond(200, { product_code: 'EPAYTEST', transaction_uuid: payment.transactionId, total_amount: 1186.5, status: 'COMPLETE', ref_id: '0001TS9' })
    );

    const result = await gateway.lookup({ ...payment, gateway: { eSewa: { totalAmount: '1186.5' } } });

    const url = new URL(fetch.mock.calls[0][0]);
    expect(`${url.origin}${url.pathname}`).toBe(SANDBOX_LIKE.statusUrl);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      product_code: 'EPAYTEST', total_amount: '1186.5', transaction_uuid: payment.transactionId,
    });
    expect(result).toMatchObject({ status: 'success', amount: 1186.5, gatewayTransactionId: '0001TS9' });
  });

  test.each([
    ['PENDING', 'pending'],
    ['AMBIGUOUS', 'pending'],
    ['NOT_FOUND', 'failed'],
    ['CANCELED', 'cancelled'],
    ['FULL_REFUND', 'refunded'],
    ['SOMETHING_NEW', 'pending'],
  ])('maps %s to %s', async (esewaStatus, status) => {
    jest.spyOn(global, 'fetch').mockResolvedValue(respond(200, { status: esewaStatus, total_amount: 1186.5 }));

    expect((await gateway.lookup(payment)).status).toBe(status);
  });

  test('a failed status call is a GatewayError', async () => {
    jest.spyOn(global, 'fetch').mockResolvedValue(respond(500, { message: 'oops' }));

    await expect(gateway.lookup(payment)).rejects.toBeInstanceOf(GatewayError);
  });
});
