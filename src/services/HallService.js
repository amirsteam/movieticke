const HallRepository = require('../repositories/HallRepository');
const CinemaRepository = require('../repositories/CinemaRepository');
const AuditService = require('./AuditService');
const Hall = require('../models/Hall.model');
const {
  ConflictError,
  NotFoundError,
  ValidationError,
} = require('../utils/errors');

const isDuplicateHallNumber = (error) =>
  Boolean(error && error.code === 11000 && error.keyPattern && error.keyPattern.hallNumber);

const rowOrder = (row) => {
  const index = Hall.ROW_LETTERS.indexOf(row[0]);
  return index * 100 + (row.length > 1 ? Hall.ROW_LETTERS.indexOf(row[1]) + 1 : 0);
};

/**
 * Halls of a cinema (admin or the cinema's manager; access is checked by canManageCinema).
 *
 * Shows copy a hall's active seats when they are created (Milestone 5), so a layout
 * change never alters existing shows. It is refused while an upcoming show already has
 * locked or booked seats; otherwise responses report how many upcoming shows keep the
 * previous layout.
 */
class HallService {
  async listHalls(cinemaId, { includeInactive }) {
    const criteria = { cinema: cinemaId };
    if (!includeInactive) criteria.isActive = { $ne: false };
    // includeInactive on the query: halls under maintenance are hidden by default otherwise
    return HallRepository.findAll(criteria, {
      includeInactive: true,
      sort: { hallNumber: 1 },
      select: '-seatLayout.seats',
    });
  }

  async getHall(cinemaId, hallId) {
    const hall = await HallRepository.findInCinema(cinemaId, hallId);
    if (!hall) throw new NotFoundError('Hall not found');
    return hall;
  }

  /**
   * Create a hall from a generated layout ({ rows, columns, seatType, rowTypes,
   * typeMultipliers, aisles }) or an explicit seats array.
   */
  async createHall(context, cinemaId, { layout, seats, aisles, ...data }) {
    await CinemaRepository.findById(cinemaId); // 404 for an unknown or inactive cinema
    await this.ensureHallNumberFree(cinemaId, data.hallNumber);

    const seatLayout = layout
      ? Hall.generateSeatLayout(layout.rows, layout.columns, layout)
      : this.layoutFromSeats(seats, aisles);

    let hall;
    try {
      hall = await HallRepository.create({ ...data, cinema: cinemaId, capacity: 1, seatLayout });
    } catch (error) {
      if (isDuplicateHallNumber(error)) throw this.hallNumberConflict(data.hallNumber);
      throw error;
    }

    await AuditService.record(context, 'hall.create', { type: 'Hall', id: hall._id }, {
      cinema: cinemaId,
      hallNumber: hall.hallNumber,
      capacity: hall.capacity,
    });
    return hall;
  }

  /** Metadata only (name, number, type, prices, features); seats go through updateSeats */
  async updateHall(context, cinemaId, hallId, updates) {
    const hall = await this.getHall(cinemaId, hallId);
    if (updates.hallNumber !== undefined && updates.hallNumber !== hall.hallNumber) {
      await this.ensureHallNumberFree(cinemaId, updates.hallNumber, hallId);
    }

    hall.set(updates);
    try {
      await hall.save();
    } catch (error) {
      if (isDuplicateHallNumber(error)) throw this.hallNumberConflict(updates.hallNumber);
      throw error;
    }

    await AuditService.record(context, 'hall.update', { type: 'Hall', id: hallId }, {
      fields: Object.keys(updates),
    });
    return hall;
  }

  /**
   * Change type, priceMultiplier and/or isActive of seats by label.
   * @returns {Promise<{hall: Hall, upcomingShowsWithPreviousLayout: number}>}
   */
  async updateSeats(context, cinemaId, hallId, { seats }) {
    const hall = await this.getHall(cinemaId, hallId);
    await this.ensureLayoutChangeable(hallId);

    const byLabel = new Map(hall.seatLayout.seats.map((seat) => [seat.seatLabel, seat]));
    const unknown = seats.filter((s) => !byLabel.has(s.seatLabel)).map((s) => s.seatLabel);
    if (unknown.length) {
      throw new ValidationError('Validation failed', [
        { field: 'seats', message: `Unknown seats: ${unknown.join(', ')}` },
      ]);
    }

    seats.forEach(({ seatLabel, ...changes }) => {
      byLabel.get(seatLabel).set(changes);
    });
    if (!hall.seatLayout.seats.some((seat) => seat.isActive)) {
      throw new ValidationError('Validation failed', [
        { field: 'seats', message: 'A hall needs at least one active seat' },
      ]);
    }
    await hall.save();

    await AuditService.record(context, 'hall.seats_update', { type: 'Hall', id: hallId }, {
      seats: seats.map((s) => s.seatLabel),
      capacity: hall.capacity,
    });
    return {
      hall,
      upcomingShowsWithPreviousLayout: await HallRepository.countFutureShows(hallId),
    };
  }

