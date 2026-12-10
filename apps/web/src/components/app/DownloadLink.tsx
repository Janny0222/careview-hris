import { Download } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { http, toApiError } from '@/services/http';

/** How long the object URL outlives the click: an immediate revoke can cancel the download (Firefox, older Safari). */
const REVOKE_DELAY_MS = 1000;

/** Reads the API error out of a blob response body. */
async function blobErrorMessage(error: unknown): Promise<string> {
  const data = (error as { response?: { data?: unknown } }).response?.data;
  if (data instanceof Blob) {
    try {
      const body = JSON.parse(await data.text()) as { error?: { message?: string } };
      if (body.error?.message) return body.error.message;
    } catch {
      // Not JSON: fall through to the generic message.
    }
  }
  return toApiError(error).message;
}

/**
 * The SPA's only way to download a file: through the API client, so an expired session is
 * refreshed (or sent to sign-in) instead of saving the error JSON as the file. The `href` is the
 * real URL for copy and open-in-new-tab; a plain click is handled here.
 */
export function DownloadLink({
  path,
  fileName,
  children,
  className,
  'aria-label': ariaLabel,
}: {
  /** API path without the `/api/v1` prefix. */
  path: string;
  fileName: string;
  children: ReactNode;
  /** Replaces the default text-link look (e.g. `buttonVariants(...)`). */
  className?: string;
  'aria-label'?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function download() {
    setBusy(true);
    setError(null);
    try {
      const res = await http.get<Blob>(path, { responseType: 'blob' });
      const url = URL.createObjectURL(res.data);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), REVOKE_DELAY_MS);
    } catch (err) {
      setError(await blobErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="inline-flex flex-col gap-1">
      <a
        href={`/api/v1${path}`}
        download={fileName}
        aria-busy={busy}
        aria-label={ariaLabel}
        className={
          className ??
          'inline-flex items-center gap-1.5 text-sm font-medium text-primary underline-offset-4 hover:underline'
        }
        onClick={(e) => {
          if (e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return;
          e.preventDefault();
          if (!busy) void download();
        }}
      >
        <Download aria-hidden="true" className="size-4" />
        {children}
      </a>
      {error ? (
        <span role="alert" className="text-[13px] text-danger-text">
          {error}
        </span>
      ) : null}
    </span>
  );
}
