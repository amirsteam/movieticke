const request = require('supertest');
const SwaggerParser = require('@apidevtools/swagger-parser');
const createApp = require('../../src/app');
const config = require('../../src/config');
const { listRoutes, normalize } = require('../helpers/routes');

/** docs/openapi.yaml is valid, matches the registered routes exactly, and is served. */

const app = createApp();
const spec = createApp.loadOpenApi();

/** "METHOD /full/path" for every operation in the spec, params normalized to {} */
const specRoutes = () => {
  const methods = ['get', 'post', 'put', 'patch', 'delete'];
  const routes = [];
  Object.entries(spec.paths).forEach(([path, item]) => {
    const base = item.servers ? '' : config.apiPrefix;
    methods
      .filter((m) => item[m])
      .forEach((m) => routes.push(`${m.toUpperCase()} ${normalize(`${base}${path}`)}`));
  });
  return [...new Set(routes)].sort();
};

// The documentation UI itself is not an API endpoint
const appRoutes = () => listRoutes(app).filter((r) => !r.includes('/api-docs'));

test('is a valid OpenAPI 3 document', async () => {
  await expect(SwaggerParser.validate(JSON.parse(JSON.stringify(spec)))).resolves.toBeDefined();
});

test('documents every registered route', () => {
  const documented = new Set(specRoutes());

  expect(appRoutes().filter((route) => !documented.has(route))).toEqual([]);
});

test('documents no route that does not exist', () => {
  const registered = new Set(appRoutes());

  expect(specRoutes().filter((route) => !registered.has(route))).toEqual([]);
});

test('Swagger UI and the JSON spec are served outside production', async () => {
  const ui = await request(app).get('/api-docs/');
  const json = await request(app).get('/api-docs/openapi.json');

  expect(ui.status).toBe(200);
  expect(ui.text).toContain('swagger-ui');
  expect(json.body).toMatchObject({ openapi: '3.0.3', servers: [{ url: config.apiPrefix }] });
});

test('the docs are not served when disabled', async () => {
  const original = config.apiDocs.enabled;
  config.apiDocs.enabled = false;
  try {
    const res = await request(createApp()).get('/api-docs/openapi.json');
    expect(res.status).toBe(404);
  } finally {
    config.apiDocs.enabled = original;
  }
});
