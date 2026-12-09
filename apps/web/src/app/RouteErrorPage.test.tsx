import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AxiosError, AxiosHeaders } from 'axios';
import { lazy, Suspense } from 'react';
import type { RouteObject } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderRoutes } from '@/test/render';
import { browser, CHUNK_RELOAD_KEY, isChunkLoadError, RouteErrorPage } from './RouteErrorPage';

/** A lazy page whose chunk is gone, as after a deploy. */
const MissingChunk = lazy(() =>
  Promise.reject(
    new TypeError('Failed to fetch dynamically imported module: /assets/UsersPage-abc123.js'),
  ),
);

function Boom(): never {
  throw new AxiosError('Request failed', 'ERR_BAD_RESPONSE', undefined, undefined, {
    status: 500,
    statusText: 'Internal Server Error',
    headers: {},
    config: { headers: new AxiosHeaders() },
    data: { error: { code: 'INTERNAL', message: 'x', correlationId: 'corr-1234' } },
  });
}

const routesWith = (element: React.ReactNode): RouteObject[] => [
  { errorElement: <RouteErrorPage />, children: [{ path: '/', element }] },
];

let reload: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  sessionStorage.clear();
  reload = vi.spyOn(browser, 'reload').mockImplementation(() => undefined);
  // React logs caught render errors; keep the test output clean.
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('RouteErrorPage', () => {
  it('reloads once on a chunk-load failure, then shows the error page instead of looping', async () => {
    const chunkRoute = routesWith(
      <Suspense fallback={null}>
        <MissingChunk />
      </Suspense>,
    );
    const first = renderRoutes(chunkRoute);
    await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(Number(sessionStorage.getItem(CHUNK_RELOAD_KEY))).toBeGreaterThan(0);
    first.unmount();

    // The reload happened but the chunk is still missing: no second automatic reload.
    renderRoutes(chunkRoute);
    expect(await screen.findByText('Something went wrong')).toBeInTheDocument();
    expect(screen.getByText(/new version of Careview/)).toBeInTheDocument();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('shows a branded error page with the correlation id and a Reload button', async () => {
    renderRoutes(routesWith(<Boom />));
    expect(await screen.findByText('Something went wrong')).toBeInTheDocument();
    expect(screen.getByText('corr-1234')).toBeInTheDocument();
    expect(reload).not.toHaveBeenCalled();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Reload' }));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('recognises chunk-load errors across browsers', () => {
    for (const message of [
      'Failed to fetch dynamically imported module: x.js',
      'error loading dynamically imported module: x.js',
      'Importing a module script failed.',
      'Unable to preload CSS for /assets/x.css',
    ]) {
      expect(isChunkLoadError(new TypeError(message)), message).toBe(true);
    }
    expect(isChunkLoadError(new Error('boom'))).toBe(false);
    expect(isChunkLoadError('Failed to fetch dynamically imported module')).toBe(false);
  });
});
