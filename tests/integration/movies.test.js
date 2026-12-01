const request = require('supertest');
const createApp = require('../../src/app');
const Movie = require('../../src/models/Movie.model');
const AuditLog = require('../../src/models/AuditLog.model');
const { createUser, createMovie, createShow, authHeader, expectError } = require('../helpers');

/** /api/v1/movies (Milestone 3) */

const app = createApp();
const api = '/api/v1/movies';
const DAY = 24 * 60 * 60 * 1000;

const titles = (res) => res.body.data.map((m) => m.title);

const movieBody = (overrides = {}) => ({
  title: 'Kabaddi Kabaddi',
  titleNepali: 'कबड्डी कबड्डी',
  description: 'A village romance.',
  duration: 125,
  releaseDate: new Date(Date.now() + 10 * DAY).toISOString(),
  language: 'Nepali',
  genre: ['Comedy', 'Romance'],
  rating: 'U',
  director: 'Ram Babu Gurung',
  poster: 'https://example.com/kabaddi.jpg',
  ...overrides,
});

let admin;
let customer;
beforeEach(async () => {
  admin = await createUser({ role: 'admin' });
  customer = await createUser();
});

const asAdmin = () => ({
  post: (path, body) => request(app).post(`${api}${path}`).set(authHeader(admin)).send(body),
  patch: (path, body) => request(app).patch(`${api}${path}`).set(authHeader(admin)).send(body),
  delete: (path) => request(app).delete(`${api}${path}`).set(authHeader(admin)),
  get: (path) => request(app).get(`${api}${path}`).set(authHeader(admin)),
});

// =====================================================================
// Public reads
// =====================================================================
describe('GET /movies', () => {
  test('lists active, non-archived movies, newest release first, paginated', async () => {
    await createMovie({ title: 'Old', releaseDate: new Date(Date.now() - 30 * DAY) });
    await createMovie({ title: 'New', releaseDate: new Date(Date.now() - DAY) });
    await createMovie({ title: 'Hidden', isActive: false });
    await createMovie({ title: 'Archived', status: 'archived' });

    const res = await request(app).get(`${api}?limit=1`);

    expect(res.status).toBe(200);
    expect(titles(res)).toEqual(['New']);
    expect(res.body.pagination).toMatchObject({ page: 1, limit: 1, total: 2, totalPages: 2 });
  });

  test.each([
    ['status=coming_soon', ['Soon']],
    ['genre=Horror', ['Scary']],
    ['language=Hindi', ['Scary']],
    ['rating=A', ['Scary']],
    ['status=archived', ['Gone']],
  ])('filters by %s', async (query, expected) => {
    await createMovie({ title: 'Soon', status: 'coming_soon', releaseDate: new Date(Date.now() + DAY) });
    await createMovie({ title: 'Scary', genre: ['Horror'], language: 'Hindi', rating: 'A' });
    await createMovie({ title: 'Plain' });
    await createMovie({ title: 'Gone', status: 'archived' });

    const res = await request(app).get(`${api}?${query}`);

    expect(titles(res)).toEqual(expected);
  });

  test('searches title, Nepali title, description and tags (q), best match first', async () => {
    await createMovie({ title: 'Prem Geet', tags: ['romance'] });
    await createMovie({ title: 'Loot', description: 'A heist in Kathmandu' });
    await createMovie({ title: 'Kathmandu Kathmandu', description: 'Life in Kathmandu' });

    const res = await request(app).get(`${api}?q=kathmandu`);

    expect(titles(res)).toEqual(['Kathmandu Kathmandu', 'Loot']);
    expect(res.body.pagination.total).toBe(2);
  });

  test.each([
    ['popularity', ['Low', 'High']],
    ['-popularity', ['High', 'Low']],
    ['-rating', ['Low', 'High']],
  ])('sorts by %s', async (sort, expected) => {
    await createMovie({ title: 'High', popularity: 90, averageRating: 2 });
    await createMovie({ title: 'Low', popularity: 10, averageRating: 4.5 });

    expect(titles(await request(app).get(`${api}?sort=${sort}`))).toEqual(expected);
  });

  test.each(['status=playing', 'genre=Western', 'sort=random', 'limit=500', 'page=0'])(
    'rejects %s with 422',
    async (query) => {
      expectError(await request(app).get(`${api}?${query}`), 422);
    }
  );

  test('includeInactive is admin-only', async () => {
    await createMovie({ title: 'Hidden', isActive: false });

    expectError(await request(app).get(`${api}?includeInactive=true`), 403);
    expectError(
      await request(app).get(`${api}?includeInactive=true`).set(authHeader(customer)),
      403
    );
    expect(titles(await asAdmin().get('?includeInactive=true'))).toEqual(['Hidden']);
  });
});

