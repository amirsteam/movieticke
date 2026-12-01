const config = require('../config');
const { ValidationError } = require('../utils/errors');

/**
 * Pricing: the one place that turns seats into money, so bookings, payments, refunds
 * and reports agree.
 *
 * Amounts are NPR. Internally everything is integer paisa (1 NPR = 100 paisa) and
 * rounded once per component (half up); results are NPR numbers with at most 2 decimals.
 *
 *   seat price  = show.priceForSeat(seat)          (show pricing[type], or basePrice × multiplier)
 *   subtotal    = Σ seat prices
 *   serviceFee  = subtotal × SERVICE_FEE_PERCENT
 *   tax (VAT)   = (subtotal + serviceFee − discount) × VAT_PERCENT
 *   total       = subtotal + serviceFee − discount + tax
 */

const toPaisa = (npr) => Math.round(Number(npr) * 100);
const toNpr = (paisa) => paisa / 100;
const percentOf = (paisa, percent) => Math.round((paisa * percent) / 100);

class PricingService {
  /**
   * Price a selection of seats of a show
   * @param {Show} show - with seats
   * @param {string[]} seatLabels
   * @param {{discount?: number}} [options] - discount in NPR (promocodes, later)
   * @returns {{seats: Array<{seatLabel: string, type: string, price: number}>,
   *   pricing: {subtotal: number, serviceFee: number, discount: number, tax: number, total: number},
   *   rates: {serviceFeePercent: number, vatPercent: number}, currency: 'NPR'}}
   */
  quote(show, seatLabels, { discount = 0 } = {}) {
    const byLabel = new Map(show.seats.map((seat) => [seat.seatLabel, seat]));
    const unknown = seatLabels.filter((label) => !byLabel.has(label));
    if (unknown.length) {
      throw new ValidationError('Validation failed', [
        { field: 'seatLabels', message: `Unknown seats: ${unknown.join(', ')}` },
      ]);
    }

    const seats = seatLabels.map((label) => {
      const seat = byLabel.get(label);
      return { seatLabel: label, type: seat.type || 'regular', price: show.priceForSeat(seat) };
    });

    const { serviceFeePercent, vatPercent } = config.booking;
    const subtotal = seats.reduce((sum, seat) => sum + toPaisa(seat.price), 0);
    const serviceFee = percentOf(subtotal, serviceFeePercent);
    const discountPaisa = Math.min(toPaisa(discount), subtotal + serviceFee);
    const taxable = subtotal + serviceFee - discountPaisa;
    const tax = percentOf(taxable, vatPercent);

    return {
      seats,
      pricing: {
        subtotal: toNpr(subtotal),
        serviceFee: toNpr(serviceFee),
        discount: toNpr(discountPaisa),
        tax: toNpr(tax),
        total: toNpr(taxable + tax),
      },
      rates: { serviceFeePercent, vatPercent },
      currency: 'NPR',
    };
  }
}

module.exports = new PricingService();
module.exports.toPaisa = toPaisa;
