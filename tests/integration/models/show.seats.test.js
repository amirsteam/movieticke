const { Types } = require('mongoose');
const Show = require('../../../src/models/Show.model');
const { ValidationError } = require('../../../src/utils/errors');
const { createShow } = require('../../helpers');

/**
 * Show seat lifecycle: lockSeats → confirmBooking, or releaseSeats / lock expiry.
 * Milestone 1, scope items 1–4.
 */

const MINUTE = 60 * 1000;
const newUserId = () => new Types.ObjectId();

const reload = (show) =>
  Show.findById(show._id).setOptions({ includeInactive: true }).lean();

const seat = (doc, label) => doc.seats.find((s) => s.seatLabel === label);

/** Counters, status and isHousefull must always agree with seats[]. */
const expectConsistent = (doc) => {
  const count = (status) => doc.seats.filter((s) => s.status === status).length;
  expect({
    availableSeats: doc.availableSeats,
    lockedSeats: doc.lockedSeats,
    bookedSeats: doc.bookedSeats,
  }).toEqual({
    availableSeats: count('available'),
    lockedSeats: count('locked'),
    bookedSeats: count('booked'),
  });
  expect(doc.isHousefull).toBe(doc.bookedSeats === doc.totalSeats);
};

/** Put a seat into `locked` directly in the database, keeping counters consistent. */
const lockDirectly = (show, label, userId, lockExpiry) =>
  Show.collection.updateOne(
    { _id: show._id },
    {
      $set: {
        'seats.$[s].status': 'locked',
        'seats.$[s].lockedBy': userId,
        'seats.$[s].lockedAt': new Date(lockExpiry.getTime() - 10 * MINUTE),
        'seats.$[s].lockExpiry': lockExpiry,
      },
      $inc: { lockedSeats: 1, availableSeats: -1 },
    },
    { arrayFilters: [{ 's.seatLabel': label }] }
  );

