const express = require('express');
const PaymentController = require('../controllers/PaymentController');
const { protect } = require('../middlewares/auth');
const { validateObjectId } = require('../middlewares/validator');
const {
  validateInitiate,
  validateVerify,
  validateListPayments,
} = require('../validators/payment.validator');

/**
 * Payment Routes
 * Base path: /api/v1/payments
 *
 * Gateway callbacks are public (the browser arrives from the gateway) and always settle
 * through a server-to-server lookup. Everything else needs a logged-in user.
 */
const router = express.Router();

router.get('/methods', PaymentController.listMethods);
router.get('/esewa/callback', PaymentController.esewaCallback);
router.get('/khalti/callback', PaymentController.khaltiCallback);

router.post('/initiate', protect, validateInitiate, PaymentController.initiate);
router.post('/verify', protect, validateVerify, PaymentController.verify);
router.get('/me', protect, validateListPayments, PaymentController.listMine);
router.get('/:id', protect, validateObjectId(), PaymentController.getPayment);

module.exports = router;
