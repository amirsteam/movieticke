const request = require('supertest');
const mongoose = require('mongoose');
const createApp = require('../../src/app');
const config = require('../../src/config');
const { errorHandler } = require('../../src/middlewares/errorHandler');
const { NotFoundError, InternalServerError } = require('../../src/utils/errors');
const User = require('../../src/models/User.model');
const { expectError } = require('../helpers');

/** Error handling (Milestone 2, scope item 6): one body shape, correct status codes. */

const app = createApp();

describe('error responses over HTTP', () => {
  test('404 for an unknown route', async () => {
    const res = await request(app).get('/api/v1/nope');

    expectError(res, 404);
    expect(Object.keys(res.body).sort()).toEqual(['message', 'requestId', 'success']);
  });

  test('422 with per-field errors for a Joi failure', async () => {
    const res = await request(app).post('/api/v1/auth/login').send({});

    expectError(res, 422);
    expect(res.body.errors).toEqual(
      expect.arrayContaining([expect.objectContaining({ field: 'emailOrPhone' })])
    );
  });

  test('400 for malformed JSON', async () => {
    const res = await request(app)
      .post('/api/v1/auth/login')
      .set('Content-Type', 'application/json')
      .send('{"emailOrPhone": ');

    expectError(res, 400);
    expect(res.body.message).toBe('Malformed JSON in request body');
  });
});

describe('errorHandler mapping', () => {
  const originalEnv = config.env;
  afterEach(() => {
    config.env = originalEnv;
  });

  /** Run the handler with a fake response and return { status, body }. */
  const handle = (err) => {
    const res = {
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(body) {
        this.body = body;
        return this;
      },
    };
    errorHandler(err, {}, res, () => {});
    return { status: res.statusCode, body: res.body };
  };

  const mongooseValidationError = () => new User({}).validateSync();

  describe.each(['production', 'test'])('NODE_ENV=%s', (env) => {
    beforeEach(() => {
      config.env = env;
      jest.spyOn(console, 'error').mockImplementation(() => {});
    });

    test('AppError keeps its status and message', () => {
      expect(handle(new NotFoundError('Show not found'))).toEqual({
        status: 404,
        body: { success: false, message: 'Show not found' },
      });
    });

    test('Mongoose ValidationError → 422 with field errors', () => {
      const { status, body } = handle(mongooseValidationError());

      expect(status).toBe(422);
      expect(body.errors.map((e) => e.field)).toEqual(expect.arrayContaining(['email', 'phone']));
    });

    test('CastError → 400', () => {
      const err = new mongoose.Error.CastError('ObjectId', 'abc', '_id');

      expect(handle(err).status).toBe(400);
    });

    test('duplicate key → 409 without echoing the value', () => {
      const err = Object.assign(new Error('E11000'), { code: 11000, keyValue: { email: 'a@b.com' } });

      const { status, body } = handle(err);

      expect(status).toBe(409);
      expect(body.message).not.toContain('a@b.com');
    });

    test('http-errors 413 (payload too large) keeps its status', () => {
      const err = Object.assign(new Error('request entity too large'), {
        status: 413,
        statusCode: 413,
        expose: true,
        type: 'entity.too.large',
      });

      expect(handle(err)).toEqual({
        status: 413,
        body: { success: false, message: 'request entity too large' },
      });
    });

    test('an unexpected error is a generic 500', () => {
      expect(handle(new TypeError('x is undefined'))).toEqual({
        status: 500,
        body: { success: false, message: 'Something went wrong' },
      });
      expect(handle(new InternalServerError('db exploded')).body.message).toBe('Something went wrong');
    });
  });

  test('development adds the stack and shows unexpected messages', () => {
    config.env = 'development';
    jest.spyOn(console, 'error').mockImplementation(() => {});

    const { status, body } = handle(new TypeError('x is undefined'));

    expect(status).toBe(500);
    expect(body).toMatchObject({ success: false, message: 'x is undefined' });
    expect(body.stack).toContain('TypeError');
  });
});