describe('curated lists', () => {
  beforeEach(async () => {
    await createMovie({ title: 'Showing Popular', popularity: 50, isFeatured: true });
    await createMovie({ title: 'Showing', popularity: 5 });
    await createMovie({ title: 'Soon Later', status: 'coming_soon', releaseDate: new Date(Date.now() + 20 * DAY) });
    await createMovie({
      title: 'Soon First', status: 'coming_soon', releaseDate: new Date(Date.now() + 2 * DAY), isFeatured: true,
    });
    await createMovie({ title: 'Ended Featured', status: 'ended', isFeatured: true });
  });

  test('GET /movies/featured: featured, showing or coming soon, most popular first', async () => {
    expect(titles(await request(app).get(`${api}/featured`))).toEqual(['Showing Popular', 'Soon First']);
  });

  test('GET /movies/now-showing: most popular first', async () => {
    expect(titles(await request(app).get(`${api}/now-showing`))).toEqual(['Showing Popular', 'Showing']);
  });

  test('GET /movies/coming-soon: soonest release first', async () => {
    expect(titles(await request(app).get(`${api}/coming-soon`))).toEqual(['Soon First', 'Soon Later']);
  });
});

describe('GET /movies/:idOrSlug', () => {
  test('finds a movie by id or by slug', async () => {
    const movie = await createMovie({ title: 'Chhakka Panja', slug: 'chhakka-panja' });

    const byId = await request(app).get(`${api}/${movie._id}`);
    const bySlug = await request(app).get(`${api}/chhakka-panja`);

    expect(byId.body.data.movie).toMatchObject({ title: 'Chhakka Panja', durationFormatted: '2h 0m' });
    expect(bySlug.body.data.movie._id).toBe(movie._id.toString());
  });

  test('hides inactive movies from everyone but admins', async () => {
    const movie = await createMovie({ isActive: false });

    expectError(await request(app).get(`${api}/${movie._id}`), 404);
    expect((await asAdmin().get(`/${movie._id}`)).status).toBe(200);
  });

  test('404 for an unknown slug, 422 for an invalid one', async () => {
    expectError(await request(app).get(`${api}/no-such-movie`), 404);
    expectError(await request(app).get(`${api}/Bad_Slug!`), 422);
  });
});

// =====================================================================
// Admin
// =====================================================================
describe('admin access control', () => {
  test.each([
    ['post', ''],
    ['patch', '/64b000000000000000000000'],
    ['patch', '/64b000000000000000000000/status'],
    ['delete', '/64b000000000000000000000'],
  ])('%s %s: 401 without a token, 403 for customers and cinema managers', async (method, path) => {
    const manager = await createUser({ role: 'cinema_manager' });

    expectError(await request(app)[method](`${api}${path}`).send({}), 401);
    expectError(await request(app)[method](`${api}${path}`).set(authHeader(customer)).send({}), 403);
    expectError(await request(app)[method](`${api}${path}`).set(authHeader(manager)).send({}), 403);
  });
});

describe('POST /movies', () => {
  test('creates a movie with a slug from the English title, and audits it', async () => {
    const res = await asAdmin().post('', movieBody());

    expect(res.status).toBe(201);
    expect(res.body.data.movie).toMatchObject({
      title: 'Kabaddi Kabaddi',
      slug: 'kabaddi-kabaddi',
      status: 'coming_soon',
      isActive: true,
    });
    expect(await AuditLog.countDocuments({ action: 'movie.create' })).toBe(1);
  });

  test('de-duplicates slugs with a numeric suffix, counting inactive movies', async () => {
    await createMovie({ title: 'Loot', slug: 'loot', isActive: false });

    const second = await asAdmin().post('', movieBody({ title: 'Loot' }));
    const third = await asAdmin().post('', movieBody({ title: 'LOOT!' }));

    expect(second.body.data.movie.slug).toBe('loot-2');
    expect(third.body.data.movie.slug).toBe('loot-3');
  });

  test('concurrent creates with the same title get distinct slugs', async () => {
    const results = await Promise.all(
      [1, 2, 3].map(() => asAdmin().post('', movieBody({ title: 'Pashupati Prasad' })))
    );

    expect(results.map((r) => r.status)).toEqual([201, 201, 201]);
    expect(results.map((r) => r.body.data.movie.slug).sort()).toEqual([
      'pashupati-prasad',
      'pashupati-prasad-2',
      'pashupati-prasad-3',
    ]);
  });

  test('a movie whose release date has passed starts as now_showing', async () => {
    const res = await asAdmin().post('', movieBody({ releaseDate: new Date(Date.now() - DAY).toISOString() }));

    expect(res.body.data.movie.status).toBe('now_showing');
  });

  test('a non-Latin title falls back to a "movie" slug', async () => {
    const res = await asAdmin().post('', movieBody({ title: 'छक्का पन्जा' }));

    expect(res.body.data.movie.slug).toBe('movie');
  });

  test.each([
    ['missing required fields', { title: undefined, poster: undefined }],
    ['an unknown genre', { genre: ['Western'] }],
    ['an unknown censor rating', { rating: 'PG-13' }],
    ['a non-http poster URL', { poster: 'javascript:alert(1)' }],
    ['a status other than coming_soon/now_showing', { status: 'ended' }],
  ])('rejects %s with 422', async (_, overrides) => {
    expectError(await asAdmin().post('', movieBody(overrides)), 422);
  });
});

