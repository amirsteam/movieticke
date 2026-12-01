/**
 * Make the database indexes match the Mongoose schemas: build missing indexes and
 * DROP indexes that are no longer defined (e.g. the old TTL index on bookings.expiresAt,
 * which deleted bookings, removed in Milestone 1).
 *
 * Run once per environment after deploying schema index changes:
 *   npm run db:sync-indexes
 *
 * It drops ANY index not declared in a schema, including ones created by hand.
 */
const mongoose = require('mongoose');
const database = require('../src/config/database');
const models = require('../src/models');

const run = async () => {
  await database.connect(0);

  for (const [name, Model] of Object.entries(models)) {
    const dropped = await Model.syncIndexes();
    console.log(`${name}: in sync${dropped.length ? `, dropped ${dropped.join(', ')}` : ''}`);
  }
};

run()
  .then(() => mongoose.disconnect())
  .catch(async (error) => {
    console.error('Index sync failed:', error.message);
    await mongoose.disconnect();
    process.exitCode = 1;
  });
