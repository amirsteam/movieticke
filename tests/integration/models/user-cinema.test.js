const Cinema = require('../../../src/models/Cinema.model');
const { createUser } = require('../../helpers');

/** Milestone 1, scope items 8 and 10. */

describe('User email validation (item 8)', () => {
  test.each(['ram+movies@example.com', 'sita@example.info', 'hari.prasad@mail.example.com.np'])(
    'accepts %s',
    async (email) => {
      const user = await createUser({ email });

      expect(user.email).toBe(email);
    }
  );

  test.each(['not-an-email', 'ram@', '@example.com', 'ram @example.com', 'ram@example'])(
    'rejects %s',
    async (email) => {
      await expect(createUser({ email })).rejects.toThrow(/valid email/);
    }
  );
});

describe('Cinema coordinates (item 10)', () => {
  const cinemaData = (location = {}) => ({
    name: 'QFX Civil Mall',
    location: { address: 'Sundhara', city: 'Kathmandu', ...location },
    contact: { phone: '01-4444444' },
  });

  beforeAll(async () => {
    await Cinema.init(); // the 2dsphere index must exist for these tests to mean anything
  });

  test('a cinema without coordinates saves and has none', async () => {
    const cinema = await Cinema.create(cinemaData());

    expect(cinema.location.coordinates).toBeUndefined();
    const raw = await Cinema.collection.findOne({ _id: cinema._id });
    expect(raw.location.coordinates).toBeUndefined();
  });

  test('a cinema with coordinates is found by findNearby', async () => {
    const thamel = [85.3123, 27.7154];
    const cinema = await Cinema.create(
      cinemaData({ coordinates: { type: 'Point', coordinates: thamel } })
    );
    await Cinema.create({ ...cinemaData(), name: 'No Location Cinema' });

    const nearby = await Cinema.findNearby(85.315, 27.71, 5);

    expect(nearby.map((c) => c._id.toString())).toEqual([cinema._id.toString()]);
  });

  test.each([
    ['out-of-range longitude', [200, 27.7]],
    ['out-of-range latitude', [85.3, 95]],
    ['a single number', [85.3]],
    ['an empty array', []],
  ])('rejects %s', async (_, coordinates) => {
    await expect(
      Cinema.create(cinemaData({ coordinates: { type: 'Point', coordinates } }))
    ).rejects.toThrow(/coordinates/i);
  });

  test('has exactly one 2dsphere index', () => {
    const geoIndexes = Cinema.schema
      .indexes()
      .filter(([keys]) => Object.values(keys).includes('2dsphere'));

    expect(geoIndexes).toHaveLength(1);
  });
});
