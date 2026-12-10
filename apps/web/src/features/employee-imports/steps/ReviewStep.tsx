import { EMPLOYEE_IMPORT_FIELDS, type ImportRowStatus, type ImportStats } from '@careview/shared';
import { useState } from 'react';
import { EmptyState, FormAlert, InlineLoader } from '@/components/app/common';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { toApiError } from '@/services/http';
import {
  errorReportPath,
  ROW_PAGE_SIZE,
  useImportRows,
  type DiffEntry,
  type ImportBatch,
  type ImportRow,
} from '../api';
import { DownloadLink } from '@/components/app/DownloadLink';

const FIELD_LABELS = new Map(EMPLOYEE_IMPORT_FIELDS.map((f) => [f.key, f.label]));

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

type Filter = 'ERRORS' | 'WARNINGS' | 'DUPLICATES' | 'ALL';

const FILTER_STATUS: Record<Filter, ImportRowStatus | undefined> = {
  ERRORS: 'INVALID',
  WARNINGS: 'WARNING',
  DUPLICATES: 'DUPLICATE',
  ALL: undefined,
};

function StatTile({ text, tone }: { text: string; tone?: 'ok' | 'warn' | 'bad' }) {
  const [count = '', ...label] = text.split(' ');
  const color =
    tone === 'bad' ? 'text-danger-text' : tone === 'warn' ? 'text-warning-text' : 'text-text';
  return (
    <div role="group" aria-label={text} className="rounded-xl border bg-card px-4 py-3">
      <p aria-hidden="true" className={`text-2xl font-semibold ${color}`}>
        {count}
      </p>
      <p aria-hidden="true" className="text-[13px] text-text-muted">
        {label.join(' ')}
      </p>
    </div>
  );
}

function diffValue(v: DiffEntry['from']): string {
  if (v === null || v === '') return 'empty';
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  return v;
}

const ROW_BADGE: Record<ImportRowStatus, 'default' | 'secondary' | 'destructive' | 'outline'> = {
  VALID: 'secondary',
  WARNING: 'outline',
  INVALID: 'destructive',
  DUPLICATE: 'destructive',
  SKIPPED: 'outline',
};

function RowLine({ row }: { row: ImportRow }) {
  const name = [row.lastName, row.firstName].filter(Boolean).join(', ');
  return (
    <tr className="border-t align-top">
      <td className="mono px-3 py-2">{row.rowNo}</td>
      <td className="mono px-3 py-2">
        {row.employeeNo ?? <span className="text-text-faint">None</span>}
      </td>
      <td className="px-3 py-2">{name || <span className="text-text-faint">None</span>}</td>
      <td className="px-3 py-2">
        <Badge variant={ROW_BADGE[row.status]}>{row.status}</Badge>{' '}
        <span className="text-[13px] text-text-muted">{row.action}</span>
      </td>
      <td className="px-3 py-2">
        {row.issues.length === 0 && !row.diff?.length ? (
          <span className="text-text-faint">None</span>
        ) : null}
        <ul className="grid gap-1">
          {row.issues.map((issue, i) => (
            <li key={i}>
              <span className="mono text-[13px] font-medium">{issue.code}</span>
              <span className="text-text-muted">: {issue.message}</span>
            </li>
          ))}
          {row.diff?.map((d) => (
            <li key={d.field} className="text-text-muted">
              <span className="font-medium text-text">{FIELD_LABELS.get(d.field) ?? d.field}</span>:{' '}
              {diffValue(d.from)} to {diffValue(d.to)}
            </li>
          ))}
        </ul>
      </td>
    </tr>
  );
}

export function ReviewStep({
  batch,
  stats,
  canContinue,
  onContinue,
}: {
  batch: ImportBatch;
  stats: ImportStats;
  /** False once the batch can no longer be confirmed (for example after a failed commit). */
  canContinue: boolean;
  onContinue: () => void;
}) {
  const [filter, setFilter] = useState<Filter>(stats.invalid > 0 ? 'ERRORS' : 'ALL');
  const [paging, setPaging] = useState({ filter, page: 1 });
  const page = paging.filter === filter ? paging.page : 1;
  const rows = useImportRows(batch.id, FILTER_STATUS[filter], page);
  const total = rows.data?.meta.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / ROW_PAGE_SIZE));
  const blocked = stats.invalid + stats.duplicate;

  return (
    <section aria-labelledby="review-heading" className="grid gap-5">
      <div>
        <h2 id="review-heading" className="text-lg font-semibold">
          Review
        </h2>
        <p className="text-text-muted">
          {plural(stats.total, 'row', 'rows')} in {batch.originalName}. {stats.new} new and{' '}
          {stats.update} existing employees would be written.
        </p>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <StatTile text={`${stats.valid} valid`} tone="ok" />
        <StatTile text={plural(stats.warning, 'warning', 'warnings')} tone="warn" />
        <StatTile text={plural(stats.invalid, 'error', 'errors')} tone="bad" />
        <StatTile text={plural(stats.duplicate, 'duplicate', 'duplicates')} tone="bad" />
      </div>

      {blocked > 0 ? (
        <p className="text-[13px] text-text-muted">
          {plural(blocked, 'row', 'rows')} with errors or duplicates will be skipped.{' '}
          {batch.hasErrorReport ? (
            <DownloadLink path={errorReportPath(batch.id)} fileName="careview-import-errors.xlsx">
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
                  Name
                </th>
                <th scope="col" className="px-3 py-2 font-medium">
                  Result
                </th>
                <th scope="col" className="px-3 py-2 font-medium">
                  Issues and changes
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

      {total > ROW_PAGE_SIZE ? (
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
