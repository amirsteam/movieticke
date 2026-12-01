/**
 * Development seed data: an admin, two cinema managers and a customer; a cinema in
 * Kathmandu and one in Pokhara with halls; six movies; a week of shows.
 *
 *   npm run seed              # skips if the admin already exists
 *   npm run seed -- --reset   # deletes the seeded collections first
 *
 * Refuses to run with NODE_ENV=production unless --force is given. All names are
 * fictional. Passwords are printed at the end (development only).
 */
const mongoose = require('mongoose');
const { User, Movie, Cinema, Hall, Show, Booking, Payment, AuditLog } = require('../src/models');
const ShowService = require('../src/services/ShowService');
const { nepalDateString } = require('../src/utils/time');

const DAY = 24 * 60 * 60 * 1000;
const PASSWORD = 'Password123';
const ADMIN_EMAIL = 'admin@cinema.local';

const USERS = [
  { firstName: 'Asha', lastName: 'Admin', email: ADMIN_EMAIL, phone: '9800000001', role: 'admin' },
  { firstName: 'Bikash', lastName: 'Manager', email: 'manager.kathmandu@cinema.local', phone: '9800000002', role: 'cinema_manager' },
  { firstName: 'Chandra', lastName: 'Manager', email: 'manager.pokhara@cinema.local', phone: '9800000003', role: 'cinema_manager' },
  { firstName: 'Deepa', lastName: 'Customer', email: 'customer@cinema.local', phone: '9800000004', role: 'customer' },
];

const MOVIES = [
  { title: 'Hills of Gold', titleNepali: 'सुनौला पहाड', language: 'Nepali', genre: ['Drama', 'Social'], rating: 'U', duration: 135, daysAgo: 10 },
  { title: 'Kathmandu Nights', language: 'Nepali', genre: ['Thriller'], rating: 'U/A', duration: 118, daysAgo: 3 },
  { title: 'The Last Bus to Pokhara', language: 'Nepali', genre: ['Comedy', 'Romance'], rating: 'U', duration: 124, daysAgo: 17 },
  { title: 'Monsoon Letters', language: 'Hindi', genre: ['Romance', 'Drama'], rating: 'U', duration: 142, daysAgo: 6 },
  { title: 'Orbit Seven', language: 'English', genre: ['Sci-Fi', 'Action'], rating: 'U/A', duration: 128, daysAgo: 1 },
  { title: 'Festival of Lights', language: 'Nepali', genre: ['Musical'], rating: 'U', duration: 110, daysAgo: -12 }, // coming soon
];

const CINEMAS = [
  {
    name: 'Himalayan Cineplex',
    location: { address: 'Putalisadak', city: 'Kathmandu', province: 'Bagmati', coordinates: [85.3205, 27.7041] },
    facilities: ['parking', 'food_court', 'online_booking', 'mobile_payment', '3d_capability'],
    managerEmail: 'manager.kathmandu@cinema.local',
    halls: [
      { name: 'Everest', type: '3d', basePrice: 450, rows: 10, columns: 14, rowTypes: { I: 'premium', J: 'vip' } },
      { name: 'Annapurna', type: 'standard', basePrice: 350, rows: 8, columns: 12, rowTypes: { H: 'premium' } },
    ],
  },
  {
    name: 'Lakeside Cinemas',
    location: { address: 'Lakeside Road', city: 'Pokhara', province: 'Gandaki', coordinates: [83.9590, 28.2096] },
    facilities: ['parking', 'online_booking', 'card_payment'],
    managerEmail: 'manager.pokhara@cinema.local',
    halls: [
      { name: 'Phewa', type: '2d', basePrice: 300, rows: 8, columns: 10, rowTypes: { H: 'vip' } },
    ],
  },
];

const SHOW_TIMES = ['11:00', '14:30', '18:30']; // Nepal time
const MULTIPLIERS = { premium: 1.25, vip: 1.5 };

const slug = (text) => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');

/**
 * Insert the seed data into the connected database.
 * @returns {Promise<{skipped: boolean, users?: number, cinemas?: number, halls?: number, movies?: number, shows?: number}>}
 */
