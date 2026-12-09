import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { routes } from '@/app/router';
import { renderRoutes } from '@/test/render';
import { server } from '@/test/server';

describe('ActivatePage', () => {
  it('reads the token from the URL fragment and activates', async () => {
    let body: unknown;
    server.use(
      http.post('/api/v1/auth/activate', async ({ request }) => {
        body = await request.json();
        return new HttpResponse(null, { status: 204 });
      }),
    );
    renderRoutes(routes, { initialEntries: ['/activate#token=tok_abc-123'] });
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('New password'), 'a-long-passphrase');
    await user.type(screen.getByLabelText('Confirm password'), 'a-long-passphrase');
    await user.click(screen.getByRole('button', { name: 'Activate account' }));
    expect(await screen.findByText(/Password set/)).toBeInTheDocument();
    expect(body).toEqual({ token: 'tok_abc-123', password: 'a-long-passphrase' });
  });

  it('does not accept a token in the query string', async () => {
    renderRoutes(routes, { initialEntries: ['/activate?token=tok_abc'] });
    expect(await screen.findByText(/activation link is incomplete/)).toBeInTheDocument();
  });
});
