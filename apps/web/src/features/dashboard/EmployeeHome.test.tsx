import { screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { routes } from '@/app/router';
import { DOCUMENT, EMPLOYEE } from '@/features/employees/fixtures';
import { makeMe } from '@/test/fixtures';
import { preloadPages, renderRoutes } from '@/test/render';
import { server } from '@/test/server';

preloadPages(() => import('@/features/dashboard/EmployeeHome'));

function renderHome() {
  return renderRoutes(routes, { me: makeMe(['EMPLOYEE']), initialEntries: ['/me'] });
}

describe('EmployeeHome', () => {
  it('shows the own employee number and the visible documents', async () => {
    server.use(
      http.get('/api/v1/me/profile', () => HttpResponse.json({ employee: EMPLOYEE })),
      http.get('/api/v1/me/documents', () => HttpResponse.json({ data: [DOCUMENT] })),
    );
    renderHome();

    expect(await screen.findByText('0007')).toBeInTheDocument();
    expect(screen.getByText('Maria Lopez Santos')).toBeInTheDocument();
    expect(await screen.findByText('Employment contract')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Download Employment contract' })).toHaveAttribute(
      'href',
      `/api/v1/me/documents/${DOCUMENT.id}/download`,
    );
  });

  it('explains an account that is not linked to an employee record', async () => {
    server.use(
      http.get('/api/v1/me/profile', () =>
        HttpResponse.json(
          { error: { code: 'NOT_FOUND', message: 'No employee record is linked to your account' } },
          { status: 404 },
        ),
      ),
      http.get('/api/v1/me/documents', () => HttpResponse.json({ data: [] })),
    );
    renderHome();

    expect(
      await screen.findByText('Your account is not linked to an employee record yet.'),
    ).toBeInTheDocument();
  });
});
