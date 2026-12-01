/**
 * Model Index
 * Central export point for all Mongoose models
 * Provides clean imports throughout the application
 */

const User = require('./User.model');
const Movie = require('./Movie.model');
const Cinema = require('./Cinema.model');
const Hall = require('./Hall.model');
const Show = require('./Show.model');
const Booking = require('./Booking.model');
const Payment = require('./Payment.model');
const AuditLog = require('./AuditLog.model');

module.exports = {
  User,
  Movie,
  Cinema,
  Hall,
  Show,
  Booking,
  Payment,
  AuditLog,
};
