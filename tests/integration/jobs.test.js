const request = require('supertest');
const { Types } = require('mongoose');
const createApp = require('../../src/app');
const config = require('../../src/config');
const Show = require('../../src/models/Show.model');
const Booking = require('../../src/models/Booking.model');
const Payment = require('../../src/models/Payment.model');
const Movie = require('../../src/models/Movie.model');
const ShowService = require('../../src/services/ShowService');
const { gateways } = require('../../src/services/payments');
const defineJob = require('../../src/jobs/defineJob');
const scheduler = require('../../src/jobs/scheduler');
const releaseExpiredLocks = require('../../src/jobs/releaseExpiredLocks');
const expirePendingBookings = require('../../src/jobs/expirePendingBookings');
const reconcilePayments = require('../../src/jobs/reconcilePayments');
const completeShowsAndBookings = require('../../src/jobs/completeShowsAndBookings');
const promoteReleasedMovies = require('../../src/jobs/promoteReleasedMovies');
const endMovies = require('../../src/jobs/endMovies');
const {
  createUser,
  createMovie,
  createCinema,
  createHall,
  createShow,
  authHeader,
} = require('../helpers');

/** Background jobs (Milestone 8): each job's run() against seeded data, twice. */

const app = createApp();
const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
const past = (ms) => new Date(Date.now() - ms);

let admin;
beforeEach(async () => {
  gateways.mock.clear();
  admin = await createUser({ role: 'admin' });
});

/** A scheduled show and a customer's pending booking for `seatLabels` on it */
const pendingBooking = async (seatLabels = ['A1']) => {
  const cinema = await createCinema();
  const hall = await createHall(cinema._id, { rows: 1, columns: 4 });
  const movie = await createMovie();
  const show = await ShowService.createShow(
    { actor: admin },
    { movie: movie._id, hall: hall._id, startTime: new Date(Date.now() + 2 * DAY), showType: '2d' }
  );
  const customer = await createUser();
  await request(app).post('/api/v1/bookings/lock-seats').set(authHeader(customer)).send({ showId: show._id, seatLabels });
  const res = await request(app).post('/api/v1/bookings').set(authHeader(customer)).send({ showId: show._id, seatLabels });
  return { show, movie, customer, booking: await Booking.findById(res.body.data.booking._id) };
};

/** Make a booking's hold (and deadline) end in the past */
const expireHold = async (booking) => {
  const when = past(MINUTE);
  await Booking.updateOne({ _id: booking._id }, { expiresAt: when });
  await Show.updateOne({ _id: booking.show }, { $set: { 'seats.$[].lockExpiry': when } });
};

describe('releaseExpiredLocks', () => {
  test('frees expired locks only, then has nothing to do', async () => {
    const show = await createShow({ seatCount: 3 });
    const user = new Types.ObjectId();
    await show.lockSeats(['A1', 'A2'], user);
    await Show.updateOne({ _id: show._id }, { $set: { 'seats.0.lockExpiry': past(MINUTE) } });

    expect(await releaseExpiredLocks.run()).toEqual({ showsUpdated: 1 });
    const doc = await Show.findById(show._id).lean();
    expect(doc.seats.map((s) => s.status)).toEqual(['available', 'locked', 'available']);
    expect(doc).toMatchObject({ lockedSeats: 1, availableSeats: 2 });

    expect(await releaseExpiredLocks.run()).toEqual({ showsUpdated: 0 });
  });
});

describe('expirePendingBookings', () => {
  test('expires overdue pending bookings and releases their seats; others untouched', async () => {
    const overdue = await pendingBooking(['A1', 'A2']);
    const live = await pendingBooking(['A1']);
    await expireHold(overdue.booking);

    expect(await expirePendingBookings.run()).toEqual({ found: 1, expired: 1 });
    expect((await Booking.findById(overdue.booking._id)).status).toBe('expired');
    expect(await Show.findById(overdue.show._id)).toMatchObject({ lockedSeats: 0, availableSeats: 4 });
    expect((await Booking.findById(live.booking._id)).status).toBe('pending');

    expect(await expirePendingBookings.run()).toEqual({ found: 0, expired: 0 });
  });
});

