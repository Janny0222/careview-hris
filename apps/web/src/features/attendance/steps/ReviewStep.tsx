import type { DtrImportStats, DtrPreviewDayStatus } from '@careview/shared';
import { useState } from 'react';
import { EmptyState, FormAlert, InlineLoader } from '@/components/app/common';
import { DownloadLink } from '@/components/app/DownloadLink';
import { StatTile } from '@/components/import/StatTile';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { formatDate } from '@/lib/format';
import { cn } from '@/lib/utils';
import { toApiError } from '@/services/http';
import {
  DTR_ROW_PAGE_SIZE,
  dtrErrorReportPath,
  useDtrPreview,
  useDtrRows,
  type DtrBatch,
  type DtrPreview,
  type DtrRow,
} from '../api';
import { time24 } from '../labels';

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

type Filter = 'ERRORS' | 'WARNINGS' | 'DUPLICATES' | 'ALL';

const FILTER_STATUS: Record<Filter, DtrRow['status'] | undefined> = {
  ERRORS: 'INVALID',
  WARNINGS: 'WARNING',
  DUPLICATES: 'DUPLICATE',
  ALL: undefined,
};

const ROW_BADGE: Record<DtrRow['status'], 'default' | 'secondary' | 'destructive' | 'outline'> = {
  VALID: 'secondary',
  WARNING: 'outline',
  INVALID: 'destructive',
  DUPLICATE: 'destructive',
  SKIPPED: 'outline',
};

function rowDate(row: DtrRow): string {
  const date = row.payload.workDate ?? row.payload.logs[0]?.at.slice(0, 10);
  return date ? formatDate(date) : '';
}

/** In/out times of a row, 24-hour: `08:02 IN`, or `08:00-17:04` for a daily summary. */
function rowTimes(row: DtrRow): string {
  const logs = row.payload.logs;
  if (row.payload.workDate && logs.length === 2) {
    return `${time24(logs[0]!.at)}-${time24(logs[1]!.at)}`;
  }
  return logs.map((l) => `${time24(l.at)}${l.type ? ` ${l.type}` : ''}`).join(', ');
}

function RowLine({ row }: { row: DtrRow }) {
  return (
    <tr className="border-t align-top">
      <td className="mono px-3 py-2">{row.rowNo}</td>
      <td className="mono px-3 py-2">
        {row.employeeNo ?? <span className="text-text-faint">None</span>}
      </td>
      <td className="px-3 py-2 whitespace-nowrap">{rowDate(row)}</td>
      <td className="mono px-3 py-2">{rowTimes(row)}</td>
      <td className="px-3 py-2">
        <Badge variant={ROW_BADGE[row.status]}>{row.status}</Badge>
      </td>
      <td className="px-3 py-2">
        {row.issues.length === 0 ? <span className="text-text-faint">None</span> : null}
        <ul className="grid gap-1">
          {row.issues.map((issue, i) => (
            <li key={i}>
              <span className="mono text-[13px] font-medium">{issue.code}</span>
              <span className="text-text-muted">: {issue.message}</span>
            </li>
          ))}
        </ul>
      </td>
    </tr>
  );
}

const DAY_STYLE: Record<DtrPreviewDayStatus, { label: string; glyph: string; cls: string }> = {
  complete: { label: 'Complete', glyph: 'C', cls: 'bg-success-soft text-success-text' },
  incomplete: { label: 'Incomplete', glyph: 'I', cls: 'bg-warning-soft text-warning-text' },
  missing: { label: 'Missing', glyph: 'M', cls: 'bg-danger-soft text-danger-text' },
  rest: { label: 'Rest day', glyph: 'R', cls: 'bg-surface-2 text-text-muted' },
  holiday: { label: 'Holiday', glyph: 'H', cls: 'bg-teal-soft text-teal-text' },
};

