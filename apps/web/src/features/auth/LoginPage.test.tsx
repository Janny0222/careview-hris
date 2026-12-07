import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { routes } from '@/app/router';
import { makeMe } from '@/test/fixtures';
import { renderRoutes } from '@/test/render';
import { server } from '@/test/server';

const LOGIN = '/api/v1/auth/login';

function errorBody(code: string, message: string) {
  return { error: { code, message, correlationId: 'test-correlation-id' } };
}

async function submitLogin(email = 'hr@example.test', password = 'correct horse battery') {
  const user = userEvent.setup();
  await user.type(screen.getByLabelText('Email'), email);
  await user.type(screen.getByLabelText('Password'), password);
  await user.click(screen.getByRole('button', { name: 'Sign in' }));
}

describe('LoginPage', () => {
  it('sends the credentials and lands a super admin on the HR dashboard', async () => {
    const me = makeMe(['SUPER_ADMIN']);
    let body: unknown;
    server.use(
      http.post(LOGIN, async ({ request }) => {
        body = await request.json();
        return HttpResponse.json({ user: me });
      }),
      http.get('/api/v1/auth/me', () => HttpResponse.json(me)),
    );
    const { router } = renderRoutes(routes, { me: null, initialEntries: ['/login'] });

    await submitLogin();

    expect(await screen.findByRole('heading', { level: 1, name: 'HR dashboard' })).toBeVisible();
    expect(router.state.location.pathname).toBe('/hr');
    expect(body).toEqual({ email: 'hr@example.test', password: 'correct horse battery' });
  });

  it('lands a payroll officer on the payroll dashboard', async () => {
    const me = makeMe(['PAYROLL_OFFICER']);
    server.use(
      http.post(LOGIN, () => HttpResponse.json({ user: me })),
      http.get('/api/v1/auth/me', () => HttpResponse.json(me)),
    );
    const { router } = renderRoutes(routes, { me: null, initialEntries: ['/login'] });

    await submitLogin();

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Payroll dashboard' }),
    ).toBeVisible();
    expect(router.state.location.pathname).toBe('/payroll');
  });

  it('lands an employee on My home', async () => {
    const me = makeMe(['EMPLOYEE']);
    server.use(
      http.post(LOGIN, () => HttpResponse.json({ user: me })),
      http.get('/api/v1/auth/me', () => HttpResponse.json(me)),
    );
    const { router } = renderRoutes(routes, { me: null, initialEntries: ['/login'] });

    await submitLogin();

    expect(await screen.findByRole('heading', { level: 1, name: 'My home' })).toBeVisible();
    expect(router.state.location.pathname).toBe('/me');
  });

  it('returns to the page the user was sent away from', async () => {
    const me = makeMe(['SUPER_ADMIN']);
    server.use(
      http.post(LOGIN, () => HttpResponse.json({ user: me })),
      http.get('/api/v1/auth/me', () => HttpResponse.json(me)),
      http.get('/api/v1/roles', () =>
        HttpResponse.json({ data: [], meta: { page: 1, pageSize: 0, total: 0 } }),
      ),
    );
    const { router } = renderRoutes(routes, {
      me: null,
      initialEntries: ['/login?next=%2Fhr%2Froles'],
    });

    await submitLogin();

    await waitFor(() => expect(router.state.location.pathname).toBe('/hr/roles'));
  });

  it('ignores a return URL that leaves the app', async () => {
    const me = makeMe(['SUPER_ADMIN']);
    server.use(
      http.post(LOGIN, () => HttpResponse.json({ user: me })),
      http.get('/api/v1/auth/me', () => HttpResponse.json(me)),
    );
    const { router } = renderRoutes(routes, {
      me: null,
      initialEntries: ['/login?next=%2F%2Fevil.example'],
    });

    await submitLogin();

    await waitFor(() => expect(router.state.location.pathname).toBe('/hr'));
  });

  it('goes to the MFA step when the API asks for a code', async () => {
    server.use(http.post(LOGIN, () => HttpResponse.json({ mfaRequired: true })));
    const { router } = renderRoutes(routes, { me: null, initialEntries: ['/login'] });

    await submitLogin();

    await waitFor(() => expect(router.state.location.pathname).toBe('/login/mfa'));
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Two-step verification' }),
    ).toBeVisible();
  });

  it('goes to MFA enrollment when the API requires it', async () => {
    server.use(
      http.post(LOGIN, () => HttpResponse.json({ mfaEnrollmentRequired: true })),
      http.post('/api/v1/auth/mfa/enroll/start', () =>
        HttpResponse.json({
          otpauthUrl:
            'otpauth://totp/Careview:hr@example.test?secret=JBSWY3DPEHPK3PXP&issuer=Careview',
          secretBase32: 'JBSWY3DPEHPK3PXP',
        }),
      ),
    );
    const { router } = renderRoutes(routes, { me: null, initialEntries: ['/login'] });

    await submitLogin();

    await waitFor(() => expect(router.state.location.pathname).toBe('/login/mfa-enroll'));
    expect(await screen.findByText('JBSWY3DPEHPK3PXP')).toBeInTheDocument();
  });

  it('shows the lockout message on 423', async () => {
    server.use(
      http.post(LOGIN, () =>
        HttpResponse.json(errorBody('ACCOUNT_LOCKED', 'Account is temporarily locked'), {
          status: 423,
        }),
      ),
    );
    const { router } = renderRoutes(routes, { me: null, initialEntries: ['/login'] });

    await submitLogin();

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Account locked. Try again in 15 minutes.',
    );
    expect(router.state.location.pathname).toBe('/login');
  });

  it('shows a generic message on bad credentials', async () => {
    server.use(
      http.post(LOGIN, () =>
        HttpResponse.json(errorBody('INVALID_CREDENTIALS', 'Invalid email or password'), {
          status: 401,
        }),
      ),
    );
    renderRoutes(routes, { me: null, initialEntries: ['/login'] });

    await submitLogin();

    expect(await screen.findByRole('alert')).toHaveTextContent('Incorrect email or password.');
  });

  it('asks the user to wait when rate limited', async () => {
    server.use(
      http.post(LOGIN, () =>
        HttpResponse.json(errorBody('RATE_LIMITED', 'Too many requests'), { status: 429 }),
      ),
    );
    renderRoutes(routes, { me: null, initialEntries: ['/login'] });

    await submitLogin();

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Too many attempts. Please wait a minute.',
    );
  });
});
