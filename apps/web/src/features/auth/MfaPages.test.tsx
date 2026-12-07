import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { routes } from '@/app/router';
import { makeMe } from '@/test/fixtures';
import { renderRoutes } from '@/test/render';
import { server } from '@/test/server';

const RECOVERY_CODES = ['aaaa-bbbb-1', 'cccc-dddd-2', 'eeee-ffff-3'];

describe('MfaVerifyPage', () => {
  it('verifies a 6-digit code and lands on the role page', async () => {
    const me = makeMe(['PAYROLL_OFFICER']);
    let body: unknown;
    server.use(
      http.post('/api/v1/auth/mfa/verify-login', async ({ request }) => {
        body = await request.json();
        return HttpResponse.json({ user: me });
      }),
      http.get('/api/v1/auth/me', () => HttpResponse.json(me)),
    );
    const { router } = renderRoutes(routes, { me: null, initialEntries: ['/login/mfa'] });

    await userEvent.setup().type(await screen.findByLabelText('Verification code'), '123456');

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Payroll dashboard' }),
    ).toBeVisible();
    expect(router.state.location.pathname).toBe('/payroll');
    expect(body).toEqual({ code: '123456' });
  });

  it('sends a recovery code in recovery mode', async () => {
    const me = makeMe(['SUPER_ADMIN']);
    let body: unknown;
    server.use(
      http.post('/api/v1/auth/mfa/verify-login', async ({ request }) => {
        body = await request.json();
        return HttpResponse.json({ user: me });
      }),
      http.get('/api/v1/auth/me', () => HttpResponse.json(me)),
    );
    const { router } = renderRoutes(routes, { me: null, initialEntries: ['/login/mfa'] });
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Use a recovery code instead' }));
    await user.type(screen.getByLabelText('Recovery code'), ' aaaa-bbbb-1 ');
    await user.click(screen.getByRole('button', { name: 'Verify' }));

    await waitFor(() => expect(router.state.location.pathname).toBe('/hr'));
    expect(body).toEqual({ recoveryCode: 'aaaa-bbbb-1' });
  });

  it('keeps the user on the page with a message when the code is wrong', async () => {
    server.use(
      http.post('/api/v1/auth/mfa/verify-login', () =>
        HttpResponse.json(
          { error: { code: 'MFA_INVALID', message: 'Invalid verification code', correlationId: 'c' } },
          { status: 401 },
        ),
      ),
    );
    const { router } = renderRoutes(routes, { me: null, initialEntries: ['/login/mfa'] });

    await userEvent.setup().type(await screen.findByLabelText('Verification code'), '000000');

    expect(await screen.findByRole('alert')).toHaveTextContent("That code didn't work");
    expect(router.state.location.pathname).toBe('/login/mfa');
  });
});

describe('MfaEnrollPage', () => {
  it('shows the recovery codes once and requires "I saved these" before continuing', async () => {
    const me = makeMe(['BOOKKEEPER']);
    let startCalls = 0;
    let confirmBody: unknown;
    server.use(
      http.post('/api/v1/auth/mfa/enroll/start', () => {
        startCalls += 1;
        return HttpResponse.json({
          otpauthUrl: 'otpauth://totp/Careview:bk@example.test?secret=JBSWY3DPEHPK3PXP',
          secretBase32: 'JBSWY3DPEHPK3PXP',
        });
      }),
      http.post('/api/v1/auth/mfa/enroll/confirm', async ({ request }) => {
        confirmBody = await request.json();
        return HttpResponse.json({ recoveryCodes: RECOVERY_CODES });
      }),
      http.get('/api/v1/auth/me', () => HttpResponse.json(me)),
    );
    const { router } = renderRoutes(routes, { me: null, initialEntries: ['/login/mfa-enroll'] });
    const user = userEvent.setup();

    expect(await screen.findByTitle('QR code for your authenticator app')).toBeInTheDocument();
    await user.type(screen.getByLabelText('6-digit code'), '654321');

    const list = await screen.findByRole('list', { name: 'Recovery codes' });
    expect(within(list).getAllByRole('listitem').map((li) => li.textContent)).toEqual(
      RECOVERY_CODES,
    );
    expect(confirmBody).toEqual({ code: '654321' });
    expect(startCalls).toBe(1);

    const continueButton = screen.getByRole('button', { name: 'Continue' });
    expect(continueButton).toBeDisabled();
    await user.click(screen.getByLabelText('I saved these recovery codes somewhere safe.'));
    expect(continueButton).toBeEnabled();
    await user.click(continueButton);

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Bookkeeping dashboard' }),
    ).toBeVisible();
    expect(router.state.location.pathname).toBe('/bookkeeping');
    expect(screen.queryByText(RECOVERY_CODES[0] ?? '')).not.toBeInTheDocument();
  });
});
