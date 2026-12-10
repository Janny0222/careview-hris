import { Download } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { http, toApiError } from '@/services/http';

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
 * A download through the API client, so an expired session is refreshed (or sent to sign-in)
 * instead of saving the error JSON as the file. The `href` is the real URL for copy and
 * open-in-new-tab; a plain click is handled here.
 */
export function DownloadLink({
  path,
  fileName,
  children,
}: {
  /** API path without the `/api/v1` prefix. */
  path: string;
  fileName: string;
  children: ReactNode;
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
      URL.revokeObjectURL(url);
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
        className="inline-flex items-center gap-1.5 text-sm font-medium text-primary underline-offset-4 hover:underline"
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
