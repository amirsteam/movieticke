const mongoose = require('mongoose');
const { generateReference } = require('../utils/identifiers');

/**
 * Payment Schema
 *
 * Relationship Strategy:
 * - Separate collection
 * - Referenced by Booking (one-to-one)
 * - References User (many-to-one)
 * - Stores complete payment transaction history
 *
 * Why separate collection?
 * - Payment data is sensitive and auditable
 * - Payment has independent lifecycle
 * - Enables payment analytics and reconciliation
 * - Separates payment provider details from booking logic
 * - Can have failed/pending payments without bookings
 *
 * Future-ready for:
 * - eSewa integration
 * - Khalti integration
 * - Bank transfers
 * - Cash payments (counter)
 * - Wallet systems
 */

const paymentSchema = new mongoose.Schema(
  {
    // References
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'User reference is required'],
      index: true,
    },
    booking: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Booking',
      index: true,
    },

    // Payment Identifier
    transactionId: {
      type: String,
      required: true,
      unique: true,
      // Internal transaction ID
    },
    paymentGatewayId: {
      type: String,
      // External payment provider's transaction ID
    },

    // Payment Amount
    amount: {
      type: Number,
      required: [true, 'Amount is required'],
      min: 0,
    },
    currency: {
      type: String,
      default: 'NPR',
      enum: ['NPR'], // Nepali Rupee
    },

    // Payment Method
    paymentMethod: {
      type: String,
      required: true,
      enum: [
        'esewa',           // eSewa digital wallet
        'khalti',          // Khalti digital wallet
        'fonepay',         // FonePay
        'connectips',      // ConnectIPS
        'credit_card',     // Credit/Debit card
        'bank_transfer',   // Direct bank transfer
        'cash',            // Counter payment
        'wallet',          // Internal wallet (future)
        'mock',            // MockGateway (tests and local development only)
      ],
    },

    // Payment Status
    status: {
      type: String,
      required: true,
      enum: {
        values: [
          'initiated',      // Payment initiated
          'pending',        // Awaiting confirmation
          'processing',     // Being processed
          'success',        // Successful
          'failed',         // Failed
          'cancelled',      // Cancelled by user
          'refunded',       // Refunded
          'partial_refund', // Partially refunded
        ],
        message: '{VALUE} is not a valid payment status',
      },
      default: 'initiated',
      index: true,
    },

    // Payment Gateway Details
    gateway: {
      provider: String, // 'esewa', 'khalti', etc.
      merchantId: String,
      orderId: String,

      // eSewa specific
      eSewa: {
        productId: String,
        productName: String,
        successUrl: String,
        failureUrl: String,
        // total_amount exactly as sent (signed, and needed again for the status API)
        totalAmount: String,
      },

      // Khalti specific
      khalti: {
        pidx: String, // Payment index
        purchaseOrderId: String,
        transactionId: String,
      },

      // Response from gateway
      response: mongoose.Schema.Types.Mixed,
    },

    // Refund Information
    refund: {
      amount: Number,
      reason: String,
      requestedAt: Date,
      processedAt: Date,
      refundTransactionId: String,
      status: {
        type: String,
        enum: ['pending', 'processing', 'completed', 'failed'],
      },
    },

    // Payment Metadata
    metadata: {
      ip: String,
      userAgent: String,
      deviceType: {
        type: String,
        enum: ['web', 'mobile', 'tablet', 'admin'],
      },
      location: {
        city: String,
        country: String,
      },
    },

    // Timestamps for payment lifecycle
    initiatedAt: {
      type: Date,
      default: Date.now,
    },
    completedAt: Date,
    failedAt: Date,

    // Failure Information
    failureReason: String,
    failureCode: String,

    // Verification
    isVerified: {
      type: Boolean,
      default: false,
    },
    verifiedAt: Date,

    // Notes (for admin/accounting)
    notes: [
      {
        addedBy: {
          type: mongoose.Schema.Types.ObjectId,
          ref: 'User',
        },
        note: String,
        addedAt: {
          type: Date,
          default: Date.now,
        },
      },
    ],

    // Money was taken but the booking could not be confirmed (late payment, amount
    // mismatch): refund it (Milestone 9)
    requiresRefund: {
      type: Boolean,
      default: false,
    },

    // Retry information (for failed payments)
    retryCount: {
      type: Number,
      default: 0,
    },
    lastRetryAt: Date,
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  }
);

