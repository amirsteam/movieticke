/**
 * List every route registered on an Express 4 app as "METHOD /path", with path
 * parameters normalized to "{}" (so "/cinemas/:cinemaId/halls" → "/cinemas/{}/halls").
 * Used to check that docs/openapi.yaml documents every endpoint.
 */

// A router mounted with app.use('/x', router) keeps only a regexp, e.g.
// /^\/api\/v1\/?(?=\/|$)/i or /^\/((?:[^\/]+?))\/halls\/?(?=\/|$)/i
const mountPath = (regexp) => {
  if (regexp.fast_slash) return '';
  return regexp.source
    .replace(/^\^/, '')
    .replace(/\\\/\?\(\?=\\\/\|\$\)$/, '')
    .replace(/\\\//g, '/')
    .split('(?:/([^/]+?))').join('/{}')
    .split('(?:([^/]+?))').join('{}');
};

const normalize = (path) => path.replace(/:[A-Za-z_]+/g, '{}').replace(/\{[A-Za-z_]+\}/g, '{}').replace(/\/$/, '') || '/';

const listRoutes = (app) => {
  const routes = [];
  const walk = (stack, prefix) => {
    stack.forEach((layer) => {
      if (layer.route) {
        Object.keys(layer.route.methods)
          .filter((method) => method !== '_all')
          .forEach((method) => routes.push(`${method.toUpperCase()} ${normalize(prefix + layer.route.path)}`));
      } else if (layer.name === 'router' && layer.handle.stack) {
        walk(layer.handle.stack, prefix + mountPath(layer.regexp));
      }
    });
  };
  walk(app._router.stack, '');
  return [...new Set(routes)].sort();
};

module.exports = { listRoutes, normalize };