/** One strip per employee: a cell per day of the range, status by letter and colour. */
function CalendarStrips({ preview }: { preview: DtrPreview }) {
  const locked = new Set(preview.lockedDates);
  return (
    <section aria-labelledby="strip-heading" className="grid gap-2">
      <h3 id="strip-heading" className="font-semibold">
        Per-employee calendar
      </h3>
      <p className="text-[13px] text-text-muted">
        How each day would look after the import. {preview.ambiguousDays.length}{' '}
        {preview.ambiguousDays.length === 1 ? 'day needs' : 'days need'} review afterwards.
        {preview.lockedDates.length > 0
          ? ` ${plural(preview.lockedDates.length, 'date is', 'dates are')} in an approved period and will not change.`
          : ''}
      </p>
      <ul aria-label="Legend" className="flex flex-wrap gap-3 text-[13px]">
        {Object.values(DAY_STYLE).map((s) => (
          <li key={s.label} className="flex items-center gap-1.5">
            <span className={cn('grid size-5 place-items-center rounded text-[11px]', s.cls)}>
              {s.glyph}
            </span>
            {s.label}
          </li>
        ))}
      </ul>
      <div className="overflow-x-auto rounded-xl border bg-card">
        <table className="w-full text-sm">
          <tbody>
            {preview.employees.map((e) => (
              <tr key={e.employeeId} className="border-t first:border-t-0">
                <th scope="row" className="px-3 py-1.5 text-left font-medium whitespace-nowrap">
                  <span className="mono mr-2 font-normal text-text-muted">{e.employeeNo}</span>
                  {e.employeeName}
                </th>
                <td className="px-3 py-1.5">
                  <div className="flex gap-0.5">
                    {e.days.map((d) => {
                      const style = DAY_STYLE[d.status];
                      const isLocked = locked.has(d.date);
                      return (
                        <span
                          key={d.date}
                          role="img"
                          aria-label={`${formatDate(d.date)}: ${style.label}${isLocked ? ', locked period' : ''}`}
                          title={`${formatDate(d.date)}: ${style.label}`}
                          className={cn(
                            'grid size-5 place-items-center rounded text-[11px]',
                            style.cls,
                            isLocked && 'outline-1 outline-dashed outline-line-strong',
                          )}
                        >
                          {style.glyph}
                        </span>
                      );
                    })}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export function ReviewStep({
  batch,
  stats,
  canContinue,
  onContinue,
}: {
  batch: DtrBatch;
  stats: DtrImportStats;
  /** False once the batch can no longer be confirmed (for example after a failed commit). */
  canContinue: boolean;
  onContinue: () => void;
}) {
  const [filter, setFilter] = useState<Filter>(stats.invalid > 0 ? 'ERRORS' : 'ALL');
  const [paging, setPaging] = useState({ filter, page: 1 });
  const page = paging.filter === filter ? paging.page : 1;
  const rows = useDtrRows(batch.id, FILTER_STATUS[filter], page);
  const preview = useDtrPreview(batch.id, batch.status === 'VALIDATED');
  const total = rows.data?.meta.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / DTR_ROW_PAGE_SIZE));
  const blocked = stats.invalid + stats.duplicate;

  return (
    <section aria-labelledby="review-heading" className="grid gap-5">
      <div>
        <h2 id="review-heading" className="text-lg font-semibold">
          Review
        </h2>
        <p className="text-text-muted">
          {plural(stats.total, 'row', 'rows')} in {batch.originalName}. These are row counts; the
          number of logs written is shown after the import.
        </p>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <StatTile text={`${stats.valid} valid`} tone="ok" />
        <StatTile text={plural(stats.warning, 'warning', 'warnings')} tone="warn" />
        <StatTile text={plural(stats.invalid, 'error', 'errors')} tone="bad" />
        <StatTile text={plural(stats.duplicate, 'duplicate', 'duplicates')} tone="bad" />
      </div>
      <p className="text-[13px] text-text-muted">
        Of the rows above, {plural(stats.unknownEmployee, 'row has', 'rows have')} an unknown
        employee number (errors) and {plural(stats.alreadyImported, 'row is', 'rows are')} already
        imported (warnings).
      </p>

      {blocked > 0 ? (
        <p className="text-[13px] text-text-muted">
          {plural(blocked, 'row', 'rows')} with errors or duplicates will be skipped.{' '}
          {batch.hasErrorReport ? (
            <DownloadLink
              path={dtrErrorReportPath(batch.id)}
              fileName="careview-dtr-import-errors.xlsx"
            >
              Download error report
            </DownloadLink>
          ) : null}
        </p>
      ) : null}

      <Tabs value={filter} onValueChange={(v) => setFilter(v as Filter)}>
        <TabsList>
          <TabsTrigger value="ERRORS">Errors ({stats.invalid})</TabsTrigger>
          <TabsTrigger value="WARNINGS">Warnings ({stats.warning})</TabsTrigger>
          <TabsTrigger value="DUPLICATES">Duplicates ({stats.duplicate})</TabsTrigger>
          <TabsTrigger value="ALL">All ({stats.total})</TabsTrigger>
        </TabsList>
      </Tabs>

      {rows.isPending ? (
        <InlineLoader label="Loading rows" />
      ) : rows.isError ? (
        <FormAlert>{toApiError(rows.error).message}</FormAlert>
      ) : rows.data.data.length === 0 ? (
        <EmptyState title="No rows in this view" />
      ) : (
        <div className="overflow-x-auto rounded-xl border bg-card">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-surface-2 text-left">
                <th scope="col" className="px-3 py-2 font-medium">
                  Row
                </th>
                <th scope="col" className="px-3 py-2 font-medium">
                  Emp no.
                </th>
                <th scope="col" className="px-3 py-2 font-medium">
                  Date
                </th>
                <th scope="col" className="px-3 py-2 font-medium">
                  Times
                </th>
                <th scope="col" className="px-3 py-2 font-medium">
                  Result
                </th>
                <th scope="col" className="px-3 py-2 font-medium">
                  Issues
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.data.data.map((row) => (
                <RowLine key={row.rowNo} row={row} />
              ))}
            </tbody>
          </table>
        </div>
      )}

      {total > DTR_ROW_PAGE_SIZE ? (
        <div className="flex items-center justify-end gap-2 text-[13px] text-text-muted">
          <span>
            Page {page} of {pages}
          </span>
          <Button
            variant="outline"
            size="sm"
            disabled={page <= 1}
            onClick={() => setPaging({ filter, page: page - 1 })}
          >
            Previous
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={page >= pages}
            onClick={() => setPaging({ filter, page: page + 1 })}
          >
            Next
          </Button>
        </div>
      ) : null}

      {preview.isPending && batch.status === 'VALIDATED' ? (
        <InlineLoader label="Building the calendar preview" />
      ) : preview.isError ? (
        <FormAlert>{toApiError(preview.error).message}</FormAlert>
      ) : preview.data && preview.data.employees.length > 0 ? (
        <CalendarStrips preview={preview.data} />
      ) : null}

      <div className="flex flex-wrap items-center gap-3 border-t pt-4">
        <Button type="button" disabled={!canContinue} onClick={onContinue}>
          Continue to confirm
        </Button>
        {!canContinue ? (
          <span className="text-[13px] text-text-muted">
            This import can no longer be confirmed. Upload the file again to retry.
          </span>
        ) : stats.valid + stats.warning === 0 ? (
          <span className="text-[13px] text-text-muted">No rows are ready to import.</span>
        ) : null}
      </div>
    </section>
  );
}
