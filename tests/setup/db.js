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
  // (unique email/phone, etc.) so duplicate-key behaviour is deterministic. A failing
  // index build fails the test file (see tests/integration/models/indexes.test.js).
  await Promise.all(Object.values(mongoose.models).map((model) => model.init()));
});

afterEach(async () => {
  const collections = await mongoose.connection.db.collections();
  await Promise.all(collections.map((collection) => collection.deleteMany({})));
});

afterAll(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});
