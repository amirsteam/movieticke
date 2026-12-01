const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const config = require('../config');

/**
 * JWT utilities.
 *
 * Access and refresh tokens are signed with DIFFERENT secrets and carry a `type`
 * claim, and every token has a unique `jti`, so:
 * - a refresh token is never accepted where an access token is expected (and vice versa);
 * - two tokens issued in the same second are still different, so rotation really
 *   invalidates the previous refresh token.
 */

const ALGORITHM = 'HS256';
const TOKEN_TYPES = { ACCESS: 'access', REFRESH: 'refresh' };

const sign = (userId, type, secret, expiresIn) =>
  jwt.sign({ userId: String(userId), type }, secret, {
    algorithm: ALGORITHM,
    expiresIn,
    jwtid: crypto.randomUUID(),
  });

/**
 * @param {string} userId
 * @returns {string} access token (short-lived, config.jwt.accessTokenExpiry)
 */
const generateAccessToken = (userId) =>
  sign(userId, TOKEN_TYPES.ACCESS, config.jwt.secret, config.jwt.accessTokenExpiry);

/**
 * @param {string} userId
 * @returns {string} refresh token (config.jwt.refreshTokenExpiry, separate secret)
 */
const generateRefreshToken = (userId) =>
  sign(userId, TOKEN_TYPES.REFRESH, config.jwt.refreshSecret, config.jwt.refreshTokenExpiry);

/**
 * @param {string} userId
 * @returns {{accessToken: string, refreshToken: string}}
 */
const generateTokens = (userId) => ({
  accessToken: generateAccessToken(userId),
  refreshToken: generateRefreshToken(userId),
});

const verify = (token, secret, expectedType) => {
  let decoded;
  try {
    decoded = jwt.verify(token, secret, { algorithms: [ALGORITHM] });
  } catch (error) {
    if (error.name === 'TokenExpiredError') {
      throw new Error('Token has expired');
    }
    throw new Error('Invalid token');
  }
  if (decoded.type !== expectedType) {
    throw new Error('Invalid token');
  }
  return decoded;
};

/**
 * Verify an access token (signature, expiry and `type: 'access'`).
 * @param {string} token
 * @returns {Object} decoded payload ({ userId, type, iat, exp, jti })
 * @throws {Error} 'Token has expired' or 'Invalid token'
 */
const verifyAccessToken = (token) => verify(token, config.jwt.secret, TOKEN_TYPES.ACCESS);

/**
 * Verify a refresh token (signature, expiry and `type: 'refresh'`).
 * @param {string} token
 * @returns {Object} decoded payload
 * @throws {Error} 'Token has expired' or 'Invalid token'
 */
const verifyRefreshToken = (token) => verify(token, config.jwt.refreshSecret, TOKEN_TYPES.REFRESH);

/**
 * Decode token without verification (for debugging)
 * @param {string} token - JWT token
 * @returns {Object} Decoded token
 */
const decodeToken = (token) => jwt.decode(token);

/**
 * Extract token from Authorization header
 * @param {string} authHeader - Authorization header value
 * @returns {string|null} Token or null
 */
const extractTokenFromHeader = (authHeader) => {
  if (!authHeader) return null;

  // Expected format: "Bearer <token>"
  const parts = authHeader.split(' ');

  if (parts.length === 2 && parts[0] === 'Bearer') {
    return parts[1];
  }

  return null;
};

/**
 * Get token expiration time from its `exp` claim
 * @param {string} token - JWT token
 * @returns {Date|null} Expiration date or null
 */
const getTokenExpiration = (token) => {
  const decoded = jwt.decode(token);
  if (!decoded || !decoded.exp) return null;
  return new Date(decoded.exp * 1000);
};

module.exports = {
  TOKEN_TYPES,
  generateAccessToken,
  generateRefreshToken,
  generateTokens,
  verifyAccessToken,
  verifyRefreshToken,
  decodeToken,
  extractTokenFromHeader,
  getTokenExpiration,
};
