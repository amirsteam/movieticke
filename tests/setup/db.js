const mongoose = require('mongoose');

/**
 * Per-test-file database lifecycle.
 *
 * Each Jest worker gets its own database on the shared replica set, so test files
 * running in parallel never see each other's data. Files in the same worker run
 * one after another, and every collection is emptied after each test.
 */

beforeAll(async () => {
  const dbName = `jest_${process.env.JEST_WORKER_ID || '1'}`;
  await mongoose.connect(process.env.MONGODB_URI, { dbName });

  // Models are compiled when the test file requires src/. Wait for their indexes
  // (unique email/phone, etc.) so duplicate-key behaviour is deterministic.
  // allSettled, not all: the duplicate index definitions listed in Milestone 1
  // (scope item 7) make some createIndex calls fail after the unique index is built.
  // Milestone 1 adds a dedicated syncIndexes test; switch this to Promise.all then.
  await Promise.allSettled(Object.values(mongoose.models).map((model) => model.init()));
});

afterEach(async () => {
  const collections = await mongoose.connection.db.collections();
  await Promise.all(collections.map((collection) => collection.deleteMany({})));
});

afterAll(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});
