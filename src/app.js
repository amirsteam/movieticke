const fs = require('fs');
const path = require('path');
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const compression = require('compression');
const rateLimit = require('express-rate-limit');

const config = require('./config');
const requestLogger = require('./middlewares/requestLogger');
const rejectOperators = require('./middlewares/rejectOperators');
const { errorHandler, notFoundHandler } = require('./middlewares/errorHandler');

// Register every Mongoose model up front, so populate() across refs (e.g. User.preferredCinemas → Cinema)
// works even when no route has required the referenced model yet.
require('./models');

const OPENAPI_PATH = path.join(__dirname, '..', 'docs', 'openapi.yaml');

/** The OpenAPI document (docs/openapi.yaml), with the server URL from config */
const loadOpenApi = () => {
  const YAML = require('yaml');
  const spec = YAML.parse(fs.readFileSync(OPENAPI_PATH, 'utf8'));
  spec.servers = [{ url: config.apiPrefix, description: 'This server' }];
  return spec;
};

/**
 * Initialize Express application with middleware and security configurations.
 * No database or listen side effects (server.js does those), so tests use it directly.
 * @returns {Express.Application}
 */
const createApp = () => {
  const app = express();

  // Parse query strings with Node's querystring: `?role[$ne]=x` stays the literal key
  // "role[$ne]" instead of becoming { role: { $ne: 'x' } }, so query operators can never
  // be injected through the URL. Joi validators still define what each route accepts.
  app.set('query parser', 'simple');

  // Behind a load balancer, trust its X-Forwarded-For so req.ip is the client (TRUST_PROXY)
  app.set('trust proxy', config.trustProxy);
  app.disable('x-powered-by');

  // =====================================
  // Logging, security, parsing
  // =====================================

  app.use(requestLogger); // request id (X-Request-Id) + one log line per request
  app.use(helmet());
  app.use(cors(config.cors));
  app.use(compression());

  app.use('/health', require('./routes/health.routes'));

  app.use(
    '/api',
    rateLimit({
      windowMs: config.rateLimit.windowMs,
      max: config.rateLimit.max,
      message: 'Too many requests from this IP, please try again later.',
      standardHeaders: true,
      legacyHeaders: false,
    })
  );

  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: false, limit: '1mb' }));
  app.use(rejectOperators);

  // =====================================
  // API documentation (Swagger UI), outside production by default
  // =====================================

  if (config.apiDocs.enabled) {
    const swaggerUi = require('swagger-ui-express');
    const spec = loadOpenApi();
    app.get('/api-docs/openapi.json', (req, res) => res.json(spec));
    app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(spec, { customSiteTitle: 'Nepali Cinema API' }));
  }

  // =====================================
  // API
  // =====================================

  app.use(config.apiPrefix, require('./routes'));

  app.get(config.apiPrefix, (req, res) => {
    res.status(200).json({
      success: true,
      message: 'Nepali Cinema Booking System API',
      version: '1.0.0',
      docs: config.apiDocs.enabled ? '/api-docs' : 'docs/openapi.yaml in the repository',
      health: '/health/ready',
    });
  });

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
};

module.exports = createApp;
module.exports.loadOpenApi = loadOpenApi;
