const crypto = require('crypto');

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

/**
 * Human-readable reference such as BKG-20260119-AB12CD: prefix, UTC date, and
 * `length` characters from A-Z0-9 drawn with a CSPRNG (no modulo bias).
 * Uniqueness is still enforced by a unique index on the field that stores it.
 *
 * @param {string} prefix - e.g. 'BKG', 'TXN'
 * @param {number} length - number of random characters
 * @returns {string}
 */
const generateReference = (prefix, length) => {
  const date = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  let code = '';
  for (let i = 0; i < length; i += 1) {
    code += ALPHABET[crypto.randomInt(ALPHABET.length)];
  }
  return `${prefix}-${date}-${code}`;
};

module.exports = { generateReference };
