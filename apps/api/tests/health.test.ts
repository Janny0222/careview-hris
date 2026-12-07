import express from 'express';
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
