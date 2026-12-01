const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const compression = require('compression');
const morgan = require('morgan');
const rateLimit = require('express-rate-limit');

const config = require('./config');
const { errorHandler, notFoundHandler } = require('./middlewares/errorHandler');

// Register every Mongoose model up front, so populate() across refs (e.g. User.preferredCinemas → Cinema)
// works even when no route has required the referenced model yet.
require('./models');

/**
 * Initialize Express application with middleware and security configurations
 * @returns {Express.Application}
 */
const createApp = () => {
  const app = express();

  // Parse query strings with Node's querystring: `?role[$ne]=x` stays the literal key
  // "role[$ne]" instead of becoming { role: { $ne: 'x' } }, so query operators can never
  // be injected through the URL. Joi validators still define what each route accepts.
  app.set('query parser', 'simple');

  // =====================================
  // Security Middleware
  // =====================================

  // Set security HTTP headers
  app.use(helmet());

  // Enable CORS
  app.use(cors(config.cors));

  // Rate limiting to prevent brute force attacks
  const limiter = rateLimit({
    windowMs: config.rateLimit.windowMs,
    max: config.rateLimit.max,
    message: 'Too many requests from this IP, please try again later.',
    standardHeaders: true,
    legacyHeaders: false,
  });
  app.use('/api', limiter);

  // =====================================
  // Parsing Middleware
  // =====================================

  // Body parser - reading data from body into req.body
  app.use(express.json({ limit: '10mb' }));
  app.use(express.urlencoded({ extended: true, limit: '10mb' }));

  // =====================================
  // Logging & Compression
  // =====================================

  // HTTP request logger (only in development)
  if (config.env === 'development') {
    app.use(morgan('dev'));
  }

  // Compress all responses
  app.use(compression());

  // =====================================
  // Health Check Endpoint
  // =====================================

  app.get('/health', (req, res) => {
    res.status(200).json({
      status: 'success',
      message: 'Server is running',
      timestamp: new Date().toISOString(),
      environment: config.env,
    });
  });

  // =====================================
  // API Routes
  // =====================================

  // Mount API routes
  const routes = require('./routes');
  app.use(config.apiPrefix, routes);

  // API root endpoint
  app.get(config.apiPrefix, (req, res) => {
    res.status(200).json({
      success: true,
      message: 'Nepali Cinema Booking System API',
      version: '1.0.0',
      endpoints: {
        health: '/health',
        api: config.apiPrefix,
        auth: `${config.apiPrefix}/auth`,
        admin: `${config.apiPrefix}/admin`,
        movies: `${config.apiPrefix}/movies`,
        cinemas: `${config.apiPrefix}/cinemas`,
        shows: `${config.apiPrefix}/shows`,
        bookings: `${config.apiPrefix}/bookings`,
        payments: `${config.apiPrefix}/payments`,
        manager: `${config.apiPrefix}/manager`,
      },
    });
  });

  // =====================================
  // Error Handling
  // =====================================

  // Handle unhandled routes (404)
  app.use(notFoundHandler);

  // Global error handler
  app.use(errorHandler);

  return app;
};

module.exports = createApp;