  /**
   * Put a hall under maintenance (hidden from default queries) or back in service.
   * @returns {Promise<{hall: Hall, upcomingShows: number}>}
   */
  async setMaintenance(context, cinemaId, hallId, isMaintenance) {
    const hall = await this.getHall(cinemaId, hallId);
    if (hall.isMaintenance !== isMaintenance) {
      hall.isMaintenance = isMaintenance;
      await hall.save();
      await AuditService.record(context, 'hall.maintenance', { type: 'Hall', id: hallId }, {
        isMaintenance,
      });
    }
    return { hall, upcomingShows: await HallRepository.countFutureShows(hallId) };
  }

  /** Soft delete. Refused while the hall has upcoming shows. Idempotent. */
  async deleteHall(context, cinemaId, hallId) {
    const hall = await this.getHall(cinemaId, hallId);
    if (!hall.isActive) return;

    const upcoming = await HallRepository.countFutureShows(hallId);
    if (upcoming > 0) {
      throw new ConflictError(`Cannot delete: the hall has ${upcoming} upcoming show(s)`);
    }
    hall.isActive = false;
    await hall.save();
    await AuditService.record(context, 'hall.delete', { type: 'Hall', id: hallId }, {
      isActive: { from: true, to: false },
    });
  }

  /**
   * Seat map for rendering: one entry per row, `columns` slots per row (null where the
   * layout has no seat), each seat with its type, active flag and default price.
   */
  async getLayout(cinemaId, hallId) {
    const hall = await this.getHall(cinemaId, hallId);
    const { seats, columns, aisles } = hall.seatLayout;

    const rows = [...new Set(seats.map((s) => s.row))].sort((a, b) => rowOrder(a) - rowOrder(b));
    const width = Math.max(columns, ...seats.map((s) => s.number));
    const byType = {};
    seats.forEach((s) => {
      if (s.isActive) byType[s.type] = (byType[s.type] || 0) + 1;
    });

    return {
      hall: { _id: hall._id, name: hall.name, hallNumber: hall.hallNumber, type: hall.type },
      rows: rows.length,
      columns: width,
      aisles,
      grid: rows.map((row) => ({
        row,
        seats: Array.from({ length: width }, (_, i) => {
          const seat = seats.find((s) => s.row === row && s.number === i + 1);
          return seat
            ? {
              seatLabel: seat.seatLabel,
              number: seat.number,
              type: seat.type,
              isActive: seat.isActive,
              priceMultiplier: seat.priceMultiplier,
              price: this.seatPrice(hall, seat),
            }
            : null;
        }),
      })),
      summary: { totalSeats: seats.length, activeSeats: hall.capacity, byType },
    };
  }

  // =====================================
  // Helpers
  // =====================================

  /** Hall default price of a seat: pricing[type] if set, else basePrice × multiplier */
  seatPrice(hall, seat) {
    const typePrice = hall.pricing && hall.pricing[seat.type];
    return typeof typePrice === 'number'
      ? typePrice
      : Math.round(hall.basePrice * (seat.priceMultiplier || 1));
  }

  layoutFromSeats(seats, aisles = []) {
    const labels = seats.map((s) => s.seatLabel || `${s.row}${s.number}`);
    const duplicates = [...new Set(labels.filter((l, i) => labels.indexOf(l) !== i))];
    if (duplicates.length) {
      throw new ValidationError('Validation failed', [
        { field: 'seats', message: `Duplicate seats: ${duplicates.join(', ')}` },
      ]);
    }
    if (!seats.some((s) => s.isActive !== false)) {
      throw new ValidationError('Validation failed', [
        { field: 'seats', message: 'A hall needs at least one active seat' },
      ]);
    }
    return {
      rows: new Set(seats.map((s) => s.row)).size,
      columns: Math.max(...seats.map((s) => s.number)),
      seats: seats.map((s, i) => ({ ...s, seatLabel: labels[i] })),
      aisles,
    };
  }

  async ensureHallNumberFree(cinemaId, hallNumber, exceptHallId) {
    if (await HallRepository.hallNumberTaken(cinemaId, hallNumber, exceptHallId)) {
      throw this.hallNumberConflict(hallNumber);
    }
  }

  hallNumberConflict(hallNumber) {
    return new ConflictError(`Hall number ${hallNumber} already exists in this cinema`);
  }

  async ensureLayoutChangeable(hallId) {
    const taken = await HallRepository.countFutureShowsWithSeatsTaken(hallId);
    if (taken > 0) {
      throw new ConflictError(
        `Cannot change the seat layout: ${taken} upcoming show(s) already have locked or booked seats`
      );
    }
  }
}

module.exports = new HallService();
