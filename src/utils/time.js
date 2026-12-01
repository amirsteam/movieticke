/**
 * Nepal time helpers. Instants are stored in UTC everywhere; these functions convert to
 * and from the Asia/Kathmandu calendar (UTC+05:45, no daylight saving).
 *
 * A "Nepal date" is a calendar day string 'YYYY-MM-DD'. Show.date stores that calendar
 * day as UTC midnight of the same date (2026-03-02 → 2026-03-02T00:00:00.000Z) so it can
 * be matched exactly; it is NOT the instant the Nepal day starts.
 */

const NEPAL_TZ = 'Asia/Kathmandu';
const NEPAL_OFFSET_MINUTES = 5 * 60 + 45;
const MINUTE = 60 * 1000;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const partsFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: NEPAL_TZ,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/**
 * Nepal-local calendar parts of an instant.
 * @param {Date} date
 * @returns {{year: number, month: number, day: number, hour: number, minute: number}}
 */
const nepalParts = (date) => {
  const parts = Object.fromEntries(
    partsFormatter.formatToParts(date).map((p) => [p.type, p.value])
  );
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
  };
};

/**
 * 'YYYY-MM-DD' of the Nepal calendar day containing `date`
 * @param {Date} [date=new Date()]
 */
const nepalDateString = (date = new Date()) => {
  const { year, month, day } = nepalParts(date);
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
};

/**
 * Show.date value for an instant: its Nepal calendar day as UTC midnight
 * @param {Date} date
 * @returns {Date}
 */
const nepalCalendarDate = (date) => new Date(`${nepalDateString(date)}T00:00:00.000Z`);

/**
 * Show.date value for a 'YYYY-MM-DD' string
 * @param {string} dateString
 * @returns {Date}
 */
const calendarDateFromString = (dateString) => {
  if (!DATE_PATTERN.test(dateString)) throw new RangeError(`Invalid date: ${dateString}`);
  return new Date(`${dateString}T00:00:00.000Z`);
};

/**
 * UTC instants bounding a Nepal calendar day: [start, end)
 * @param {string} dateString - 'YYYY-MM-DD'
 * @returns {{start: Date, end: Date}}
 */
const nepalDayRange = (dateString) => {
  const midnightUtc = calendarDateFromString(dateString).getTime();
  const start = new Date(midnightUtc - NEPAL_OFFSET_MINUTES * MINUTE);
  return { start, end: new Date(start.getTime() + 24 * 60 * MINUTE) };
};

/** 'HH:MM' Nepal time of an instant */
const nepalTimeString = (date) => {
  const { hour, minute } = nepalParts(date);
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
};

const addMinutes = (date, minutes) => new Date(date.getTime() + minutes * MINUTE);

module.exports = {
  NEPAL_TZ,
  DATE_PATTERN,
  nepalParts,
  nepalDateString,
  nepalCalendarDate,
  calendarDateFromString,
  nepalDayRange,
  nepalTimeString,
  addMinutes,
};
