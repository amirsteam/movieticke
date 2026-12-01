const logger = require('../utils/logger');

/**
 * Wrap a job function with an in-process overlap guard and a one-line log.
 *
 *   const job = defineJob('releaseExpiredLocks', async () => ({ showsUpdated: 3 }));
 *   await job.run(); // → { showsUpdated: 3 }  (or { skipped: true } if still running)
 *
 * `run()` is what tests call; the scheduler calls it on a cron schedule.
 * `job.idle()` resolves when the current run (if any) has finished (used on shutdown).
 *
 * @param {string} name
 * @param {() => Promise<Object>} fn - does the work, returns counts
 */
const defineJob = (name, fn) => {
  let current = null;
  const log = logger.child({ job: name });

  return {
    name,
    async run() {
      if (current) {
        log.warn('skipped: previous run still in progress');
        return { skipped: true };
      }
      const started = Date.now();
      current = (async () => fn())();
      try {
        const counts = await current;
        log.info({ ...counts, durationMs: Date.now() - started }, 'job done');
        return counts;
      } catch (error) {
        log.error({ err: error, durationMs: Date.now() - started }, 'job failed');
        throw error;
      } finally {
        current = null;
      }
    },
    async idle() {
      if (current) await current.catch(() => {});
    },
  };
};

module.exports = defineJob;
