const crypto = require('crypto');
const pinoHttp = require('pino-http');
const logger = require('../utils/logger');

/** Accept a caller's X-Request-Id only if it is short and harmless; else make one. */
const VALID_ID = /^[A-Za-z0-9._:-]{1,100}$/;

/**
 * One log line per request (method, url, status, duration) with a request id that is
 * also sent back as the X-Request-Id header, put on error bodies (`requestId`), and
 * available as req.id / req.log in handlers. Health checks are not logged.
 */
const requestLogger = pinoHttp({
  logger,
  genReqId(req, res) {
    const incoming = req.headers['x-request-id'];
    const id = typeof incoming === 'string' && VALID_ID.test(incoming) ? incoming : crypto.randomUUID();
    res.setHeader('X-Request-Id', id);
    return id;
  },
  customLogLevel(req, res, error) {
    if (error || res.statusCode >= 500) return 'error';
    if (res.statusCode >= 400) return 'warn';
    return 'info';
  },
  autoLogging: { ignore: (req) => req.url.startsWith('/health') },
  serializers: {
    req: (req) => ({ id: req.id, method: req.method, url: req.url, remoteAddress: req.remoteAddress }),
    res: (res) => ({ statusCode: res.statusCode }),
  },
});

module.exports = requestLogger;
