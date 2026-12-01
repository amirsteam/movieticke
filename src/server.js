const createApp = require('./app');
const config = require('./config');
const database = require('./config/database');
const scheduler = require('./jobs/scheduler');
const logger = require('./utils/logger');

const SHUTDOWN_TIMEOUT_MS = 10000;

/**
 * Start the HTTP server: connect to MongoDB, listen, start background jobs when enabled,
 * and shut down gracefully on SIGTERM/SIGINT (stop accepting requests, wait for running
 * jobs, close MongoDB).
 */
const startServer = async () => {
  try {
    logger.info('connecting to MongoDB');
    await database.connect();

    const app = createApp();
    const server = app.listen(config.port, () => {
      logger.info(
        { port: config.port, apiPrefix: config.apiPrefix, apiDocs: config.apiDocs.enabled },
        'Nepali Cinema Booking API listening'
      );
      if (config.jobs.enabled) {
        logger.info({ jobs: scheduler.start() }, 'background jobs scheduled');
      }
    });

    let shuttingDown = false;
    const gracefulShutdown = (signal) => {
      if (shuttingDown) return;
      shuttingDown = true;
      logger.info({ signal }, 'shutting down');

      setTimeout(() => {
        logger.error('forced shutdown after timeout');
        process.exit(1);
      }, SHUTDOWN_TIMEOUT_MS).unref();

      server.close(async () => {
        await scheduler.stop(); // waits for job runs in progress
        await database.disconnect();
        logger.info('shutdown complete');
        process.exit(0);
      });
    };

    process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
    process.on('SIGINT', () => gracefulShutdown('SIGINT'));

    process.on('unhandledRejection', (err) => {
      logger.fatal({ err }, 'unhandled promise rejection, shutting down');
      gracefulShutdown('unhandledRejection');
    });

    process.on('uncaughtException', (err) => {
      logger.fatal({ err }, 'uncaught exception, exiting');
      process.exit(1);
    });
  } catch (error) {
    logger.fatal({ err: error }, 'failed to start server');
    process.exit(1);
  }
};

startServer();
