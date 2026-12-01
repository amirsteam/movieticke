require('dotenv').config();

/**
 * Centralized configuration management
 * All environment variables are accessed through this module
 * Validates required environment variables on startup
 */

/**
 * "24=100,6=50,2=25" → [{ hours: 24, percent: 100 }, { hours: 6, percent: 50 }, ...],
 * sorted by hours, largest first.
 */
function parseRefundPolicy(text) {
  const rules = String(text)
    .split(',')
    .map((pair) => pair.split('=').map((n) => Number(n.trim())))
    .filter(([hours, percent]) => Number.isFinite(hours) && Number.isFinite(percent))
    .map(([hours, percent]) => ({ hours, percent: Math.max(0, Math.min(100, percent)) }));
  if (!rules.length) throw new Error(`Invalid REFUND_POLICY: "${text}"`);
  return rules.sort((a, b) => b.hours - a.hours);
}

const corsOrigins = (process.env.CORS_ORIGIN || '*')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

function parseTrustProxy(value) {
  if (value === undefined || value === '' || value === 'false') return false;
  if (value === 'true') return true;
  if (/^\d+$/.test(value)) return Number(value);
  return value; // e.g. "loopback, 10.0.0.0/8"
}

const requiredEnvVars = [
  'NODE_ENV',
  'PORT',
  'MONGODB_URI',
  'JWT_SECRET',
  'JWT_REFRESH_SECRET',
  'TICKET_SECRET',
];

/**
 * Validate required environment variables
 * @throws {Error} if required variables are missing
 */
const validateEnv = () => {
  const missing = requiredEnvVars.filter(varName => !process.env[varName]);

  if (missing.length > 0) {
    throw new Error(
      `Missing required environment variables: ${missing.join(', ')}\n` +
      'Please check your .env file'
    );
  }

  if (process.env.JWT_SECRET === process.env.JWT_REFRESH_SECRET) {
    throw new Error('JWT_REFRESH_SECRET must be different from JWT_SECRET');
  }

  if ([process.env.JWT_SECRET, process.env.JWT_REFRESH_SECRET].includes(process.env.TICKET_SECRET)) {
    throw new Error('TICKET_SECRET must be different from the JWT secrets');
  }

  if (process.env.CORS_CREDENTIALS === 'true' && corsOrigins.includes('*')) {
    throw new Error('CORS_CREDENTIALS=true requires CORS_ORIGIN to list explicit origins, not *');
  }

  if (process.env.MAIL_TRANSPORT === 'smtp' && !process.env.SMTP_HOST) {
    throw new Error('SMTP_HOST is required when MAIL_TRANSPORT=smtp');
  }
};

// Validate on module load
if (process.env.NODE_ENV !== 'test') {
  validateEnv();
}

