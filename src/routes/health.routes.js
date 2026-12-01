const express = require('express');
const mongoose = require('mongoose');
const config = require('../config');

/**
 * Health checks (not rate limited, not logged per request).
 *   GET /health/live   the process is up (for liveness probes; never touches the DB)
 *   GET /health/ready  MongoDB answers a ping within 2 s → 200, else 503 (readiness probes)
 *   GET /health        same as /health/ready
 */
const router = express.Router();
const PING_TIMEOUT_MS = 2000;

const pingMongo = async () => {
  if (mongoose.connection.readyState !== 1) return false;
  try {
    await Promise.race([
      mongoose.connection.db.admin().ping(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), PING_TIMEOUT_MS).unref()),
    ]);
    return true;
  } catch (error) {
    return false;
  }
};

router.get('/live', (req, res) => {
  res.status(200).json({ status: 'ok', uptimeSeconds: Math.round(process.uptime()) });
});

const ready = async (req, res) => {
  const mongo = await pingMongo();
  res.status(mongo ? 200 : 503).json({
    status: mongo ? 'ready' : 'unavailable',
    checks: { mongo: mongo ? 'up' : 'down' },
    environment: config.env,
    timestamp: new Date().toISOString(),
  });
};

router.get('/ready', ready);
router.get('/', ready);

module.exports = router;
