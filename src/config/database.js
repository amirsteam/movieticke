const mongoose = require('mongoose');
const config = require('./index');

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

      console.log('✅ MongoDB connected successfully');
      console.log(`📊 Database: ${this.connection.name}`);

      this.setupEventHandlers();
    } catch (error) {
      console.error('❌ MongoDB connection error:', error.message);

      if (retries > 0) {
        console.log(`🔄 Retrying connection... (${retries} attempts left)`);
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
      console.log('Mongoose connected to MongoDB');
    });

    this.connection.on('error', (err) => {
      console.error('Mongoose connection error:', err);
    });

    this.connection.on('disconnected', () => {
      console.warn('⚠️  Mongoose disconnected from MongoDB');
    });

    // Graceful shutdown
    process.on('SIGINT', async () => {
      await this.disconnect();
      process.exit(0);
    });
  }

  /**
   * Disconnect from MongoDB
   * @returns {Promise<void>}
   */
  async disconnect() {
    if (this.connection) {
      await mongoose.connection.close();
      console.log('MongoDB connection closed through app termination');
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
