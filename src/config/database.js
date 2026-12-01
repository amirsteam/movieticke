const mongoose = require('mongoose');
const config = require('./index');
const logger = require('../utils/logger');

/**
 * MongoDB connection handler with retry logic
 * Implements connection pooling and error handling
 */
class Database {
  constructor() {
    this.connection = null;
  }

  /**
   * Connect to MongoDB with retry logic
   * @param {number} retries - Number of retry attempts
   * @returns {Promise<void>}
   */
  async connect(retries = 5) {
    const options = {
      maxPoolSize: 10,
      minPoolSize: 2,
      socketTimeoutMS: 45000,
      serverSelectionTimeoutMS: 5000,
      family: 4, // Use IPv4
    };

    try {
      await mongoose.connect(config.database.uri, options);
      this.connection = mongoose.connection;

      logger.info({ database: this.connection.name }, 'MongoDB connected');

      this.setupEventHandlers();
    } catch (error) {
      logger.error({ reason: error.message }, 'MongoDB connection failed');

      if (retries > 0) {
        logger.warn({ retriesLeft: retries }, 'retrying MongoDB connection in 5s');
        await new Promise(resolve => setTimeout(resolve, 5000));
        return this.connect(retries - 1);
      }

      throw new Error('Failed to connect to MongoDB after multiple attempts');
    }
  }

  /**
   * Setup connection event handlers
   */
  setupEventHandlers() {
    this.connection.on('connected', () => {
      logger.info('MongoDB reconnected');
    });

    this.connection.on('error', (err) => {
      logger.error({ err }, 'MongoDB connection error');
    });

    this.connection.on('disconnected', () => {
      logger.warn('MongoDB disconnected');
    });

    // Graceful shutdown (SIGINT/SIGTERM) is owned by server.js.
  }

  /**
   * Disconnect from MongoDB
   * @returns {Promise<void>}
   */
  async disconnect() {
    if (this.connection) {
      await mongoose.connection.close();
      logger.info('MongoDB connection closed');
    }
  }

  /**
   * Get connection status
   * @returns {boolean}
   */
  isConnected() {
    return mongoose.connection.readyState === 1;
  }
}

module.exports = new Database();
