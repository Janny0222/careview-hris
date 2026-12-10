import express from 'express';
import { DatabaseError } from 'sequelize';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { AppError } from '../src/utils/app-error.ts';
import { createApp } from '../src/app.ts';

describe('api skeleton', () => {
  it('GET /healthz returns ok', async () => {
    const res = await request(createApp({})).get('/healthz');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });

  it('404 uses error envelope with correlationId equal to X-Request-Id', async () => {
    const res = await request(createApp({})).get('/api/v1/nope');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
    expect(res.headers['x-request-id']).toBeTruthy();
    expect(res.body.error.correlationId).toBe(res.headers['x-request-id']);
  });

  it('honors an incoming UUID X-Request-Id and rejects non-UUIDs', async () => {
    const id = '0197a1b2-c3d4-7e5f-8a6b-1c2d3e4f5a6b';
    const ok = await request(createApp({})).get('/healthz').set('X-Request-Id', id);
    expect(ok.headers['x-request-id']).toBe(id);
    const bad = await request(createApp({})).get('/healthz').set('X-Request-Id', 'not-a-uuid');
    expect(bad.headers['x-request-id']).not.toBe('not-a-uuid');
  });

  it('AppError returns its status and code', async () => {
    const app = createApp({
      extraRoutes: (r: express.Router) =>
        r.get('/boom', () => {
          throw new AppError(422, 'CONFLICT', 'x');
        }),
    });
    const res = await request(app).get('/boom');
    expect(res.status).toBe(422);
    expect(res.body.error).toMatchObject({ code: 'CONFLICT', message: 'x' });
  });

  it.each([
    ['40P01', 'deadlock detected'],
    ['40001', 'could not serialize access due to concurrent update'],
  ])('a Postgres %s concurrency error returns 409 CONCURRENT_UPDATE', async (code, message) => {
    const app = createApp({
      extraRoutes: (r: express.Router) =>
        r.get('/boom', () => {
          const pgError = Object.assign(new Error(message), { code, sql: 'UPDATE x' });
          throw new DatabaseError(pgError as ConstructorParameters<typeof DatabaseError>[0]);
        }),
    });
    const res = await request(app).get('/boom');
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({
      code: 'CONCURRENT_UPDATE',
      message: 'Another change was saved at the same time. Please retry.',
    });
    expect(JSON.stringify(res.body)).not.toContain(message);
  });

  it('unknown errors return 500 INTERNAL without a stack', async () => {
    const app = createApp({
      extraRoutes: (r: express.Router) =>
        r.get('/boom', () => {
          throw new Error('secret internals');
        }),
    });
    const res = await request(app).get('/boom');
    expect(res.status).toBe(500);
    expect(res.body.error.code).toBe('INTERNAL');
    expect(JSON.stringify(res.body)).not.toMatch(/stack|secret internals|at /);
  });
});

describe('body parser errors', () => {
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  it('malformed JSON returns 400 VALIDATION_FAILED with a UUID correlationId', async () => {
    const res = await request(createApp({}))
      .post('/api/v1/x')
      .set('Content-Type', 'application/json')
      .send('{"a":');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
    expect(res.body.error.correlationId).toMatch(uuid);
    expect(res.headers['x-request-id']).toBe(res.body.error.correlationId);
  });

  it('body over 1mb returns 413', async () => {
    const res = await request(createApp({}))
      .post('/api/v1/x')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ a: 'x'.repeat(1024 * 1024 + 10) }));
    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe('PAYLOAD_TOO_LARGE');
    expect(res.body.error.correlationId).toMatch(uuid);
  });
});

describe('Cache-Control on the API', () => {
  it('every /api/v1 response is no-store (PII), including errors; /healthz is not', async () => {
    const app = createApp({});
    for (const res of [
      await request(app).get('/api/v1/auth/me'),
      await request(app).get('/api/v1/no-such-route'),
      await request(app).post('/api/v1/x').set('Content-Type', 'application/json').send('{'),
    ]) {
      expect(res.headers['cache-control']).toBe('no-store');
    }
    expect((await request(app).get('/healthz')).headers['cache-control']).toBeUndefined();
  });
});