// =====================================
// Indexes
// =====================================

paymentSchema.index({ paymentGatewayId: 1 });
paymentSchema.index({ 'gateway.khalti.pidx': 1 }, { sparse: true });
paymentSchema.index({ 'refund.status': 1 }, { sparse: true });
paymentSchema.index({ requiresRefund: 1 }, { partialFilterExpression: { requiresRefund: true } });
paymentSchema.index({ user: 1, createdAt: -1 });
paymentSchema.index({ status: 1, createdAt: -1 });
paymentSchema.index({ paymentMethod: 1 });
paymentSchema.index({ isVerified: 1 });
paymentSchema.index({ createdAt: -1 });

// =====================================
// Virtual Fields
// =====================================

// Check if payment is successful
paymentSchema.virtual('isSuccessful').get(function () {
  return this.status === 'success';
});

// Check if payment is pending
paymentSchema.virtual('isPending').get(function () {
  return ['initiated', 'pending', 'processing'].includes(this.status);
});

// Check if payment can be refunded
paymentSchema.virtual('isRefundable').get(function () {
  return this.status === 'success' && !this.refund?.status;
});

// Time taken to complete payment
paymentSchema.virtual('processingTime').get(function () {
  if (!this.completedAt || !this.initiatedAt) return null;
  return this.completedAt - this.initiatedAt;
});

// =====================================
// Middleware (Hooks)
// =====================================

// Generate the transaction ID before validation, because the field is required
paymentSchema.pre('validate', function () {
  if (this.isNew && !this.transactionId) {
    this.transactionId = generateReference('TXN', 10);
  }
});

// Set timestamps based on status changes
paymentSchema.pre('save', function (next) {
  if (this.isModified('status')) {
    if (this.status === 'success' && !this.completedAt) {
      this.completedAt = new Date();
    }

    if (this.status === 'failed' && !this.failedAt) {
      this.failedAt = new Date();
    }
  }
  next();
});

// =====================================
// Instance Methods
// =====================================

/**
 * Mark payment as successful
 * @param {Object} gatewayResponse - Response from payment gateway
 * @returns {Promise<Payment>}
 */
paymentSchema.methods.markSuccess = async function (gatewayResponse = {}) {
  this.status = 'success';
  this.completedAt = new Date();
  this.gateway.response = gatewayResponse;
  this.isVerified = true;
  this.verifiedAt = new Date();

  if (gatewayResponse.transactionId) {
    this.paymentGatewayId = gatewayResponse.transactionId;
  }

  return this.save();
};

/**
 * Mark payment as failed
 * @param {string} reason - Failure reason
 * @param {string} code - Error code
 * @returns {Promise<Payment>}
 */
paymentSchema.methods.markFailed = async function (reason, code) {
  this.status = 'failed';
  this.failedAt = new Date();
  this.failureReason = reason;
  this.failureCode = code;

  return this.save();
};

/**
 * Initiate refund
 * @param {number} amount - Refund amount
 * @param {string} reason - Refund reason
 * @returns {Promise<Payment>}
 */
paymentSchema.methods.initiateRefund = async function (amount, reason) {
  if (!this.isRefundable) {
    throw new Error('Payment is not refundable');
  }

  if (amount > this.amount) {
    throw new Error('Refund amount cannot exceed payment amount');
  }

  this.refund = {
    amount,
    reason,
    requestedAt: new Date(),
    status: 'pending',
  };

  this.status = amount === this.amount ? 'refunded' : 'partial_refund';

  return this.save();
};

