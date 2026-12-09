import type { MeDto } from '@careview/shared';
import { QueryClient } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import type { ReactElement } from 'react';
import { createMemoryRouter, RouterProvider, type RouteObject } from 'react-router';
import { Providers } from '@/app/providers';
import { meQueryKey } from '@/features/auth/api';

export function makeQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}

interface RenderOptions {
  /** Seeds the `['me']` query; `null` means signed out. Omit to leave it unfetched. */
  me?: MeDto | null;
  initialEntries?: string[];
}

/** Renders `routes` in a memory router inside the app providers; returns the router too. */
export function renderRoutes(routes: RouteObject[], options: RenderOptions = {}) {
  const queryClient = makeQueryClient();
  if (options.me !== undefined) queryClient.setQueryData(meQueryKey, options.me);
  const router = createMemoryRouter(routes, { initialEntries: options.initialEntries ?? ['/'] });
  const result = render(
    <Providers queryClient={queryClient}>
      <RouterProvider router={router} />
    </Providers>,
  );
  return { ...result, router, queryClient };
}

/** Renders a single element (inside a router, so links work). */
export function renderWithProviders(ui: ReactElement, options: RenderOptions = {}) {
  return renderRoutes([{ path: '*', element: ui }], options);
}
