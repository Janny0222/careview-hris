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
  it('parses unset/false as false, digits as a hop count, and IP/CIDR lists', () => {
    const base = { ...process.env, TRUST_PROXY: undefined };
    expect(parseEnv(base).TRUST_PROXY).toBe(false);
    expect(parseEnv({ ...base, TRUST_PROXY: 'false' }).TRUST_PROXY).toBe(false);
    expect(parseEnv({ ...base, TRUST_PROXY: '1' }).TRUST_PROXY).toBe(1);
    expect(parseEnv({ ...base, TRUST_PROXY: 'loopback, 10.0.0.0/8,::1' }).TRUST_PROXY).toBe(
      'loopback, 10.0.0.0/8, ::1',
    );
  });

  it('rejects true (trust every hop) and malformed entries', () => {
    const base = { ...process.env, TRUST_PROXY: undefined };
    for (const bad of ['true', '10.0.0.0/33', 'nginx', '1.2.3.4/8/1', '1,2']) {
      expect(() => parseEnv({ ...base, TRUST_PROXY: bad }), bad).toThrow(/TRUST_PROXY/);
    }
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
