#!/usr/bin/env node
/**
 * Seat-lock load test: many virtual users race over HTTP for the seats of ONE show,
 * each locking a few random seats, booking and paying (mock gateway), retrying on 409.
 * Afterwards the database is checked: no seat booked or locked twice, counters equal a
 * recount of seats[], every booked seat belongs to exactly one confirmed booking.
 *
 * Self-contained (needs devDependencies): starts an in-memory MongoDB replica set and
 * the API on a random port.
 *
 *   node scripts/loadtest-seat-lock.js [--users 200] [--rows 10] [--columns 10]
 *        [--seats-per-user 2] [--attempts 10] [--report docs/LOAD_TEST.md]
 *
 * Exits with code 1 if any check fails.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : fallback;
};
const OPTIONS = {
  users: Number(arg('users', 200)),
  rows: Number(arg('rows', 10)),
  columns: Number(arg('columns', 10)),
  seatsPerUser: Number(arg('seats-per-user', 2)),
  attempts: Number(arg('attempts', 10)),
  report: arg('report', null),
};

// Configure before any src module loads
Object.assign(process.env, {
  NODE_ENV: 'test', // no auth rate limits, silent logs
  PORT: '0',
  JWT_SECRET: 'loadtest-access',
  JWT_REFRESH_SECRET: 'loadtest-refresh',
  TICKET_SECRET: 'loadtest-ticket',
  RATE_LIMIT_MAX_REQUESTS: '100000000',
  PAYMENT_MODE: 'mock',
});

const percentile = (values, p) => {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
};
const shuffle = (array) => array.map((v) => [Math.random(), v]).sort((a, b) => a[0] - b[0]).map(([, v]) => v);

const main = async () => {
  const { MongoMemoryReplSet } = require('mongodb-memory-server');
  const replSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
  process.env.MONGODB_URI = replSet.getUri('loadtest');

  const mongoose = require('mongoose');
  const bcrypt = require('bcryptjs');
  const createApp = require('../src/app');
  const { User, Movie, Cinema, Hall, Show, Booking, Payment } = require('../src/models');
  const ShowService = require('../src/services/ShowService');
  const { generateAccessToken } = require('../src/utils/jwt');

  await mongoose.connect(process.env.MONGODB_URI);
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
  const server = createApp().listen(0);
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;

  // ---------------------------------------------------------------- setup
  const hash = await bcrypt.hash('Password123', 4);
  const [admin] = await User.insertMany([{ firstName: 'Load', lastName: 'Admin', email: 'admin@load.test', phone: '9700000000', role: 'admin', password: hash }]);
  const cinema = await Cinema.create({ name: 'Load Cinema', slug: 'load-cinema', location: { address: 'x', city: 'Kathmandu' }, contact: { phone: '01' } });
  const hall = await Hall.create({
    name: 'Load Hall', hallNumber: 1, cinema: cinema._id, capacity: 1, basePrice: 400,
    seatLayout: Hall.generateSeatLayout(OPTIONS.rows, OPTIONS.columns),
  });
  const movie = await Movie.create({
    title: 'Load Movie', description: 'x', duration: 120, releaseDate: new Date(Date.now() - 86400000),
    language: 'Nepali', genre: ['Drama'], rating: 'U', director: 'x', poster: 'https://example.com/p.jpg',
  });
  const show = await ShowService.createShow({ actor: admin }, {
    movie: movie._id, hall: hall._id, startTime: new Date(Date.now() + 2 * 86400000), showType: '2d',
  });
  const labels = show.seats.map((s) => s.seatLabel);

  const customers = await User.insertMany(Array.from({ length: OPTIONS.users }, (_, i) => ({
    firstName: 'Load', lastName: `User${i}`, email: `user${i}@load.test`,
    phone: `98${String(i).padStart(8, '0')}`, role: 'customer', password: hash,
  })));
  const tokens = customers.map((u) => generateAccessToken(u._id.toString()));

  // ---------------------------------------------------------------- workload
  const lockLatencies = [];
  const statusCounts = {};
  const outcomes = { confirmed: 0, gaveUp: 0, errors: 0 };
  const count = (key) => { statusCounts[key] = (statusCounts[key] || 0) + 1; };

  const call = async (token, method, url, body) => {
    const res = await fetch(`${base}${url}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };

  const virtualUser = async (token) => {
    for (let attempt = 0; attempt < OPTIONS.attempts; attempt += 1) {
      const seatLabels = shuffle(labels).slice(0, OPTIONS.seatsPerUser);
      const started = performance.now();
      const lock = await call(token, 'POST', '/bookings/lock-seats', { showId: show._id, seatLabels });
      lockLatencies.push(performance.now() - started);
      count(`lock ${lock.status}`);
      if (lock.status === 409) continue;
      if (lock.status !== 200) { outcomes.errors += 1; return; }

      const booking = await call(token, 'POST', '/bookings', { showId: show._id, seatLabels });
      count(`book ${booking.status}`);
      if (booking.status !== 201 && booking.status !== 200) { outcomes.errors += 1; return; }
      const init = await call(token, 'POST', '/payments/initiate', { bookingId: booking.body.data.booking._id, method: 'mock' });
      const verify = await call(token, 'POST', '/payments/verify', { transactionId: init.body.data.payment.transactionId });
      count(`pay ${verify.body.data && verify.body.data.outcome}`);
      if (verify.body.data && verify.body.data.outcome === 'confirmed') outcomes.confirmed += 1;
      else outcomes.errors += 1;
      return;
    }
    outcomes.gaveUp += 1;
  };

  const started = performance.now();
  await Promise.all(tokens.map(virtualUser));
  const durationMs = performance.now() - started;

  // ---------------------------------------------------------------- checks
  const finalShow = await Show.findById(show._id).lean();
  const confirmed = await Booking.find({ show: show._id, status: 'confirmed' }).lean();
  const bookedLabels = confirmed.flatMap((b) => b.seats.map((s) => s.seatLabel));
  const recount = (status) => finalShow.seats.filter((s) => s.status === status).length;
  const owner = new Map(confirmed.map((b) => [b._id.toString(), new Set(b.seats.map((s) => s.seatLabel))]));
  const payments = await Payment.find({}).lean();

  const checks = {
    'no seat sold to two bookings': new Set(bookedLabels).size === bookedLabels.length,
    'booked seats = seats in confirmed bookings': recount('booked') === bookedLabels.length,
    'every booked seat belongs to its booking': finalShow.seats
      .filter((s) => s.status === 'booked')
      .every((s) => owner.get(String(s.bookedBy)) && owner.get(String(s.bookedBy)).has(s.seatLabel)),
    'counters match a recount of seats[]':
      finalShow.availableSeats === recount('available') &&
      finalShow.lockedSeats === recount('locked') &&
      finalShow.bookedSeats === recount('booked'),
    'no locks left behind': recount('locked') === 0,
    'one successful payment per confirmed booking':
      payments.filter((p) => p.status === 'success' && !p.requiresRefund).length === confirmed.length,
    'no payment needs a refund': payments.every((p) => !p.requiresRefund),
    'no unexpected errors': outcomes.errors === 0,
  };

  const lockRequests = lockLatencies.length;
  const result = {
    options: OPTIONS,
    seats: labels.length,
    durationSeconds: Math.round(durationMs) / 1000,
    lockRequests,
    lockRequestsPerSecond: Math.round((lockRequests / durationMs) * 1000),
    lockLatencyMs: {
      p50: Math.round(percentile(lockLatencies, 50)),
      p95: Math.round(percentile(lockLatencies, 95)),
      p99: Math.round(percentile(lockLatencies, 99)),
      max: Math.round(Math.max(...lockLatencies)),
    },
    statusCounts,
    outcomes,
    seatsSold: bookedLabels.length,
    checks,
    passed: Object.values(checks).every(Boolean),
  };

  console.log(JSON.stringify(result, null, 2));
  if (OPTIONS.report) writeReport(OPTIONS.report, result);

  server.close();
  await mongoose.disconnect();
  await replSet.stop();
  process.exitCode = result.passed ? 0 : 1;
};

const writeReport = (file, r) => {
  const rows = (obj) => Object.entries(obj).map(([k, v]) => `| ${k} | ${v} |`).join('\n');
  const md = `# Seat-lock load test

Generated by \`node scripts/loadtest-seat-lock.js --report ${file}\` on ${new Date().toISOString().slice(0, 10)}.

**Result: ${r.passed ? 'PASSED' : 'FAILED'}.** ${r.options.users} virtual users raced over HTTP for the ${r.seats} seats of one show, each trying to lock, book and pay for ${r.options.seatsPerUser} random seats (up to ${r.options.attempts} attempts, retrying on 409). ${r.seatsSold} seats were sold to ${r.outcomes.confirmed} bookings, with no seat sold or held twice.

## Setup

| | |
| --- | --- |
| API | the real Express app over HTTP (localhost), mock payment gateway |
| Database | in-memory MongoDB replica set (mongodb-memory-server, single node) |
| Machine | ${os.cpus().length} × ${os.cpus()[0].model.trim()}, ${Math.round(os.totalmem() / 2 ** 30)} GB RAM, ${os.platform()} |
| Node.js | ${process.version} |

These numbers come from one developer machine with the database in the same process
tree; they show correctness under contention and give a rough latency baseline, not
production capacity.

## Results

| Metric | Value |
| --- | --- |
| Duration | ${r.durationSeconds} s |
| Lock requests | ${r.lockRequests} (${r.lockRequestsPerSecond}/s) |
| Lock latency p50 / p95 / p99 / max | ${r.lockLatencyMs.p50} / ${r.lockLatencyMs.p95} / ${r.lockLatencyMs.p99} / ${r.lockLatencyMs.max} ms |
| Bookings confirmed | ${r.outcomes.confirmed} |
| Users who gave up (seats kept being taken) | ${r.outcomes.gaveUp} |
| Unexpected errors | ${r.outcomes.errors} |

Responses:

| Request and status | Count |
| --- | --- |
${rows(r.statusCounts)}

## Checks (in the database after the run)

| Check | Result |
| --- | --- |
${Object.entries(r.checks).map(([k, v]) => `| ${k} | ${v ? 'pass' : '**FAIL**'} |`).join('\n')}

## Re-running

\`\`\`bash
node scripts/loadtest-seat-lock.js --users 200 --rows 10 --columns 10 --seats-per-user 2 --report docs/LOAD_TEST.md
\`\`\`

Increase \`--users\` or lower the seat count to raise contention. The script exits with code 1 if any check fails.
`;
  fs.writeFileSync(path.resolve(file), md);
};

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
