/**
 * CSV (RFC 4180): comma separated, CRLF line ends, fields quoted when they contain a
 * comma, quote or line break. Text starting with = + - @ (or a tab/CR) is prefixed with
 * a single quote so spreadsheets don't run it as a formula (CSV injection).
 * Numbers are written as-is.
 */

const FORMULA_START = /^[=+\-@\t\r]/;

const cell = (value) => {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  let text = value instanceof Date ? value.toISOString() : String(value);
  if (FORMULA_START.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

/**
 * @param {Object[]} rows
 * @param {Array<{key: string, header: string}>} columns
 * @returns {string}
 */
const toCsv = (rows, columns) =>
  [columns.map((c) => cell(c.header)), ...rows.map((row) => columns.map((c) => cell(row[c.key])))]
    .map((fields) => fields.join(','))
    .join('\r\n') + '\r\n';

module.exports = { toCsv };
