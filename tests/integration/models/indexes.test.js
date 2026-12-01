const models = require('../../../src/models');

/** Milestone 1, scope item 7: every index is defined once and builds cleanly. */

describe.each(Object.entries(models))('%s indexes', (name, Model) => {
  test('no index key pattern is defined twice', () => {
    const keyPatterns = Model.schema.indexes().map(([keys]) => JSON.stringify(keys));
    const duplicates = keyPatterns.filter((k, i) => keyPatterns.indexOf(k) !== i);

    expect(duplicates).toEqual([]);
  });

  test('syncIndexes builds them without errors', async () => {
    await expect(Model.syncIndexes()).resolves.toBeDefined();
  });
});