describe('PATCH /movies/:id', () => {
  test('updates fields and keeps the slug on a title change', async () => {
    const movie = await createMovie({ title: 'Original', slug: 'original' });

    const res = await asAdmin().patch(`/${movie._id}`, { title: 'Renamed', duration: 99, isFeatured: true });

    expect(res.status).toBe(200);
    expect(res.body.data.movie).toMatchObject({ title: 'Renamed', slug: 'original', duration: 99, isFeatured: true });
    const log = await AuditLog.findOne({ action: 'movie.update' }).lean();
    expect(log.changes.fields.sort()).toEqual(['duration', 'isFeatured', 'title']);
  });

  test('regenerates the slug when asked, avoiding collisions', async () => {
    await createMovie({ title: 'Renamed', slug: 'renamed' });
    const movie = await createMovie({ title: 'Original', slug: 'original' });

    const res = await asAdmin().patch(`/${movie._id}`, { title: 'Renamed', regenerateSlug: true });

    expect(res.body.data.movie.slug).toBe('renamed-2');
  });

  test('regenerating with an unchanged title keeps the slug', async () => {
    const movie = await createMovie({ title: 'Same', slug: 'same' });

    const res = await asAdmin().patch(`/${movie._id}`, { regenerateSlug: true });

    expect(res.body.data.movie.slug).toBe('same');
  });

  test('ignores status (use /status) and rejects an empty body', async () => {
    const movie = await createMovie({ status: 'now_showing' });

    expectError(await asAdmin().patch(`/${movie._id}`, { status: 'ended' }), 422);
    expectError(await asAdmin().patch(`/${movie._id}`, {}), 422);
  });

  test('404 for an unknown movie, 422 for a malformed id', async () => {
    expectError(await asAdmin().patch('/64b000000000000000000000', { duration: 90 }), 404);
    expectError(await asAdmin().patch('/not-an-id', { duration: 90 }), 422);
  });
});

describe('PATCH /movies/:id/status', () => {
  const soon = () => createMovie({ status: 'coming_soon', releaseDate: new Date(Date.now() + 5 * DAY) });

  test('follows coming_soon → now_showing → ended → archived, audited', async () => {
    const movie = await soon();

    for (const status of ['now_showing', 'ended', 'archived']) {
      const res = await asAdmin().patch(`/${movie._id}/status`, { status });
      expect(res.body.data.movie.status).toBe(status);
    }
    expect(await AuditLog.countDocuments({ action: 'movie.status_change' })).toBe(3);
  });

  test.each([
    ['coming_soon', 'ended'],
    ['now_showing', 'coming_soon'],
    ['ended', 'now_showing'],
  ])('refuses %s → %s with 409', async (from, to) => {
    const movie = from === 'coming_soon' ? await soon() : await createMovie({ status: from });

    expectError(await asAdmin().patch(`/${movie._id}/status`, { status: to }), 409);
  });

  test('the same status is a no-op', async () => {
    const movie = await createMovie({ status: 'now_showing' });

    expect((await asAdmin().patch(`/${movie._id}/status`, { status: 'now_showing' })).status).toBe(200);
    expect(await AuditLog.countDocuments()).toBe(0);
  });

  test('cannot end a movie with upcoming shows', async () => {
    const movie = await createMovie({ status: 'now_showing' });
    await createShow({ movie: movie._id });

    expectError(await asAdmin().patch(`/${movie._id}/status`, { status: 'ended' }), 409);
  });
});

describe('DELETE /movies/:id', () => {
  test('soft-deletes: hidden from the public, kept in the database, audited', async () => {
    const movie = await createMovie();

    const res = await asAdmin().delete(`/${movie._id}`);

    expect(res.status).toBe(200);
    expectError(await request(app).get(`${api}/${movie._id}`), 404);
    expect(await Movie.findById(movie._id).setOptions({ includeInactive: true })).toMatchObject({ isActive: false });
    expect(await AuditLog.countDocuments({ action: 'movie.delete' })).toBe(1);
  });

  test('is refused while the movie has upcoming shows', async () => {
    const movie = await createMovie();
    await createShow({ movie: movie._id });

    expectError(await asAdmin().delete(`/${movie._id}`), 409);
  });

  test('past, cancelled or inactive shows do not block deletion', async () => {
    const movie = await createMovie();
    const past = new Date(Date.now() - DAY);
    await createShow({ movie: movie._id, startTime: past, endTime: past, date: past });
    await createShow({ movie: movie._id, status: 'cancelled' });
    await createShow({ movie: movie._id, isActive: false });

    expect((await asAdmin().delete(`/${movie._id}`)).status).toBe(200);
  });

  test('is idempotent', async () => {
    const movie = await createMovie({ isActive: false });

    expect((await asAdmin().delete(`/${movie._id}`)).status).toBe(200);
    expect(await AuditLog.countDocuments()).toBe(0);
  });
});
