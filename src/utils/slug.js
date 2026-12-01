/**
 * URL slug from a (Latin-script) title: lowercase ASCII letters/digits joined by single
 * hyphens, at most `maxLength` characters. Diacritics are stripped (Café → cafe).
 * Returns `fallback` when nothing usable remains (e.g. a Devanagari-only title).
 *
 * @param {string} text
 * @param {{maxLength?: number, fallback?: string}} [options]
 * @returns {string}
 */
const slugify = (text, { maxLength = 80, fallback = 'item' } = {}) => {
  const slug = String(text || '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxLength)
    .replace(/-+$/g, '');
  return slug || fallback;
};

/** Slug format accepted in URLs: a-z, 0-9 and single hyphens. */
const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

module.exports = { slugify, SLUG_PATTERN };
