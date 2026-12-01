/**
 * Jest configuration.
 *
 * - globalSetup starts one single-node MongoMemoryReplSet (transactions work) for the whole run.
 * - tests/setup/env.js sets NODE_ENV=test and the env vars src/config needs, before any src module loads.
 * - tests/setup/db.js connects mongoose per test file (one database per Jest worker) and
 *   empties every collection after each test.
 */
module.exports = {
  testEnvironment: 'node',
  roots: ['<rootDir>/tests'],
  testMatch: ['**/*.test.js'],
  globalSetup: '<rootDir>/tests/setup/globalSetup.js',
  globalTeardown: '<rootDir>/tests/setup/globalTeardown.js',
  setupFiles: ['<rootDir>/tests/setup/env.js'],
  setupFilesAfterEnv: ['<rootDir>/tests/setup/db.js'],
  testTimeout: 30000,
  restoreMocks: true,
  collectCoverageFrom: ['src/**/*.js', '!src/server.js'],
};
