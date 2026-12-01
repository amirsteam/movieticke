/**
 * Runs in every test file before any module is required, so src/config sees these values.
 * They are assigned (not defaulted) so a developer's shell or .env cannot leak into tests;
 * dotenv never overrides variables that are already set.
 */
process.env.NODE_ENV = 'test';
process.env.PORT = '0';
process.env.MONGODB_URI = process.env.MONGO_TEST_URI;
process.env.JWT_SECRET = 'test-jwt-secret';
process.env.JWT_REFRESH_SECRET = 'test-jwt-refresh-secret';
process.env.TICKET_SECRET = 'test-ticket-secret';
process.env.MAIL_TRANSPORT = 'console'; // MailService keeps an in-memory outbox under NODE_ENV=test
process.env.CLIENT_URL = 'http://client.test';
process.env.JWT_ACCESS_EXPIRY = '15m';
process.env.JWT_REFRESH_EXPIRY = '7d';
process.env.CORS_ORIGIN = '*';
// The global /api limiter would otherwise trip after 100 requests in one test file.
process.env.RATE_LIMIT_MAX_REQUESTS = '100000';
process.env.DOTENV_CONFIG_QUIET = 'true';