describe('reconcilePayments', () => {
  const stalePayment = async ({ booking, customer }, minutesAgo = config.jobs.reconcileAfterMinutes + 1) => {
    const payment = await Payment.create({
      user: customer._id,
      booking: booking._id,
      amount: booking.pricing.total,
      paymentMethod: 'mock',
      status: 'initiated',
    });
    await Payment.collection.updateOne({ _id: payment._id }, { $set: { createdAt: past(minutesAgo * MINUTE) } });
    return payment;
  };

  test('settles stale open payments through the normal path; fresh ones wait', async () => {
    const paid = await pendingBooking();
    const abandoned = await pendingBooking();
    const declined = await pendingBooking();
    const fresh = await pendingBooking();
    const p1 = await stalePayment(paid);
    const p2 = await stalePayment(abandoned);
    const p3 = await stalePayment(declined);
    await stalePayment(fresh, 1);
    gateways.mock.setOutcome(p1.transactionId, { status: 'success' });
    gateways.mock.setOutcome(p3.transactionId, { status: 'failed' });

    expect(await reconcilePayments.run()).toEqual({ checked: 3, errors: 0, confirmed: 1, pending: 1, failed: 1 });
    expect((await Booking.findById(paid.booking._id)).status).toBe('confirmed');
    expect((await Payment.findById(p2._id)).status).toBe('pending');
    expect((await Booking.findById(declined.booking._id)).status).toBe('expired');
    expect((await Payment.findById(p3._id)).status).toBe('failed');

    // The confirmed and failed ones are done; only the abandoned one is looked at again
    expect(await reconcilePayments.run()).toEqual({ checked: 1, errors: 0, pending: 1 });
  });

  test('a gateway error on one payment does not stop the others', async () => {
    const broken = await pendingBooking();
    const ok = await pendingBooking();
    const bad = await stalePayment(broken);
    const good = await stalePayment(ok);
    gateways.mock.setOutcome(good.transactionId, { status: 'success' });
    const lookup = gateways.mock.lookup.bind(gateways.mock);
    jest.spyOn(gateways.mock, 'lookup').mockImplementation(async (payment) => {
      if (payment.transactionId === bad.transactionId) throw new Error('gateway down');
      return lookup(payment);
    });

    expect(await reconcilePayments.run()).toEqual({ checked: 2, errors: 1, confirmed: 1 });
  });
});

describe('completeShowsAndBookings', () => {
  test('completes ended shows and their bookings (no_show if not checked in)', async () => {
    const movie = await createMovie();
    const ended = await createShow({ movie: movie._id });
    const cancelledPast = await createShow({ movie: movie._id, status: 'cancelled' });
    const upcoming = await createShow({ movie: movie._id });
    for (const show of [ended, cancelledPast]) {
      await Show.collection.updateOne({ _id: show._id }, { $set: { startTime: past(3 * 60 * MINUTE), endTime: past(MINUTE) } });
    }
    const booking = (show, overrides = {}) => Booking.create({
      user: new Types.ObjectId(),
      show: show._id,
      seats: [{ seatLabel: 'A1', type: 'regular', price: 400 }],
      totalSeats: 1,
      pricing: { subtotal: 400, total: 400 },
      status: 'confirmed',
      showDetails: { showTime: show === upcoming ? new Date(Date.now() + DAY) : past(3 * 60 * MINUTE) },
      ...overrides,
    });
    const attended = await booking(ended, { checkedIn: true });
    const missed = await booking(ended);
    const later = await booking(upcoming);

    expect(await completeShowsAndBookings.run()).toEqual({ showsCompleted: 1, bookingsCompleted: 1, noShows: 1 });
    expect((await Show.findById(ended._id)).status).toBe('completed');
    expect((await Show.findById(cancelledPast._id)).status).toBe('cancelled');
    expect((await Show.findById(upcoming._id)).status).toBe('open_for_booking');
    expect((await Booking.findById(attended._id)).status).toBe('completed');
    expect((await Booking.findById(missed._id)).status).toBe('no_show');
    expect((await Booking.findById(later._id)).status).toBe('confirmed');

    expect(await completeShowsAndBookings.run()).toEqual({ showsCompleted: 0, bookingsCompleted: 0, noShows: 0 });
  });
});