describe('Show.lockSeats', () => {
  test('locks every requested seat and moves the counters by that many', async () => {
    const show = await createShow({ seatCount: 5 });
    const userId = newUserId();

    const result = await show.lockSeats(['A1', 'A2'], userId);

    expect(result).toMatchObject({ success: true, locked: ['A1', 'A2'], unavailable: [] });
    const doc = await reload(show);
    expect(seat(doc, 'A1')).toMatchObject({ status: 'locked', lockedBy: userId });
    expect(seat(doc, 'A2').lockExpiry.getTime()).toBe(result.lockExpiry.getTime());
    expect(doc).toMatchObject({ availableSeats: 3, lockedSeats: 2, bookedSeats: 0 });
    expectConsistent(doc);
  });

  test('accepts the user id as a string', async () => {
    const show = await createShow({ seatCount: 3 });
    const userId = newUserId();

    const result = await show.lockSeats(['A1'], userId.toString());

    expect(result.success).toBe(true);
    expect(seat(await reload(show), 'A1').lockedBy).toEqual(userId);
  });

  test('lock lasts the given number of minutes (default 10)', async () => {
    const show = await createShow({ seatCount: 3 });
    const before = Date.now();

    const byDefault = await show.lockSeats(['A1'], newUserId());
    const custom = await show.lockSeats(['A2'], newUserId(), 3);

    expect(byDefault.lockExpiry.getTime() - before).toBeGreaterThanOrEqual(10 * MINUTE);
    expect(byDefault.lockExpiry.getTime() - before).toBeLessThan(11 * MINUTE);
    expect(custom.lockExpiry.getTime() - before).toBeLessThan(4 * MINUTE);
  });

  test('is all-or-nothing when one seat is locked by someone else', async () => {
    const show = await createShow({ seatCount: 5 });
    const other = newUserId();
    await show.lockSeats(['A2'], other);

    const result = await show.lockSeats(['A1', 'A2', 'A3'], newUserId());

    expect(result).toMatchObject({ success: false, locked: [], unavailable: ['A2'] });
    const doc = await reload(show);
    expect(seat(doc, 'A1').status).toBe('available');
    expect(seat(doc, 'A2')).toMatchObject({ status: 'locked', lockedBy: other });
    expect(seat(doc, 'A3').status).toBe('available');
    expectConsistent(doc);
  });

  test('fails for a booked seat', async () => {
    const show = await createShow({ seatCount: 3 });
    const buyer = newUserId();
    await show.lockSeats(['A1'], buyer);
    await show.confirmBooking(['A1'], buyer, new Types.ObjectId());

    const result = await show.lockSeats(['A1'], newUserId());

    expect(result).toMatchObject({ success: false, unavailable: ['A1'] });
    expectConsistent(await reload(show));
  });

  test('takes over a seat whose lock has expired', async () => {
    const show = await createShow({ seatCount: 3 });
    await lockDirectly(show, 'A1', newUserId(), new Date(Date.now() - MINUTE));
    const userId = newUserId();

    const result = await show.lockSeats(['A1'], userId);

    expect(result.success).toBe(true);
    const doc = await reload(show);
    expect(seat(doc, 'A1').lockedBy).toEqual(userId);
    expect(seat(doc, 'A1').lockExpiry.getTime()).toBeGreaterThan(Date.now());
    expectConsistent(doc);
  });

  test('releases other expired locks on the show in the same update', async () => {
    const show = await createShow({ seatCount: 3 });
    await lockDirectly(show, 'A3', newUserId(), new Date(Date.now() - MINUTE));

    await show.lockSeats(['A1'], newUserId());

    const doc = await reload(show);
    expect(seat(doc, 'A3').status).toBe('available');
    expect(seat(doc, 'A3').lockedBy).toBeUndefined();
    expectConsistent(doc);
  });

  test('re-locking seats you hold extends the lock (atomically, with new seats)', async () => {
    const show = await createShow({ seatCount: 3 });
    const me = newUserId();
    await lockDirectly(show, 'A1', me, new Date(Date.now() + MINUTE)); // expires in 1 minute

    const result = await show.lockSeats(['A1', 'A2'], me);

    expect(result.success).toBe(true);
    const doc = await reload(show);
    expect(seat(doc, 'A1').lockExpiry.getTime()).toBe(result.lockExpiry.getTime());
    expect(result.lockExpiry.getTime() - Date.now()).toBeGreaterThan(9 * MINUTE);
    expect(seat(doc, 'A2').lockedBy).toEqual(me);
    expectConsistent(doc);
  });

  test.each([
    ['a scheduled (not on sale) show', { status: 'scheduled' }],
    ['a cancelled show', { status: 'cancelled' }],
    ['a show that has started', { startTime: new Date(Date.now() - MINUTE) }],
  ])('fails on %s', async (_, overrides) => {
    const show = await createShow({ seatCount: 3 });
    await Show.updateOne({ _id: show._id }, overrides);

    const result = await show.lockSeats(['A1'], newUserId());

    expect(result).toMatchObject({ success: false, unavailable: ['A1'] });
  });

  test('fails on an inactive show', async () => {
    const show = await createShow({ seatCount: 3, isActive: false });

    const result = await show.lockSeats(['A1'], newUserId());

    expect(result.success).toBe(false);
    expect(seat(await reload(show), 'A1').status).toBe('available');
  });

  test.each([
    ['an empty list', []],
    ['duplicate labels', ['A1', 'A1']],
    ['an unknown label', ['A1', 'Z9']],
  ])('rejects %s', async (_, labels) => {
    const show = await createShow({ seatCount: 3 });

    await expect(show.lockSeats(labels, newUserId())).rejects.toThrow(ValidationError);
    expectConsistent(await reload(show));
  });

  test('parallel overlapping requests: one winner per seat, counters stay exact', async () => {
    const show = await createShow({ seatCount: 10 });
    const labels = show.seats.map((s) => s.seatLabel);

    // 20 callers, each asking for 2–3 seats from a deterministic pseudo-random mix.
    let state = 7;
    const rand = (n) => {
      state = (state * 1103515245 + 12345) % 2147483648;
      return state % n;
    };
    const requests = Array.from({ length: 20 }, () => {
      const wanted = new Set();
      const size = 2 + rand(2);
      while (wanted.size < size) wanted.add(labels[rand(labels.length)]);
      return { userId: newUserId(), labels: [...wanted] };
    });

    const results = await Promise.all(
      requests.map(async (r) => {
        const fresh = await Show.findById(show._id); // separate document per "request"
        return fresh.lockSeats(r.labels, r.userId);
      })
    );

    const doc = await reload(show);
    expectConsistent(doc);

    const outcomes = results.map((result, i) => {
      const { userId, labels: wanted } = requests[i];
      return {
        success: result.success,
        wanted,
        held: wanted.filter((l) => userId.equals(seat(doc, l).lockedBy)),
        unavailable: result.unavailable,
      };
    });
    const winners = outcomes.filter((o) => o.success);
    const losers = outcomes.filter((o) => !o.success);
    const wonSeats = winners.flatMap((o) => o.wanted);

    expect(winners.length).toBeGreaterThan(0);
    // every winner holds every seat it asked for, every loser holds none and was told why
    expect(winners.map((o) => o.held)).toEqual(winners.map((o) => o.wanted));
    expect(losers.map((o) => o.held)).toEqual(losers.map(() => []));
    expect(losers.filter((o) => o.unavailable.length === 0)).toEqual([]);
    // no seat was won twice, and the counter agrees
    expect(new Set(wonSeats).size).toBe(wonSeats.length);
    expect(doc.lockedSeats).toBe(wonSeats.length);
  });
});

