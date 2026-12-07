import { screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { routes } from '@/app/router';
import { makeMe } from '@/test/fixtures';
import { renderRoutes } from '@/test/render';
import { server } from '@/test/server';

const unauthorized = () =>
  HttpResponse.json(
    { error: { code: 'UNAUTHENTICATED', message: 'Authentication required', correlationId: 'c' } },
    { status: 401 },
  );

describe('RequireAuth', () => {
  it('sends a signed-out user to /login with the return URL', async () => {
    server.use(
      http.get('/api/v1/auth/me', unauthorized),
      http.post('/api/v1/auth/refresh', unauthorized),
    );
    const { router } = renderRoutes(routes, { initialEntries: ['/hr/users?status=ACTIVE'] });

    expect(await screen.findByRole('heading', { level: 1, name: 'Sign in' })).toBeVisible();
    expect(router.state.location.pathname).toBe('/login');
    expect(router.state.location.search).toBe(`?next=${encodeURIComponent('/hr/users?status=ACTIVE')}`);
  });

  it('sends a session that must enroll in MFA to the enrollment page', async () => {
    server.use(
      http.get('/api/v1/auth/me', () =>
        HttpResponse.json(
          {
            error: {
              code: 'MFA_ENROLLMENT_REQUIRED',
              message: 'MFA enrollment is required',
              correlationId: 'c',
            },
          },
          { status: 403 },
        ),
      ),
      http.post('/api/v1/auth/mfa/enroll/start', () =>
        HttpResponse.json({ otpauthUrl: 'otpauth://totp/x?secret=ABCD', secretBase32: 'ABCD' }),
      ),
    );
    const { router } = renderRoutes(routes, { initialEntries: ['/hr'] });

    await waitFor(() => expect(router.state.location.pathname).toBe('/login/mfa-enroll'));
  });

  it('sends / to the role landing page', async () => {
    const { router } = renderRoutes(routes, {
      me: makeMe(['BOOKKEEPER']),
      initialEntries: ['/'],
    });

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Bookkeeping dashboard' }),
    ).toBeVisible();
    expect(router.state.location.pathname).toBe('/bookkeeping');
  });

  it('keeps an employee-only user out of the back office', async () => {
    renderRoutes(routes, { me: makeMe(['EMPLOYEE']), initialEntries: ['/hr/users'] });

    expect(
      await screen.findByRole('heading', { name: "You don't have access" }),
    ).toBeVisible();
    expect(screen.queryByRole('navigation', { name: 'Main' })).not.toBeInTheDocument();
  });

  it('shows only permitted navigation in the shell', async () => {
    renderRoutes(routes, { me: makeMe(['PAYROLL_OFFICER']), initialEntries: ['/payroll'] });

    const nav = await screen.findAllByRole('navigation', { name: 'Main' });
    const labels = nav[0]?.textContent ?? '';
    expect(labels).toContain('Dashboard');
    expect(labels).toContain('Company & Settings');
    expect(labels).not.toContain('Users');
    expect(labels).not.toContain('Audit log');
  });
});
