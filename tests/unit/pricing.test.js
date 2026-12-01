const PricingService = require('../../src/services/PricingService');
const config = require('../../src/config');

/** PricingService: NPR in, integer paisa inside, rounded once per component. */

const fakeShow = (seats, { basePrice = 400, pricing = {} } = {}) => ({
  seats,
  priceForSeat(seat) {
    return typeof pricing[seat.type] === 'number'
      ? pricing[seat.type]
      : Math.round(basePrice * (seat.priceMultiplier || 1));
  },
});

describe('PricingService.quote', () => {
  test('per-seat prices, 5% service fee, 13% VAT on subtotal + fee', () => {
    const show = fakeShow([
      { seatLabel: 'A1', type: 'regular', priceMultiplier: 1 },
      { seatLabel: 'B1', type: 'vip', priceMultiplier: 1.5 },
    ]);

    const quote = PricingService.quote(show, ['A1', 'B1']);

    expect(quote.seats).toEqual([
      { seatLabel: 'A1', type: 'regular', price: 400 },
      { seatLabel: 'B1', type: 'vip', price: 600 },
    ]);
    expect(quote.pricing).toEqual({ subtotal: 1000, serviceFee: 50, discount: 0, tax: 136.5, total: 1186.5 });
    expect(quote.rates).toEqual({ serviceFeePercent: 5, vatPercent: 13 });
  });

  test('rounds each component to the paisa', () => {
    const show = fakeShow([1, 2, 3].map((n) => ({ seatLabel: `A${n}`, type: 'regular' })), { basePrice: 333 });

    const { pricing } = PricingService.quote(show, ['A1', 'A2', 'A3']);

    // 999 + 49.95 = 1048.95; VAT 136.3635 → 136.36
    expect(pricing).toEqual({ subtotal: 999, serviceFee: 49.95, discount: 0, tax: 136.36, total: 1185.31 });
    expect(pricing.subtotal + pricing.serviceFee + pricing.tax).toBeCloseTo(pricing.total, 10);
  });

  test('a discount reduces the taxable amount and never goes below zero', () => {
    const show = fakeShow([{ seatLabel: 'A1', type: 'regular' }]);

    expect(PricingService.quote(show, ['A1'], { discount: 100 }).pricing).toEqual({
      subtotal: 400, serviceFee: 20, discount: 100, tax: 41.6, total: 361.6,
    });
    expect(PricingService.quote(show, ['A1'], { discount: 10000 }).pricing.total).toBe(0);
  });

  test('follows configured rates', () => {
    const original = { ...config.booking };
    Object.assign(config.booking, { serviceFeePercent: 0, vatPercent: 0 });
    try {
      const show = fakeShow([{ seatLabel: 'A1', type: 'regular' }]);
      expect(PricingService.quote(show, ['A1']).pricing.total).toBe(400);
    } finally {
      Object.assign(config.booking, original);
    }
  });

  test('rejects unknown seats', () => {
    expect(() => PricingService.quote(fakeShow([]), ['Z9'])).toThrow('Validation failed');
  });
});
