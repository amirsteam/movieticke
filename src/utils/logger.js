const pino = require('pino');
const config = require('../config');

/**
 * Application logger (pino, JSON lines). Use it instead of console.*:
 *
 *   const logger = require('../utils/logger');
 *   logger.info({ showId }, 'show cancelled');
 *   req.log.warn(...)              // inside a request: carries the request id
 *   logger.child({ job: name })    // a component logger
 *
 * Secrets are redacted wherever they appear in logged objects. In development the
 * output is pretty-printed (pino-pretty); LOG_LEVEL=silent turns logging off (tests).
 */
const REDACT = [
  'req.headers.authorization',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
  '*.password',
  '*.currentPassword',
  '*.newPassword',
  '*.confirmPassword',
  '*.confirmNewPassword',
  '*.token',
  '*.accessToken',
  '*.refreshToken',
  '*.secretKey',
  '*.secret',
  '*.signature',
  '*.pass',
];

const prettyAvailable = () => {
  try {
    require.resolve('pino-pretty');
    return true;
  } catch (error) {
    return false;
  }
};

const logger = pino({
  level: config.logging.level,
  base: { service: 'movieticket-api', env: config.env },
  redact: { paths: REDACT, censor: '[REDACTED]' },
  ...(config.logging.pretty && prettyAvailable()
    ? { transport: { target: 'pino-pretty', options: { translateTime: 'SYS:HH:MM:ss', ignore: 'pid,hostname,service,env' } } }
    : {}),
});

module.exports = logger;
module.exports.REDACT = REDACT;