const config = {
  // Application
  env: process.env.NODE_ENV || 'development',
  port: parseInt(process.env.PORT, 10) || 5000,
  apiPrefix: process.env.API_PREFIX || '/api/v1',

  // Database
  database: {
    uri: process.env.MONGODB_URI,
  },

  // JWT
  jwt: {
    secret: process.env.JWT_SECRET,
    refreshSecret: process.env.JWT_REFRESH_SECRET,
    accessTokenExpiry: process.env.JWT_ACCESS_EXPIRY || '15m',
    refreshTokenExpiry: process.env.JWT_REFRESH_EXPIRY || '7d',
  },

  // Sessions and one-time links
  auth: {
    maxSessionsPerUser: parseInt(process.env.MAX_SESSIONS_PER_USER, 10) || 5,
    emailVerificationTtlHours: parseInt(process.env.EMAIL_VERIFICATION_TTL_HOURS, 10) || 24,
    passwordResetTtlMinutes: parseInt(process.env.PASSWORD_RESET_TTL_MINUTES, 10) || 60,
  },

  // Show scheduling
  shows: {
    // Minutes added after the movie's duration before the hall is free again
    cleaningBufferMinutes: parseInt(process.env.SHOW_CLEANING_BUFFER_MIN, 10) || 15,
  },

  // Background jobs (src/jobs). Enable on exactly ONE instance.
  jobs: {
    enabled: process.env.JOBS_ENABLED === 'true',
    // Cron expressions, evaluated in Nepal time
    schedules: {
      releaseExpiredLocks: process.env.JOB_RELEASE_LOCKS_CRON || '* * * * *',
      expirePendingBookings: process.env.JOB_EXPIRE_BOOKINGS_CRON || '* * * * *',
      reconcilePayments: process.env.JOB_RECONCILE_PAYMENTS_CRON || '*/10 * * * *',
      completeShowsAndBookings: process.env.JOB_COMPLETE_SHOWS_CRON || '5 * * * *',
      promoteReleasedMovies: process.env.JOB_PROMOTE_MOVIES_CRON || '0 3 * * *',
      endMovies: process.env.JOB_END_MOVIES_CRON || '15 3 * * *',
    },
    // Payments still open after this many minutes are looked up with the gateway
    reconcileAfterMinutes: parseInt(process.env.PAYMENT_RECONCILE_AFTER_MIN, 10) || 15,
    // A now_showing movie without endDate ends this many days after its last show
    movieIdleDays: parseInt(process.env.MOVIE_IDLE_DAYS, 10) || 14,
    batchSize: parseInt(process.env.JOB_BATCH_SIZE, 10) || 500,
  },

  // Bookings and pricing (NPR)
  booking: {
    maxSeatsPerBooking: parseInt(process.env.MAX_SEATS_PER_BOOKING, 10) || 10,
    cutoffMinutes: parseInt(process.env.BOOKING_CUTOFF_MIN, 10) || 30,
    lockMinutes: parseInt(process.env.SEAT_LOCK_MINUTES, 10) || 10,
    serviceFeePercent: process.env.SERVICE_FEE_PERCENT !== undefined
      ? Number(process.env.SERVICE_FEE_PERCENT)
      : 5,
    vatPercent: process.env.VAT_PERCENT !== undefined ? Number(process.env.VAT_PERCENT) : 13,
    // Customers can cancel until this many hours before the show
    cancellationCutoffHours: Number(process.env.CANCELLATION_CUTOFF_HOURS || 2),
    // "hours=percent" pairs: cancelling at least `hours` before the show refunds `percent`
    // of the total. Hours between the cutoff and the smallest entry refund 0%.
    refundPolicy: parseRefundPolicy(process.env.REFUND_POLICY || '24=100,6=50,2=25'),
  },

  // Tickets (QR codes) and check-in at the cinema
  tickets: {
    secret: process.env.TICKET_SECRET,
    checkInOpensMinutesBefore: parseInt(process.env.CHECKIN_OPENS_MIN_BEFORE, 10) || 60,
    checkInClosesMinutesAfter: parseInt(process.env.CHECKIN_CLOSES_MIN_AFTER, 10) || 30,
  },

  // Base URL of the client app; email links point at <clientUrl>/verify-email/<token> etc.
  clientUrl: (process.env.CLIENT_URL || 'http://localhost:3000').replace(/\/$/, ''),

  // Outgoing email: 'console' (logs; keeps an in-memory outbox under NODE_ENV=test) or 'smtp'
  mail: {
    transport: process.env.MAIL_TRANSPORT || 'console',
    from: process.env.MAIL_FROM || 'Nepali Cinema <no-reply@localhost>',
    smtp: {
      host: process.env.SMTP_HOST,
      port: parseInt(process.env.SMTP_PORT, 10) || 587,
      secure: process.env.SMTP_SECURE === 'true',
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS,
    },
  },

  // CORS
  // CORS_ORIGIN: comma-separated origins, or * (any origin, no credentials).
  // CORS_CREDENTIALS=true (cookies/Authorization from browsers) needs an explicit list.
  cors: {
    origin: corsOrigins.includes('*') ? '*' : corsOrigins,
    credentials: process.env.CORS_CREDENTIALS === 'true',
  },

  // Express "trust proxy": set when running behind a load balancer/reverse proxy so
  // req.ip (rate limits, audit log) is the client's address. false | true | hop count | names
  trustProxy: parseTrustProxy(process.env.TRUST_PROXY),

  // Swagger UI at /api-docs (default: everywhere except production)
  apiDocs: {
    enabled: process.env.API_DOCS_ENABLED
      ? process.env.API_DOCS_ENABLED === 'true'
      : process.env.NODE_ENV !== 'production',
  },

  // Rate Limiting
  rateLimit: {
    windowMs: parseInt(process.env.RATE_LIMIT_WINDOW_MS, 10) || 15 * 60 * 1000, // 15 minutes
    max: parseInt(process.env.RATE_LIMIT_MAX_REQUESTS, 10) || 100, // limit each IP to 100 requests per windowMs
  },

  // Logging
  // pino log level: fatal, error, warn, info, debug, trace or silent (default silent in tests)
  logging: {
    level: process.env.LOG_LEVEL || (process.env.NODE_ENV === 'test' ? 'silent' : 'info'),
    pretty: process.env.NODE_ENV === 'development' && process.env.LOG_PRETTY !== 'false',
  },

  // Security
  security: {
    bcryptRounds: parseInt(process.env.BCRYPT_ROUNDS, 10) || 12,
  },

  // Payments. A gateway is offered only when it is configured (see services/payments).
  payment: {
    // 'mock' enables the MockGateway (method 'mock'); default outside production
    mode: process.env.PAYMENT_MODE || (process.env.NODE_ENV === 'production' ? 'live' : 'mock'),
    // Public base URL of this API, used for gateway callback URLs
    publicApiUrl: (
      process.env.API_PUBLIC_URL ||
      `http://localhost:${parseInt(process.env.PORT, 10) || 5000}${process.env.API_PREFIX || '/api/v1'}`
    ).replace(/\/$/, ''),
    // Request timeout for gateway server-to-server calls
    timeoutMs: parseInt(process.env.PAYMENT_TIMEOUT_MS, 10) || 10000,
    esewa: {
      // All four are required to enable eSewa; there are deliberately no defaults.
      productCode: process.env.ESEWA_PRODUCT_CODE,
      secretKey: process.env.ESEWA_SECRET_KEY,
      formUrl: process.env.ESEWA_FORM_URL,
      statusUrl: process.env.ESEWA_STATUS_URL,
    },
    khalti: {
      // Sandbox by default (docs.khalti.com); production: https://khalti.com/api/v2
      baseUrl: (process.env.KHALTI_BASE_URL || 'https://dev.khalti.com/api/v2').replace(/\/$/, ''),
      secretKey: process.env.KHALTI_SECRET_KEY,
    },
  },
};

module.exports = config;
