/**
 * Soft delete: find* queries and countDocuments hide documents with isActive: false
 * (plus `extraFilter`, e.g. Hall hides halls under maintenance) unless the query sets
 * the option { includeInactive: true }:
 *
 *   Model.findById(id).setOptions({ includeInactive: true })
 *   Model.countDocuments(filter).setOptions({ includeInactive: true })
 *
 * Covers findOneAndUpdate/findByIdAndUpdate too. updateOne/updateMany/aggregate are NOT
 * filtered: state the condition explicitly there.
 *
 * @param {import('mongoose').Schema} schema
 * @param {{ extraFilter?: Object }} [options]
 */
const softDelete = (schema, { extraFilter = {} } = {}) => {
  function hideInactive() {
    if (!this.getOptions().includeInactive) {
      // where() merges conditions without changing the query's operation.
      this.where({ isActive: { $ne: false }, ...extraFilter });
    }
  }

  schema.pre(/^find/, hideInactive);
  schema.pre('countDocuments', hideInactive);
};

module.exports = softDelete;