/**
 * Complete refund
 * @param {string} refundTransactionId - Refund transaction ID
 * @returns {Promise<Payment>}
 */
paymentSchema.methods.completeRefund = async function (refundTransactionId) {
  if (!this.refund) {
    throw new Error('No refund initiated');
  }

  this.refund.status = 'completed';
  this.refund.processedAt = new Date();
  this.refund.refundTransactionId = refundTransactionId;

  return this.save();
};

/**
 * Verify payment with gateway
 * @param {Object} verificationData - Data from gateway
 * @returns {Promise<Payment>}
 */
paymentSchema.methods.verify = async function (verificationData) {
  this.isVerified = true;
  this.verifiedAt = new Date();
  this.gateway.response = {
    ...this.gateway.response,
    verification: verificationData,
  };

  return this.save();
};

/**
 * Increment retry count
 * @returns {Promise<Payment>}
 */
paymentSchema.methods.incrementRetry = async function () {
  this.retryCount += 1;
  this.lastRetryAt = new Date();
  return this.save();
};

/**
 * Add note to payment
 * @param {string} userId - User adding note
 * @param {string} note - Note content
 * @returns {Promise<Payment>}
 */
paymentSchema.methods.addNote = async function (userId, note) {
  this.notes.push({
    addedBy: userId,
    note,
    addedAt: new Date(),
  });
  return this.save();
};

// =====================================
// Static Methods
// =====================================

/**
 * Find payment by transaction ID
 * @param {string} transactionId
 * @returns {Promise<Payment>}
 */
paymentSchema.statics.findByTransactionId = function (transactionId) {
  return this.findOne({ transactionId }).populate('user booking');
};

/**
 * Find payment by gateway ID
 * @param {string} gatewayId
 * @returns {Promise<Payment>}
 */
paymentSchema.statics.findByGatewayId = function (gatewayId) {
  return this.findOne({ paymentGatewayId: gatewayId }).populate('user booking');
};

/**
 * Find payments by user
 * @param {string} userId
 * @param {Object} options
 * @returns {Promise<Payment[]>}
 */
paymentSchema.statics.findByUser = function (userId, options = {}) {
  const query = { user: userId };

  if (options.status) {
    query.status = options.status;
  }

  return this.find(query)
    .sort({ createdAt: -1 })
    .limit(options.limit || 50)
    .populate('booking');
};

/**
 * Get successful payments
 * @param {Object} filters
 * @returns {Promise<Payment[]>}
 */
paymentSchema.statics.getSuccessful = function (filters = {}) {
  return this.find({
    status: 'success',
    ...filters,
  }).sort({ completedAt: -1 });
};

/**
 * Get failed payments
 * @param {Object} filters
 * @returns {Promise<Payment[]>}
 */
paymentSchema.statics.getFailed = function (filters = {}) {
  return this.find({
    status: 'failed',
    ...filters,
  }).sort({ failedAt: -1 });
};

/**
 * Get pending payments (for cleanup/retry)
 * @param {number} olderThanMinutes - Older than X minutes
 * @returns {Promise<Payment[]>}
 */
paymentSchema.statics.getPendingOld = function (olderThanMinutes = 15) {
  const cutoffTime = new Date(Date.now() - olderThanMinutes * 60 * 1000);

  return this.find({
    status: { $in: ['initiated', 'pending', 'processing'] },
    initiatedAt: { $lt: cutoffTime },
  });
};

/**
 * Get payment statistics for a date range
 * @param {Date} startDate
 * @param {Date} endDate
 * @returns {Promise<Object>}
 */
paymentSchema.statics.getStatistics = async function (startDate, endDate) {
  const stats = await this.aggregate([
    {
      $match: {
        createdAt: { $gte: startDate, $lte: endDate },
      },
    },
    {
      $group: {
        _id: '$status',
        count: { $sum: 1 },
        totalAmount: { $sum: '$amount' },
      },
    },
  ]);

  return stats;
};

const Payment = mongoose.model('Payment', paymentSchema);

module.exports = Payment;
