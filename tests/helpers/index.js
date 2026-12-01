const bcrypt = require('bcryptjs');
const User = require('../../src/models/User.model');
const { generateAccessToken } = require('../../src/utils/jwt');
const MailService = require('../../src/services/MailService');

/** Password every helper-created user gets unless one is passed. Satisfies the Joi password rule. */
const DEFAULT_PASSWORD = 'Password123';

let sequence = 0;
const nextSequence = () => {
  sequence += 1;
  return sequence;
};

/** A unique Nepali mobile number in the (98|97)XXXXXXXX format. */
const uniquePhone = () => `98${String(nextSequence()).padStart(8, '0')}`;

/**
 * Insert a user directly into the database and return the Mongoose document.
 *
 * The password is hashed here with a low bcrypt cost and inserted with insertMany,
 * which skips the model's pre('save') hook (cost 12). That keeps tests fast while
 * comparePassword() still works. Use the register endpoint to exercise the real hook.
 *
 * @param {Object} [overrides] - any User fields, plus `password` in plain text
 * @returns {Promise<import('mongoose').Document>}
 */
const createUser = async ({ role = 'customer', password = DEFAULT_PASSWORD, ...overrides } = {}) => {
  const n = nextSequence();
  const [user] = await User.insertMany([
    {
      firstName: 'Test',
      lastName: `User${n}`,
      email: `user${n}@example.com`,
      phone: uniquePhone(),
      role,
      password: await bcrypt.hash(password, 4),
      ...overrides,
    },
  ]);
  return user;
};

/**
 * Authorization header for a user, signed with the app's real access-token utility.
 * Usage: request(app).get('/api/v1/auth/me').set(authHeader(user))
 */
const authHeader = (user) => ({
  Authorization: `Bearer ${generateAccessToken(user._id.toString())}`,
});

/**
 * Insert a Show with `seatCount` available seats labelled A1..An (or the given `seatLabels`).
 * Movie, cinema and hall are random ObjectIds: Show does not check that its refs exist.
 *
 * @param {Object} [options]
 * @param {number} [options.seatCount=10]
 * @param {string[]} [options.seatLabels]
 * @param {Object} [options.overrides] - any other Show fields
 */
const createShow = async ({ seatCount = 10, seatLabels, ...overrides } = {}) => {
  const Show = require('../../src/models/Show.model');
  const { Types } = require('mongoose');
  const labels = seatLabels || Array.from({ length: seatCount }, (_, i) => `A${i + 1}`);
  const startTime = new Date(Date.now() + 24 * 60 * 60 * 1000);

  return Show.create({
    movie: new Types.ObjectId(),
    cinema: new Types.ObjectId(),
    hall: new Types.ObjectId(),
    startTime,
    endTime: new Date(startTime.getTime() + 2 * 60 * 60 * 1000),
    date: startTime,
    seats: labels.map((seatLabel) => ({ seatLabel })),
    totalSeats: labels.length,
    availableSeats: labels.length,
    status: 'open_for_booking',
    showType: '2d',
    language: 'Nepali',
    ...overrides,
  });
};

/**
 * Insert a Movie directly (default: an active, released Nepali drama now showing).
 * @param {Object} [overrides] - any Movie fields
 */
const createMovie = async (overrides = {}) => {
  const Movie = require('../../src/models/Movie.model');
  const n = nextSequence();
  return Movie.create({
    title: `Test Movie ${n}`,
    description: 'A test movie.',
    duration: 120,
    releaseDate: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000),
    language: 'Nepali',
    genre: ['Drama'],
    rating: 'U',
    director: 'Test Director',
    poster: 'https://example.com/poster.jpg',
    status: 'now_showing',
    ...overrides,
  });
};

/**
 * Insert a Cinema directly (default: active, in Kathmandu, no coordinates).
 * Pass `coordinates: [lng, lat]` for a geo-searchable cinema.
 * @param {Object} [options]
 */
const createCinema = async ({ coordinates, location = {}, ...overrides } = {}) => {
  const Cinema = require('../../src/models/Cinema.model');
  const n = nextSequence();
  return Cinema.create({
    name: `Test Cinema ${n}`,
    location: {
      address: 'New Road',
      city: 'Kathmandu',
      ...location,
      ...(coordinates && { coordinates: { type: 'Point', coordinates } }),
    },
    contact: { phone: '01-4000000' },
    ...overrides,
  });
};

/**
 * Insert a Hall in `cinemaId` with a generated rows × columns regular layout.
 * @param {string} cinemaId
 * @param {Object} [options] - { rows, columns, layoutOptions, ...Hall fields }
 */
const createHall = async (cinemaId, { rows = 3, columns = 4, layoutOptions, ...overrides } = {}) => {
  const Hall = require('../../src/models/Hall.model');
  const n = nextSequence();
  return Hall.create({
    name: `Hall ${n}`,
    hallNumber: n,
    cinema: cinemaId,
    capacity: rows * columns,
    basePrice: 400,
    seatLayout: Hall.generateSeatLayout(rows, columns, layoutOptions),
    ...overrides,
  });
};

/** A valid body for POST /auth/register. */
const registerPayload = (overrides = {}) => ({
  firstName: 'Ram',
  lastName: 'Bahadur',
  email: `ram${nextSequence()}@example.com`,
  phone: uniquePhone(),
  password: DEFAULT_PASSWORD,
  confirmPassword: DEFAULT_PASSWORD,
  ...overrides,
});

/** Assert an error response: status code and the { success: false, message } body. */
const expectError = (res, statusCode) => {
  expect(res.status).toBe(statusCode);
  expect(res.body.success).toBe(false);
  expect(typeof res.body.message).toBe('string');
};

/**
 * Mail sent through MailService under NODE_ENV=test (console transport keeps an outbox).
 * Clear it in beforeEach when a test asserts on mail.
 */
const mail = {
  clear: () => MailService.clearOutbox(),
  sentTo: (email) => MailService.outbox.filter((m) => m.to === email),
  /** The token from the last emailed link `<CLIENT_URL>/<path>/<token>` sent to `email`. */
  linkToken: (email, path) => {
    const messages = MailService.outbox.filter((m) => m.to === email);
    const last = messages[messages.length - 1];
    const match = last && last.text.match(new RegExp(`/${path}/([A-Za-z0-9_-]+)`));
    return match ? match[1] : null;
  },
};

module.exports = {
  DEFAULT_PASSWORD,
  createUser,
  createShow,
  createMovie,
  createCinema,
  createHall,
  authHeader,
  registerPayload,
  expectError,
  mail,
  uniquePhone,
};
