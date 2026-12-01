const config = require('../../src/config');
const KhaltiGateway = require('../../src/services/payments/KhaltiGateway');
const { GatewayError } = require('../../src/services/payments/PaymentGateway');

/** Khalti ePayment (KPG-2) request mapping and lookup normalization (HTTP mocked). */

const gateway = new KhaltiGateway();
const original = { ...config.payment.khalti };
beforeEach(() => Object.assign(config.payment.khalti, { secretKey: 'test-secret', baseUrl: 'https://dev.khalti.com/api/v2' }));
afterEach(() => Object.assign(config.payment.khalti, original));

const payment = { transactionId: 'TXN-20261201-ABCDEF1234', amount: 1186.5 };
const booking = {
  bookingNumber: 'BKG-20261201-K7Q2ZD',
  contactInfo: { name: 'Sita Sharma', email: 'sita@example.com', phone: '9841234567' },
};
const respond = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('initiate', () => {
  test('maps the payment to the KPG-2 initiate body (amount in paisa)', () => {
    expect(gateway.buildInitiateRequest(payment, booking)).toEqual({
      return_url: `${config.payment.publicApiUrl}/payments/khalti/callback`,
      website_url: config.clientUrl,
      amount: 118650,
      purchase_order_id: payment.transactionId,
      purchase_order_name: 'Movie tickets BKG-20261201-K7Q2ZD',
      customer_info: { name: 'Sita Sharma', email: 'sita@example.com', phone: '9841234567' },
    });
  });

  test('refuses amounts under Rs 10', () => {
    expect(() => gateway.buildInitiateRequest({ ...payment, amount: 9.99 }, booking)).toThrow('Validation failed');
  });

  test('POSTs to /epayment/initiate/ with "Authorization: Key <secret>" and returns the payment_url', async () => {
    const fetch = jest.spyOn(global, 'fetch').mockResolvedValue(respond(200, {
      pidx: 'bZQLD9wRVWo4CdESSfuSsB',
      payment_url: 'https://test-pay.khalti.com/?pidx=bZQLD9wRVWo4CdESSfuSsB',
      expires_at: '2026-12-01T16:26:16.471649+05:45',
      expires_in: 1800,
    }));

    const result = await gateway.initiate(payment, booking);

    const [url, options] = fetch.mock.calls[0];
    expect(url).toBe('https://dev.khalti.com/api/v2/epayment/initiate/');
    expect(options.method).toBe('POST');
    expect(options.headers).toMatchObject({ Authorization: 'Key test-secret', 'Content-Type': 'application/json' });
    expect(JSON.parse(options.body)).toMatchObject({ amount: 118650, purchase_order_id: payment.transactionId });
    expect(result.redirect).toEqual({ method: 'GET', url: 'https://test-pay.khalti.com/?pidx=bZQLD9wRVWo4CdESSfuSsB' });
    expect(result.refs.khalti).toEqual({ pidx: 'bZQLD9wRVWo4CdESSfuSsB', purchaseOrderId: payment.transactionId });
  });

  test('a validation error from Khalti becomes a GatewayError without the raw body', async () => {
    jest.spyOn(global, 'fetch').mockResolvedValue(respond(400, { return_url: ['Enter a valid URL.'], error_key: 'validation_error' }));

    const error = await gateway.initiate(payment, booking).catch((e) => e);

    expect(error).toBeInstanceOf(GatewayError);
    expect(error.message).not.toContain('return_url');
  });

  test('a network failure becomes a GatewayError', async () => {
    jest.spyOn(global, 'fetch').mockRejectedValue(new TypeError('fetch failed'));

    await expect(gateway.initiate(payment, booking)).rejects.toBeInstanceOf(GatewayError);
  });
});

describe('lookup', () => {
  const withPidx = { ...payment, gateway: { khalti: { pidx: 'HT6o6PEZRWFJ5ygavzHWd5' } } };

  test('POSTs { pidx } to /epayment/lookup/ and normalizes Completed', async () => {
    const fetch = jest.spyOn(global, 'fetch').mockResolvedValue(respond(200, {
      pidx: 'HT6o6PEZRWFJ5ygavzHWd5', total_amount: 118650, status: 'Completed',
      transaction_id: 'GFq9PFS7b2iYvL8Lir9oXe', fee: 0, refunded: false,
    }));

    const result = await gateway.lookup(withPidx);

    expect(fetch.mock.calls[0][0]).toBe('https://dev.khalti.com/api/v2/epayment/lookup/');
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ pidx: 'HT6o6PEZRWFJ5ygavzHWd5' });
    expect(result).toMatchObject({ status: 'success', amount: 1186.5, gatewayTransactionId: 'GFq9PFS7b2iYvL8Lir9oXe' });
  });

  test.each([
    [200, 'Pending', 'pending'],
    [200, 'Initiated', 'pending'],
    [400, 'Expired', 'cancelled'],
    [400, 'User canceled', 'cancelled'],
    [200, 'Refunded', 'refunded'],
    [200, 'Partially Refunded', 'refunded'],
  ])('HTTP %i %s → %s', async (httpStatus, khaltiStatus, status) => {
    jest.spyOn(global, 'fetch').mockResolvedValue(respond(httpStatus, { pidx: 'x', total_amount: 118650, status: khaltiStatus, transaction_id: null }));

    expect((await gateway.lookup(withPidx)).status).toBe(status);
  });

  test('an unknown pidx (404 detail) is a GatewayError', async () => {
    jest.spyOn(global, 'fetch').mockResolvedValue(respond(404, { detail: 'Not found.', error_key: 'validation_error' }));

    await expect(gateway.lookup(withPidx)).rejects.toBeInstanceOf(GatewayError);
  });

  test('the redirect query only identifies the payment', () => {
    expect(gateway.parseCallback({ pidx: 'abc', status: 'Completed', purchase_order_id: payment.transactionId })).toEqual({
      pidx: 'abc', transactionId: payment.transactionId, signatureValid: null,
    });
  });
});
