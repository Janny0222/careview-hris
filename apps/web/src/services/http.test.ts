import { http as mswHttp, HttpResponse } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import { meQueryKey } from '@/features/auth/api';
import { makeMe } from '@/test/fixtures';
import { server } from '@/test/server';
import { http, setUnauthorizedHandler } from './http';

const unauthorized = () =>
  HttpResponse.json(
    { error: { code: 'UNAUTHENTICATED', message: 'Authentication required', correlationId: 'c' } },
    { status: 401 },
  );

const emptyList = { data: [], meta: { page: 1, pageSize: 25, total: 0 } };

afterEach(() => {
  setUnauthorizedHandler(null);
});

describe('http', () => {
  it('uses the /api/v1 base and sends cookies', () => {
    expect(http.defaults.baseURL).toBe('/api/v1');
    expect(http.defaults.withCredentials).toBe(true);
  });

  it('copies the cv_csrf cookie into X-CSRF-Token on mutating requests only', async () => {
    document.cookie = 'cv_csrf=csrf-token-123; path=/';
    const seen: Record<string, string | null> = {};
    server.use(
      mswHttp.put('/api/v1/company', ({ request }) => {
        seen.put = request.headers.get('x-csrf-token');
        return HttpResponse.json({ ok: true });
      }),
      mswHttp.get('/api/v1/company', ({ request }) => {
        seen.get = request.headers.get('x-csrf-token');
        return HttpResponse.json({ ok: true });
      }),
    );

    await http.put('/company', { version: 1 });
    await http.get('/company');

    expect(seen.put).toBe('csrf-token-123');
    expect(seen.get).toBeNull();
  });

  it('refreshes once and retries the request after a 401', async () => {
    let meCalls = 0;
    let refreshCalls = 0;
    server.use(
      mswHttp.get('/api/v1/auth/me', () => {
        meCalls += 1;
        return meCalls === 1 ? unauthorized() : HttpResponse.json({ id: 'u1' });
      }),
      mswHttp.post('/api/v1/auth/refresh', () => {
        refreshCalls += 1;
        return HttpResponse.json({ refreshed: true });
      }),
    );

    const res = await http.get('/auth/me');

    expect(res.data).toEqual({ id: 'u1' });
    expect(refreshCalls).toBe(1);
    expect(meCalls).toBe(2);
  });

  it('shares a single refresh between concurrent 401s', async () => {
    let refreshCalls = 0;
    let refreshed = false;
    let firstTries = 0;
    let releaseRefresh!: () => void;
    const refreshGate = new Promise<void>((resolve) => {
      releaseRefresh = resolve;
    });
    const guarded = () => {
      if (refreshed) return HttpResponse.json(emptyList);
      firstTries += 1;
      return unauthorized();
    };
    server.use(
      mswHttp.get('/api/v1/users', guarded),
      mswHttp.get('/api/v1/roles', guarded),
      mswHttp.post('/api/v1/auth/refresh', async () => {
        refreshCalls += 1;
        await refreshGate;
        refreshed = true;
        return HttpResponse.json({ refreshed: true });
      }),
    );

    const both = Promise.all([http.get('/users'), http.get('/roles')]);
    // Hold the refresh open until both requests have had their 401.
    await vi.waitFor(() => expect(firstTries).toBe(2));
    releaseRefresh();
    const [users, roles] = await both;

    expect(refreshCalls).toBe(1);
    expect(users.status).toBe(200);
    expect(roles.status).toBe(200);
  });

  it('calls the unauthorized handler when the refresh fails', async () => {
    const onUnauthorized = vi.fn();
    setUnauthorizedHandler(onUnauthorized);
    server.use(
      mswHttp.get('/api/v1/auth/me', unauthorized),
      mswHttp.post('/api/v1/auth/refresh', unauthorized),
    );

    await expect(http.get('/auth/me')).rejects.toMatchObject({ response: { status: 401 } });
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });

  it('calls the unauthorized handler when the retry is still a 401', async () => {
    const onUnauthorized = vi.fn();
    setUnauthorizedHandler(onUnauthorized);
    let meCalls = 0;
    server.use(
      mswHttp.get('/api/v1/auth/me', () => {
        meCalls += 1;
        return unauthorized();
      }),
      mswHttp.post('/api/v1/auth/refresh', () => HttpResponse.json({ refreshed: true })),
    );

    await expect(http.get('/auth/me')).rejects.toMatchObject({ response: { status: 401 } });
    expect(meCalls).toBe(2);
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });

  it('does not refresh, replay or sign out on a 401 MFA_INVALID from enroll/confirm', async () => {
    const queryClient = new QueryClient();
    const me = makeMe(['SUPER_ADMIN']);
    queryClient.setQueryData(meQueryKey, me);
    // The same handler the app's providers register.
    setUnauthorizedHandler(() => queryClient.setQueryData(meQueryKey, null));
    let confirmCalls = 0;
    let refreshCalls = 0;
    server.use(
      mswHttp.post('/api/v1/auth/mfa/enroll/confirm', () => {
        confirmCalls += 1;
        return HttpResponse.json(
          { error: { code: 'MFA_INVALID', message: 'Invalid verification code', correlationId: 'c' } },
          { status: 401 },
        );
      }),
      mswHttp.post('/api/v1/auth/refresh', () => {
        refreshCalls += 1;
        return HttpResponse.json({ refreshed: true });
      }),
    );

    await expect(http.post('/auth/mfa/enroll/confirm', { code: '123456' })).rejects.toMatchObject({
      response: { status: 401 },
    });
    expect(confirmCalls).toBe(1);
    expect(refreshCalls).toBe(0);
    expect(queryClient.getQueryData(meQueryKey)).toEqual(me);
  });

  it('still refreshes exactly once on a 401 UNAUTHENTICATED', async () => {
    let calls = 0;
    let refreshCalls = 0;
    server.use(
      mswHttp.post('/api/v1/auth/mfa/enroll/confirm', () => {
        calls += 1;
        return calls === 1 ? unauthorized() : HttpResponse.json({ recoveryCodes: [] });
      }),
      mswHttp.post('/api/v1/auth/refresh', () => {
        refreshCalls += 1;
        return HttpResponse.json({ refreshed: true });
      }),
    );

    const res = await http.post('/auth/mfa/enroll/confirm', { code: '123456' });
    expect(res.data).toEqual({ recoveryCodes: [] });
    expect(refreshCalls).toBe(1);
    expect(calls).toBe(2);
  });

  it.each(['/auth/login', '/auth/logout', '/auth/refresh', '/auth/mfa/verify-login'])(
    'never refreshes on a 401 from %s',
    async (path) => {
      const onUnauthorized = vi.fn();
      setUnauthorizedHandler(onUnauthorized);
      let refreshCalls = 0;
      server.use(
        mswHttp.post(`/api/v1${path}`, () => {
          if (path === '/auth/refresh') refreshCalls += 1;
          return unauthorized();
        }),
      );
      if (path !== '/auth/refresh') {
        server.use(
          mswHttp.post('/api/v1/auth/refresh', () => {
            refreshCalls += 1;
            return HttpResponse.json({ refreshed: true });
          }),
        );
      }

      await expect(http.post(path, {})).rejects.toMatchObject({ response: { status: 401 } });
      expect(refreshCalls).toBe(path === '/auth/refresh' ? 1 : 0);
      expect(onUnauthorized).not.toHaveBeenCalled();
    },
  );
});