const seed = async ({ reset = false } = {}) => {
  if (reset) {
    await Promise.all([User, Movie, Cinema, Hall, Show, Booking, Payment, AuditLog].map((m) => m.deleteMany({})));
  } else if (await User.exists({ email: ADMIN_EMAIL }).setOptions({ includeInactive: true })) {
    return { skipped: true };
  }

  const users = {};
  for (const data of USERS) {
    users[data.email] = await User.create({ ...data, password: PASSWORD, isEmailVerified: true });
  }
  const admin = users[ADMIN_EMAIL];

  const movies = [];
  for (const { daysAgo, ...data } of MOVIES) {
    movies.push(await Movie.create({
      ...data,
      slug: slug(data.title),
      description: `${data.title}: a ${data.genre.join(' and ').toLowerCase()} film.`,
      director: 'Seed Director',
      poster: `https://picsum.photos/seed/${slug(data.title)}/400/600`,
      releaseDate: new Date(Date.now() - daysAgo * DAY),
      status: daysAgo > 0 ? 'now_showing' : 'coming_soon',
      isFeatured: daysAgo > 0 && daysAgo < 7,
    }));
  }
  const showing = movies.filter((m) => m.status === 'now_showing');

  let hallCount = 0;
  let showCount = 0;
  const context = { actor: admin };
  for (const { managerEmail, halls, ...data } of CINEMAS) {
    const cinema = await Cinema.create({
      ...data,
      slug: slug(`${data.name} ${data.location.city}`),
      location: { ...data.location, coordinates: { type: 'Point', coordinates: data.location.coordinates } },
      contact: { phone: '01-4000000', email: `info@${slug(data.name)}.local` },
      manager: users[managerEmail]._id,
      operatingHours: { opens: '10:00', closes: '23:00' },
    });

    for (const [index, spec] of halls.entries()) {
      const hall = await Hall.create({
        name: spec.name,
        hallNumber: index + 1,
        cinema: cinema._id,
        type: spec.type,
        capacity: spec.rows * spec.columns,
        basePrice: spec.basePrice,
        features: ['air_conditioned'],
        seatLayout: Hall.generateSeatLayout(spec.rows, spec.columns, { rowTypes: spec.rowTypes, typeMultipliers: MULTIPLIERS }),
      });
      hallCount += 1;

      // A week of shows from tomorrow, rotating the movies across slots
      const byMovie = new Map();
      for (let day = 1; day <= 7; day += 1) {
        const date = nepalDateString(new Date(Date.now() + day * DAY));
        SHOW_TIMES.forEach((time, slot) => {
          const movie = showing[(day + slot + index) % showing.length];
          if (!byMovie.has(movie)) byMovie.set(movie, []);
          byMovie.get(movie).push(new Date(`${date}T${time}:00+05:45`));
        });
      }
      for (const [movie, startTimes] of byMovie) {
        const shows = await ShowService.createShows(context, {
          movie: movie._id,
          hall: hall._id,
          startTimes,
          showType: spec.type === '3d' ? '3d' : '2d',
        });
        showCount += shows.length;
      }
    }
  }

  return { skipped: false, users: USERS.length, cinemas: CINEMAS.length, halls: hallCount, movies: movies.length, shows: showCount };
};

const main = async () => {
  const args = process.argv.slice(2);
  const config = require('../src/config');
  const database = require('../src/config/database');

  if (config.env === 'production' && !args.includes('--force')) {
    console.error('Refusing to seed with NODE_ENV=production (pass --force if you really mean it).');
    process.exitCode = 1;
    return;
  }

  await database.connect(10);
  try {
    const result = await seed({ reset: args.includes('--reset') });
    if (result.skipped) {
      console.log(`Already seeded (${ADMIN_EMAIL} exists). Use --reset to start over.`);
    } else {
      console.log(`Seeded ${result.users} users, ${result.cinemas} cinemas, ${result.halls} halls, ${result.movies} movies, ${result.shows} shows.`);
      console.log(`Log in with any of these (password ${PASSWORD}):`);
      USERS.forEach((u) => console.log(`  ${u.role.padEnd(15)} ${u.email}`));
    }
  } finally {
    await mongoose.disconnect();
  }
};

if (require.main === module) {
  main().catch((error) => {
    console.error('Seeding failed:', error.message);
    process.exitCode = 1;
  });
}

module.exports = { seed, PASSWORD, ADMIN_EMAIL };
