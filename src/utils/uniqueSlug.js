const { ConflictError } = require('./errors');

const isSlugConflict = (error) =>
  Boolean(error && error.code === 11000 && error.keyPattern && error.keyPattern.slug);

/**
 * First free slug for `base`: base, then base-2, base-3, ... `currentSlug` (the
 * document's own slug) is kept when it already belongs to this base.
 * @param {string} base
 * @param {string[]} taken - slugs equal to base or base-<n>, excluding currentSlug
 * @param {string} [currentSlug]
 * @returns {string}
 */
const nextFreeSlug = (base, taken, currentSlug) => {
  if (currentSlug && (currentSlug === base || new RegExp(`^${base}-\\d+$`).test(currentSlug))) {
    return currentSlug;
  }
  if (!taken.includes(base)) return base;
  const suffixes = taken.map((s) => Number(s.slice(base.length + 1)) || 1);
  return `${base}-${Math.max(1, ...suffixes) + 1}`;
};

/**
 * Run `write(slug)` with the first free slug, retrying with the next suffix if a
 * concurrent write took it first (unique index violation on `slug`).
 *
 * @param {Object} params
 * @param {string} params.base - slugified base, e.g. slugify(title)
 * @param {(base: string) => Promise<string[]>} params.findTaken - slugs matching base or base-<n>
 * @param {(slug: string) => Promise<T>} params.write - the create/save using the slug
 * @param {string} [params.currentSlug] - the document's own slug (on update)
 * @param {number} [params.attempts=5]
 * @returns {Promise<T>}
 * @template T
 */
const withUniqueSlug = async ({ base, findTaken, write, currentSlug, attempts = 5 }) => {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const taken = (await findTaken(base)).filter((s) => s !== currentSlug);
    try {
      return await write(nextFreeSlug(base, taken, currentSlug));
    } catch (error) {
      if (!isSlugConflict(error)) throw error;
    }
  }
  throw new ConflictError('Could not generate a unique slug, please retry');
};

module.exports = { withUniqueSlug, nextFreeSlug };
