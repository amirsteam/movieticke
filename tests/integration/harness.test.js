const request = require('supertest');
const mongoose = require('mongoose');
const createApp = require('../../src/app');
const { expectError } = require('../helpers');

const app = createApp();

describe('test harness', () => {
  test('GET /health responds without a server listening', async () => {
    const res = await request(app).get('/health');

    expect(res.status).toBe(200);
    expect(res.body.environment).toBe('test');
  });

  test('GET /api/v1 lists the API root', async () => {
    const res = await request(app).get('/api/v1');

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
  });

  test('unknown routes return 404', async () => {
    const res = await request(app).get('/api/v1/does-not-exist');

    expectError(res, 404);
  });

  describe('database', () => {
    const collection = () => mongoose.connection.collection('harness_items');

    test('writes are visible within a test', async () => {
      await collection().insertOne({ name: 'first' });

      expect(await collection().countDocuments()).toBe(1);
    });

    test('collections are emptied between tests', async () => {
      expect(await collection().countDocuments()).toBe(0);
    });

    test('multi-document transactions commit on the replica set', async () => {
      await collection().insertOne({ name: 'existing' });

      const session = await mongoose.startSession();
      try {
        await session.withTransaction(async () => {
          await collection().insertOne({ name: 'a' }, { session });
          await collection().insertOne({ name: 'b' }, { session });
        });
      } finally {
        await session.endSession();
      }

      expect(await collection().countDocuments()).toBe(3);
    });

    test('aborted transactions roll back', async () => {
      const session = await mongoose.startSession();
      try {
        await expect(
          session.withTransaction(async () => {
            await collection().insertOne({ name: 'rolled-back' }, { session });
            throw new Error('abort');
          })
        ).rejects.toThrow('abort');
      } finally {
        await session.endSession();
      }

      expect(await collection().countDocuments()).toBe(0);
    });
  });
});
