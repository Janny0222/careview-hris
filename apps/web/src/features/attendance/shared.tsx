import { Button } from '@/components/ui/button';

export const REASON_MESSAGE =
  'Give a reason of at least 10 characters. It is kept in the audit log.';
export const MIN_REASON = 10;

/** The first server-side validation message for `field` (`details: [{ path, message }]`), if any. */
export function serverFieldMessage(details: unknown, field: string): string | null {
  if (!Array.isArray(details)) return null;
  for (const d of details as { path?: unknown[]; message?: string }[]) {
    if (d.path?.some((p) => p === field) && d.message) return d.message;
  }
  return null;
}

/** Previous / Next with "Page n of m"; renders nothing when everything fits on one page. */
export function Pager({
  page,
  pageSize,
  total,
  onPage,
}: {
  page: number;
  pageSize: number;
  total: number;
  onPage: (page: number) => void;
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (total <= pageSize) return null;
  return (
    <div className="flex items-center justify-end gap-2 text-[13px] text-text-muted">
      <span>
        Page {page} of {pages}
      </span>
      <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>
        Previous
      </Button>
      <Button variant="outline" size="sm" disabled={page >= pages} onClick={() => onPage(page + 1)}>
        Next
      </Button>
    </div>
  );
}

// ---- month arithmetic on pure dates (`YYYY-MM`, `YYYY-MM-DD`) --------------------------------------

/** First and last date of a `YYYY-MM` month. */
export function monthBounds(month: string): { from: string; to: string; days: number } {
  const [y = 1970, m = 1] = month.split('-').map(Number);
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(days).padStart(2, '0')}`, days };
}

/** `month` moved by `delta` months. */
export function shiftMonth(month: string, delta: number): string {
  const [y = 1970, m = 1] = month.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

export const isMonth = (v: string | null): v is string => !!v && /^\d{4}-(0[1-9]|1[0-2])$/.test(v);