describe('promoteReleasedMovies', () => {
  test('coming_soon movies past their release date become now_showing', async () => {
    const released = await createMovie({ status: 'coming_soon', releaseDate: new Date(Date.now() + DAY) });
    const upcoming = await createMovie({ status: 'coming_soon', releaseDate: new Date(Date.now() + 5 * DAY) });
    await Movie.collection.updateOne({ _id: released._id }, { $set: { releaseDate: past(MINUTE) } });

    expect(await promoteReleasedMovies.run()).toEqual({ promoted: 1 });
    expect((await Movie.findById(released._id)).status).toBe('now_showing');
    expect((await Movie.findById(upcoming._id)).status).toBe('coming_soon');

    expect(await promoteReleasedMovies.run()).toEqual({ promoted: 0 });
  });
});

describe('endMovies', () => {
  const showFor = async (movie, endedDaysAgo) => {
    const show = await createShow({ movie: movie._id });
    if (endedDaysAgo !== undefined) {
      const end = past(endedDaysAgo * DAY);
      await Show.collection.updateOne(
        { _id: show._id },
        { $set: { startTime: new Date(end.getTime() - 2 * 60 * MINUTE), endTime: end, status: 'completed' } }
      );
    }
    return show;
  };

  test('ends idle or past-endDate movies without upcoming shows', async () => {
    const idle = config.jobs.movieIdleDays;
    const endDatePassed = await createMovie({ endDate: past(DAY) });
    const endDateButShows = await createMovie({ endDate: past(DAY) });
    await showFor(endDateButShows);
    const endDateAhead = await createMovie({ endDate: new Date(Date.now() + 5 * DAY) });
    const longIdle = await createMovie();
    await showFor(longIdle, idle + 1);
    const recentlyShown = await createMovie();
    await showFor(recentlyShown, 1);
    const neverShownOld = await createMovie({ releaseDate: past((idle + 5) * DAY) });
    const neverShownNew = await createMovie({ releaseDate: past(DAY) });

    expect(await endMovies.run()).toEqual({ checked: 7, ended: 3 });
    const status = async (m) => (await Movie.findById(m._id)).status;
    expect(await status(endDatePassed)).toBe('ended');
    expect(await status(endDateButShows)).toBe('now_showing');
    expect(await status(endDateAhead)).toBe('now_showing');
    expect(await status(longIdle)).toBe('ended');
    expect(await status(recentlyShown)).toBe('now_showing');
    expect(await status(neverShownOld)).toBe('ended');
    expect(await status(neverShownNew)).toBe('now_showing');

    expect(await endMovies.run()).toEqual({ checked: 4, ended: 0 });
  });
});

describe('job wrapper and scheduler', () => {
  test('a run that overlaps the previous one is skipped; the next one runs', async () => {
    let calls = 0;
    let release;
    const job = defineJob('slow', () => {
      calls += 1;
      return new Promise((resolve) => { release = () => resolve({ done: calls }); });
    });

    const first = job.run();
    const overlapping = await job.run();
    release();

    expect(overlapping).toEqual({ skipped: true });
    expect(await first).toEqual({ done: 1 });
    const next = job.run();
    release();
    expect(await next).toEqual({ done: 2 });
  });

  test('a failing run rejects and frees the guard', async () => {
    let fail = true;
    const job = defineJob('flaky', async () => {
      if (fail) throw new Error('boom');
      return { ok: 1 };
    });

    await expect(job.run()).rejects.toThrow('boom');
    fail = false;
    expect(await job.run()).toEqual({ ok: 1 });
  });

  test('the scheduler schedules every job, rejects bad cron expressions, and stops', async () => {
    try {
      expect(scheduler.start()).toEqual(Object.keys(scheduler.JOBS));
      expect(scheduler.start()).toEqual(Object.keys(scheduler.JOBS)); // idempotent
      expect(scheduler.scheduledJobs()).toHaveLength(6);
    } finally {
      await scheduler.stop();
    }
    expect(scheduler.scheduledJobs()).toEqual([]);

    expect(() => scheduler.start({ ...config.jobs.schedules, endMovies: 'every day' })).toThrow(/endMovies/);
    await scheduler.stop();
  });
});
