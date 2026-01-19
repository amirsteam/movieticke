const { NotFoundError } = require('../utils/errors');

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
    let query = this.model.findById(id);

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
    let query = this.model.findOne(criteria);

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
    let query = this.model.find(criteria);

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
  async updateById(id, data, options = { new: true, runValidators: true }) {
    const document = await this.model.findByIdAndUpdate(id, data, options);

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
  async count(criteria = {}) {
    return this.model.countDocuments(criteria);
  }

  /**
   * Check if document exists
   * @param {Object} criteria - Search criteria
   * @returns {Promise<boolean>} True if exists
   */
  async exists(criteria) {
    const count = await this.model.countDocuments(criteria);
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

    const queryOptions = {
      ...options,
      skip,
      limit,
    };

    const [data, total] = await Promise.all([
      this.findAll(criteria, queryOptions),
      this.count(criteria),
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
