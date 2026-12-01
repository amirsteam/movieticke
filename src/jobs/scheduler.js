const cron = require('node-cron');
const config = require('../config');
const { NEPAL_TZ } = require('../utils/time');

/**
 * Runs the background jobs on cron schedules (Nepal time). Started by server.js only
 * when JOBS_ENABLED=true, so with several API instances only one runs jobs.
 * Each job guards against overlapping runs itself (defineJob).
 */
const JOBS = {
  releaseExpiredLocks: require('./releaseExpiredLocks'),
  expirePendingBookings: require('./expirePendingBookings'),
  reconcilePayments: require('./reconcilePayments'),
  completeShowsAndBookings: require('./completeShowsAndBookings'),
  promoteReleasedMovies: require('./promoteReleasedMovies'),
  endMovies: require('./endMovies'),
};

let tasks = [];

/**
 * Schedule every job. Throws on an invalid cron expression.
 * @param {Object<string, string>} [schedules] - defaults to config.jobs.schedules
 * @returns {string[]} names of the scheduled jobs
 */
const start = (schedules = config.jobs.schedules) => {
  if (tasks.length) return tasks.map((t) => t.name);

  // Validate everything first: a bad expression must not leave other jobs scheduled
  Object.keys(JOBS).forEach((name) => {
    if (!cron.validate(schedules[name])) {
      throw new Error(`Invalid cron expression for job ${name}: "${schedules[name]}"`);
    }
  });

  tasks = Object.entries(JOBS).map(([name, job]) => {
    const expression = schedules[name];
    const task = cron.schedule(
      expression,
      () => job.run().catch(() => {}), // defineJob already logged the failure
      { name, timezone: NEPAL_TZ }
    );
    return { name, task, job };
  });
  return tasks.map((t) => t.name);
};

/**
 * Stop scheduling and wait for runs in progress to finish.
 */
const stop = async () => {
  const running = tasks;
  tasks = [];
  running.forEach(({ task }) => task.stop());
  await Promise.all(running.map(({ job }) => job.idle()));
};

const scheduledJobs = () => tasks.map((t) => t.name);

module.exports = { JOBS, start, stop, scheduledJobs };