describe('Show.releaseSeats', () => {
  test("releases only the caller's own locks", async () => {
    const show = await createShow({ seatCount: 4 });
    const me = newUserId();
    const other = newUserId();
    await show.lockSeats(['A1'], me);
    await show.lockSeats(['A2'], other);

    const result = await show.releaseSeats(['A1', 'A2'], me);

    expect(result).toEqual({ released: ['A1'] });
    const doc = await reload(show);
    expect(seat(doc, 'A1')).toMatchObject({ status: 'available' });
    expect(seat(doc, 'A1').lockedBy).toBeUndefined();
    expect(seat(doc, 'A2')).toMatchObject({ status: 'locked', lockedBy: other });
    expectConsistent(doc);
  });

  test('does not touch booked seats', async () => {
    const show = await createShow({ seatCount: 2 });
    const me = newUserId();
    await show.lockSeats(['A1'], me);
    await show.confirmBooking(['A1'], me, new Types.ObjectId());

    const result = await show.releaseSeats(['A1'], me);

    expect(result).toEqual({ released: [] });
    expect(seat(await reload(show), 'A1').status).toBe('booked');
  });
});

describe('Show.confirmBooking', () => {
  test('books seats the caller holds and records the booking', async () => {
    const show = await createShow({ seatCount: 10 });
    const me = newUserId();
    const bookingId = new Types.ObjectId();
    await show.lockSeats(['A1', 'A2'], me);

    const result = await show.confirmBooking(['A1', 'A2'], me, bookingId);

    expect(result).toMatchObject({ success: true, confirmed: ['A1', 'A2'], unavailable: [] });
    const doc = await reload(show);
    expect(seat(doc, 'A1')).toMatchObject({ status: 'booked', bookedBy: bookingId });
    expect(seat(doc, 'A1').lockedBy).toBeUndefined();
    expect(doc).toMatchObject({ bookedSeats: 2, lockedSeats: 0, availableSeats: 8, totalBookings: 1 });
    expectConsistent(doc);
  });

  test('fails without changes when a lock has expired', async () => {
    const show = await createShow({ seatCount: 3 });
    const me = newUserId();
    await show.lockSeats(['A1'], me);
    await lockDirectly(show, 'A2', me, new Date(Date.now() - MINUTE));

    const result = await show.confirmBooking(['A1', 'A2'], me, new Types.ObjectId());

    expect(result).toMatchObject({ success: false, confirmed: [], unavailable: ['A2'] });
    const doc = await reload(show);
    expect(seat(doc, 'A1').status).toBe('locked');
    expect(doc.totalBookings).toBe(0);
    expectConsistent(doc);
  });

  test("fails without changes when a seat is someone else's", async () => {
    const show = await createShow({ seatCount: 3 });
    const me = newUserId();
    await show.lockSeats(['A1'], me);
    await show.lockSeats(['A2'], newUserId());

    const result = await show.confirmBooking(['A1', 'A2'], me, new Types.ObjectId());

    expect(result).toMatchObject({ success: false, unavailable: ['A2'] });
    const doc = await reload(show);
    expect(seat(doc, 'A1').status).toBe('locked');
    expect(seat(doc, 'A2').status).toBe('locked');
    expectConsistent(doc);
  });

  test('marks the show selling_fast at 80% and sold_out when full', async () => {
    const show = await createShow({ seatCount: 5 });
    const me = newUserId();
    const book = async (labels) => {
      await show.lockSeats(labels, me);
      return show.confirmBooking(labels, me, new Types.ObjectId());
    };

    await book(['A1', 'A2', 'A3']);
    expect((await reload(show)).status).toBe('open_for_booking');

    await book(['A4']);
    expect((await reload(show)).status).toBe('selling_fast');

    await book(['A5']);
    const doc = await reload(show);
    expect(doc).toMatchObject({ status: 'sold_out', isHousefull: true, availableSeats: 0 });
    expectConsistent(doc);
  });

  test('leaves a cancelled show cancelled', async () => {
    const show = await createShow({ seatCount: 1 });
    const me = newUserId();
    await show.lockSeats(['A1'], me);
    await Show.updateOne({ _id: show._id }, { status: 'cancelled' });

    await show.confirmBooking(['A1'], me, new Types.ObjectId());

    expect((await reload(show)).status).toBe('cancelled');
  });
});

