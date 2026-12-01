const { MongoMemoryReplSet } = require('mongodb-memory-server');

/**
 * Starts one in-memory MongoDB replica set for the whole Jest run.
 *
 * A single-node replica set (not a standalone MongoMemoryServer) is used so that
 * multi-document transactions work, which the booking/payment milestones need.
 * The URI is passed to the test workers through process.env, which they inherit.
 */
module.exports = async () => {
  const replSet = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: 'wiredTiger' },
  });
  await replSet.waitUntilRunning();

  globalThis.__MONGO_REPLSET__ = replSet;
  process.env.MONGO_TEST_URI = replSet.getUri();
};
