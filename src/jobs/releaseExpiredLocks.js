const defineJob = require('./defineJob');
const Show = require('../models/Show.model');

/**
 * Free seat locks whose time ran out, on every show, keeping counters exact.
 * Schedule: every minute.
 */
module.exports = defineJob('releaseExpiredLocks', async () => {
  const { showsUpdated } = await Show.cleanupExpiredLocks();
  return { showsUpdated };
});
