import { AxiosError } from 'axios';
import { RotateCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useRouteError } from 'react-router';
import { AuthLayout, FullPageLoader } from '@/components/app/common';
import { Button } from '@/components/ui/button';

/** sessionStorage key holding the time of the last automatic reload after a chunk failure. */
export const CHUNK_RELOAD_KEY = 'cv:chunk-reload-at';
/** A second chunk failure within this window shows the error page instead of reloading again. */
const RELOAD_GUARD_MS = 30_000;

/**
 * A lazy route chunk failed to load: after a deploy the old hashed files are gone, so the open
 * tab must reload to pick up the new index.html.
 */
export function isChunkLoadError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return (
    error.name === 'ChunkLoadError' ||
    /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Unable to preload CSS/i.test(
      error.message,
    )
  );
}

/** False if an automatic reload already happened within the guard window (avoids loops). */
function mayAutoReload(): boolean {
  const last = Number(sessionStorage.getItem(CHUNK_RELOAD_KEY) ?? 0);
  return Date.now() - last >= RELOAD_GUARD_MS;
}

/** Indirection so tests can observe reloads (jsdom's location.reload cannot be spied on). */
export const browser = { reload: (): void => window.location.reload() };

function autoReload(): void {
  sessionStorage.setItem(CHUNK_RELOAD_KEY, String(Date.now()));
  browser.reload();
}

function correlationIdOf(error: unknown): string | null {
  if (error instanceof AxiosError) {
    const body = error.response?.data as { error?: { correlationId?: unknown } } | undefined;
    const fromBody = body?.error?.correlationId;
    if (typeof fromBody === 'string') return fromBody;
    const header: unknown = error.response?.headers?.['x-request-id'];
    if (typeof header === 'string') return header;
  }
  if (typeof error === 'object' && error !== null && 'correlationId' in error) {
    const id = (error as { correlationId: unknown }).correlationId;
    if (typeof id === 'string') return id;
  }
  return null;
}

/** Root route errorElement. */
export function RouteErrorPage() {
  const error = useRouteError();
  const chunk = isChunkLoadError(error);
  // Decided once on mount; the effect performs the reload so render stays pure.
  const [willReload] = useState(() => chunk && mayAutoReload());

  useEffect(() => {
    if (willReload) autoReload();
  }, [willReload]);

  if (willReload) return <FullPageLoader />;

  const correlationId = correlationIdOf(error);
  return (
    <AuthLayout
      title="Something went wrong"
      description={
        chunk
          ? 'A new version of Careview may have been released. Reload to continue.'
          : 'An unexpected error stopped this page. Reloading usually fixes it.'
      }
    >
      <div className="grid gap-4">
        {correlationId ? (
          <p className="text-[13px] text-text-muted">
            Reference: <span className="mono">{correlationId}</span>
          </p>
        ) : null}
        <Button type="button" size="lg" onClick={() => browser.reload()}>
          <RotateCw aria-hidden="true" /> Reload
        </Button>
      </div>
    </AuthLayout>
  );
}
