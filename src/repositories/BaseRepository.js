const { NotFoundError } = require('../utils/errors');

/**
 * Options every read/count method accepts:
 * - includeInactive: true → bypass the soft-delete filter (see models/plugins/softDelete.js)
 * - populate, select, sort, limit, skip, lean (where they make sense)
 */
const queryOptions = (options) => (options.includeInactive ? { includeInactive: true } : {});

/**
 * Base Repository implementing common CRUD operations
 * All specific repositories should extend this class
 * Implements Repository Pattern for data access abstraction
 */
class BaseRepository {
  constructor(model) {
    if (!model) {
      throw new Error('Model is required for BaseRepository');
    }
    this.model = model;
  }

  /**
   * Create a new document
   * @param {Object} data - Document data
   * @returns {Promise<Object>} Created document
   */
  async create(data) {
    const document = await this.model.create(data);
    return document;
  }

  /**
   * Find document by ID
   * @param {string} id - Document ID
   * @param {Object} options - Query options (populate, select)
   * @returns {Promise<Object>} Found document
   * @throws {NotFoundError} if document not found
   */
  async findById(id, options = {}) {
    let query = this.model.findById(id).setOptions(queryOptions(options));

    if (options.populate) {
      query = query.populate(options.populate);
    }

    if (options.select) {
      query = query.select(options.select);
    }

    const document = await query.exec();

    if (!document) {
      throw new NotFoundError(`${this.model.modelName} not found`);
    }

    return document;
  }

  /**
   * Find one document by criteria
   * @param {Object} criteria - Search criteria
   * @param {Object} options - Query options
   * @returns {Promise<Object|null>} Found document or null
   */
  async findOne(criteria, options = {}) {
    let query = this.model.findOne(criteria).setOptions(queryOptions(options));

    if (options.populate) {
      query = query.populate(options.populate);
    }

    if (options.select) {
      query = query.select(options.select);
    }

    return query.exec();
  }

  /**
   * Find all documents matching criteria
   * @param {Object} criteria - Search criteria
   * @param {Object} options - Query options (sort, limit, skip, populate)
   * @returns {Promise<Array>} Array of documents
   */
  async findAll(criteria = {}, options = {}) {
    let query = this.model.find(criteria).setOptions(queryOptions(options));

    if (options.sort) {
      query = query.sort(options.sort);
    }

    if (options.limit) {
      query = query.limit(options.limit);
    }

    if (options.skip) {
      query = query.skip(options.skip);
    }

    if (options.populate) {
      query = query.populate(options.populate);
    }

    if (options.select) {
      query = query.select(options.select);
    }

    return query.exec();
  }

  /**
   * Update document by ID
   * @param {string} id - Document ID
   * @param {Object} data - Update data
   * @param {Object} options - Query options
   * @returns {Promise<Object>} Updated document
   * @throws {NotFoundError} if document not found
   */
  async updateById(id, data, options = {}) {
    const { includeInactive, ...updateOptions } = { new: true, runValidators: true, ...options };
    const document = await this.model
      .findByIdAndUpdate(id, data, updateOptions)
      .setOptions(queryOptions({ includeInactive }));

    if (!document) {
      throw new NotFoundError(`${this.model.modelName} not found`);
    }

    return document;
  }

  /**
   * Update one document by criteria
   * @param {Object} criteria - Search criteria
   * @param {Object} data - Update data
   * @param {Object} options - Query options
   * @returns {Promise<Object>} Updated document
   */
  async updateOne(criteria, data, options = { new: true, runValidators: true }) {
    return this.model.findOneAndUpdate(criteria, data, options);
  }

  /**
   * Delete document by ID
   * @param {string} id - Document ID
   * @returns {Promise<Object>} Deleted document
   * @throws {NotFoundError} if document not found
   */
  async deleteById(id) {
    const document = await this.model.findByIdAndDelete(id);

    if (!document) {
      throw new NotFoundError(`${this.model.modelName} not found`);
    }

    return document;
  }

  /**
   * Delete one document by criteria
   * @param {Object} criteria - Search criteria
   * @returns {Promise<Object>} Deleted document
   */
  async deleteOne(criteria) {
    return this.model.findOneAndDelete(criteria);
  }

  /**
   * Count documents matching criteria
   * @param {Object} criteria - Search criteria
   * @returns {Promise<number>} Count of documents
   */
  async count(criteria = {}, options = {}) {
    return this.model.countDocuments(criteria).setOptions(queryOptions(options));
  }

  /**
   * Check if document exists
   * @param {Object} criteria - Search criteria
   * @returns {Promise<boolean>} True if exists
   */
  async exists(criteria, options = {}) {
    const count = await this.count(criteria, options);
    return count > 0;
  }

  /**
   * Paginate documents
   * @param {Object} criteria - Search criteria
   * @param {Object} options - Pagination options (page, limit, sort)
   * @returns {Promise<Object>} Paginated results with metadata
   */
  async paginate(criteria = {}, options = {}) {
    const page = parseInt(options.page, 10) || 1;
    const limit = parseInt(options.limit, 10) || 10;
    const skip = (page - 1) * limit;

    const findOptions = {
      ...options,
      skip,
      limit,
    };

    // Same criteria and soft-delete option for both, so `total` matches `data`.
    const [data, total] = await Promise.all([
      this.findAll(criteria, findOptions),
      this.count(criteria, options),
    ]);

    const totalPages = Math.ceil(total / limit);

    return {
      data,
      pagination: {
        page,
        limit,
        total,
        totalPages,
        hasNextPage: page < totalPages,
        hasPrevPage: page > 1,
      },
    };
  }
}

module.exports = BaseRepository;
