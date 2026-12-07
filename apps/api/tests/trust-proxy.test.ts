import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { parseEnv } from '../src/config/env.ts';

function appWith(trustProxy: string | undefined): express.Express {
  return createApp({
    env: parseEnv({ ...process.env, TRUST_PROXY: trustProxy }),
    extraRoutes: (r) => r.get('/whoami', (req, res) => void res.json({ ip: req.ip })),
  });
}

describe('TRUST_PROXY', () => {
  it('parses unset/false as false, digits as a hop count, true as true, other text as-is', () => {
    const base = { ...process.env, TRUST_PROXY: undefined };
    expect(parseEnv(base).TRUST_PROXY).toBe(false);
    expect(parseEnv({ ...base, TRUST_PROXY: 'false' }).TRUST_PROXY).toBe(false);
    expect(parseEnv({ ...base, TRUST_PROXY: '1' }).TRUST_PROXY).toBe(1);
    expect(parseEnv({ ...base, TRUST_PROXY: 'true' }).TRUST_PROXY).toBe(true);
    expect(parseEnv({ ...base, TRUST_PROXY: 'loopback, 10.0.0.0/8' }).TRUST_PROXY).toBe(
      'loopback, 10.0.0.0/8',
    );
  });

  it('by default ignores X-Forwarded-For', async () => {
    const res = await request(appWith(undefined))
      .get('/whoami')
      .set('X-Forwarded-For', '203.0.113.7');
    expect(res.body.ip).not.toBe('203.0.113.7');
  });

  it('with one trusted hop, X-Forwarded-For drives req.ip', async () => {
    const res = await request(appWith('1')).get('/whoami').set('X-Forwarded-For', '203.0.113.7');
    expect(res.body.ip).toBe('203.0.113.7');
  });
});