describe('expired-lock cleanup', () => {
  test('releaseExpiredLocks frees expired locks and fixes the counters', async () => {
    const show = await createShow({ seatCount: 4 });
    const live = newUserId();
    // Lock A2 first: lockSeats itself frees expired locks, which would release A1 early.
    await show.lockSeats(['A2'], live);
    await lockDirectly(show, 'A1', newUserId(), new Date(Date.now() - MINUTE));

    const result = await show.releaseExpiredLocks();

    expect(result).toEqual({ released: ['A1'] });
    const doc = await reload(show);
    expect(seat(doc, 'A1').status).toBe('available');
    expect(seat(doc, 'A2')).toMatchObject({ status: 'locked', lockedBy: live });
    expectConsistent(doc);
  });

  test('releaseExpiredLocks ignores stale in-memory state', async () => {
    const show = await createShow({ seatCount: 3 });
    await lockDirectly(show, 'A1', newUserId(), new Date(Date.now() - MINUTE));
    const stale = await Show.findById(show._id); // sees A1 as expired
    const newOwner = newUserId();
    await (await Show.findById(show._id)).lockSeats(['A1'], newOwner); // A1 re-locked meanwhile

    const result = await stale.releaseExpiredLocks();

    expect(result).toEqual({ released: [] });
    const doc = await reload(show);
    expect(seat(doc, 'A1')).toMatchObject({ status: 'locked', lockedBy: newOwner });
    expectConsistent(doc);
  });

  test('Show.cleanupExpiredLocks fixes every affected show', async () => {
    const first = await createShow({ seatCount: 3 });
    const second = await createShow({ seatCount: 3 });
    const untouched = await createShow({ seatCount: 3 });
    const past = new Date(Date.now() - MINUTE);
    await lockDirectly(first, 'A1', newUserId(), past);
    await lockDirectly(first, 'A2', newUserId(), past);
    await lockDirectly(second, 'A3', newUserId(), past);
    await untouched.lockSeats(['A1'], newUserId());

    const result = await Show.cleanupExpiredLocks();

    expect(result).toEqual({ showsUpdated: 2 });
    for (const show of [first, second]) {
      const doc = await reload(show);
      expect(doc.lockedSeats).toBe(0);
      expect(doc.availableSeats).toBe(3);
      expectConsistent(doc);
    }
    expect((await reload(untouched)).lockedSeats).toBe(1);
  });
});
