const {
  nepalDateString,
  nepalCalendarDate,
  nepalDayRange,
  nepalTimeString,
  calendarDateFromString,
} = require('../../src/utils/time');

/** Nepal time helpers (UTC+05:45, no DST). Pure functions, no database. */

describe('utils/time', () => {
  test('18:45Z on 2026-03-01 is 00:30 on 2026-03-02 in Nepal', () => {
    const start = new Date('2026-03-01T18:45:00Z');

    expect(nepalDateString(start)).toBe('2026-03-02');
    expect(nepalTimeString(start)).toBe('00:30');
    expect(nepalCalendarDate(start).toISOString()).toBe('2026-03-02T00:00:00.000Z');
  });

  test('18:14Z is still the previous Nepal day', () => {
    expect(nepalDateString(new Date('2026-03-01T18:14:59Z'))).toBe('2026-03-01');
  });

  test('a Nepal day spans [18:15Z previous day, 18:15Z)', () => {
    const { start, end } = nepalDayRange('2026-03-02');

    expect(start.toISOString()).toBe('2026-03-01T18:15:00.000Z');
    expect(end.toISOString()).toBe('2026-03-02T18:15:00.000Z');
  });

  test('year boundaries', () => {
    expect(nepalDateString(new Date('2026-12-31T18:15:00Z'))).toBe('2027-01-01');
  });

  test('rejects malformed date strings', () => {
    expect(() => calendarDateFromString('2026-3-2')).toThrow(RangeError);
  });
});
