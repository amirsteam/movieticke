const crypto = require('crypto');

/**
 * Hash a secret token for storage. Tokens are random and high-entropy, so a fast
 * SHA-256 is appropriate (unlike passwords, which use bcrypt).
 * @param {string} value
 * @returns {string} hex digest
 */
const sha256 = (value) => crypto.createHash('sha256').update(String(value)).digest('hex');

/**
 * URL-safe random token, e.g. for email verification and password reset links.
 * @param {number} [bytes=32]
 * @returns {string}
 */
const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');

module.exports = { sha256, randomToken };
