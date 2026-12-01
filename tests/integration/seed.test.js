const request = require('supertest');
const createApp = require('../../src/app');
const { Show, Cinema, Hall } = require('../../src/models');
const { seed, PASSWORD, ADMIN_EMAIL } = require('../../scripts/seed');

/** scripts/seed.js produces a working dataset and is idempotent. */

const app = createApp();

test('seeds users, cinemas, halls, movies and a week of shows the API can use', async () => {
  const result = await seed();

  expect(result).toEqual({ skipped: false, users: 4, cinemas: 2, halls: 3, movies: 6, shows: 63 });
  expect(await Cinema.countDocuments()).toBe(2);
  expect((await Hall.findOne({ name: 'Everest' })).capacity).toBe(140);
  const show = await Show.findOne({}).lean();
  expect(show.seats.length).toBe(show.totalSeats);

  const login = await request(app).post('/api/v1/auth/login').send({ emailOrPhone: ADMIN_EMAIL, password: PASSWORD });
  expect(login.status).toBe(200);
  const shows = await request(app).get('/api/v1/shows?city=Pokhara&limit=100');
  expect(shows.body.pagination.total).toBe(21);
  const near = await request(app).get('/api/v1/cinemas?near=85.32,27.70&radius=5');
  expect(near.body.data.map((c) => c.name)).toEqual(['Himalayan Cineplex']);

  expect(await seed()).toEqual({ skipped: true });
  expect((await seed({ reset: true })).shows).toBe(63);
});
