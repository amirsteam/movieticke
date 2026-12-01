const createApp = require('./app');
const config = require('./config');
const database = require('./config/database');
const scheduler = require('./jobs/scheduler');

/**
 * Start the Express server
 */
const startServer = async () => {
  try {
    // Connect to MongoDB
    console.log('🔌 Connecting to MongoDB...');
    await database.connect();

    // Create Express app
    const app = createApp();

    // Start listening
    const server = app.listen(config.port, () => {
      console.log('');
      console.log('═════════════════════════════════════════════════');
      console.log('  🎬 Nepali Cinema Booking System - Backend API');
      console.log('═════════════════════════════════════════════════');
      console.log(`  Environment:  ${config.env}`);
      console.log(`  Port:         ${config.port}`);
      console.log(`  API Prefix:   ${config.apiPrefix}`);
      console.log(`  URL:          http://localhost:${config.port}`);
      console.log(`  Health:       http://localhost:${config.port}/health`);
      console.log('═════════════════════════════════════════════════');
      console.log('');
      console.log('✅ Server is running and ready to accept requests');
      console.log('');

      // Background jobs run on exactly one instance (JOBS_ENABLED=true)
      if (config.jobs.enabled) {
        const jobs = scheduler.start();
        console.log(`⏱️  Background jobs scheduled: ${jobs.join(', ')}`);
      }
    });

    // Handle graceful shutdown
    const gracefulShutdown = async (signal) => {
      console.log(`\n⚠️  ${signal} received, shutting down gracefully...`);

      server.close(async () => {
        console.log('🔌 HTTP server closed');

        await scheduler.stop(); // waits for job runs in progress
        await database.disconnect();
        console.log('👋 Process terminated');
        process.exit(0);
      });

      // Force shutdown after 10 seconds
      setTimeout(() => {
        console.error('⚠️  Forced shutdown after timeout');
        process.exit(1);
      }, 10000);
    };

    // Listen for termination signals
    process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
    process.on('SIGINT', () => gracefulShutdown('SIGINT'));

    // Handle unhandled promise rejections
    process.on('unhandledRejection', (err) => {
      console.error('💥 UNHANDLED REJECTION! Shutting down...');
      console.error(err.name, err.message);
      console.error(err.stack);

      server.close(() => {
        process.exit(1);
      });
    });

    // Handle uncaught exceptions
    process.on('uncaughtException', (err) => {
      console.error('💥 UNCAUGHT EXCEPTION! Shutting down...');
      console.error(err.name, err.message);
      console.error(err.stack);
      process.exit(1);
    });

  } catch (error) {
    console.error('❌ Failed to start server:', error.message);
    console.error(error.stack);
    process.exit(1);
  }
};

// Start the server
startServer();
