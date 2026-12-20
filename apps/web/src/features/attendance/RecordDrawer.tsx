import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { EmptyState, FormAlert, InlineLoader } from '@/components/app/common';
import { Button } from '@/components/ui/button';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { usePermission } from '@/features/auth/api';
import { formatDate, formatDateTime } from '@/lib/format';
import { toApiError } from '@/services/http';
import {
  useRecordDetail,
  type AttendanceLog,
  type AttendanceRecord,
  type RecordDetail,
  type ShiftInstance,
} from './api';
import {
  AttendanceStatusBadge,
  FlagChips,
  hoursMinutes,
  IGNORED_LABELS,
  LockedBadge,
  RESOLUTION_LABELS,
  time24,
} from './labels';
import { ManualEntryDialog } from './ManualEntryDialog';
import { ResolveDialog } from './ResolveDialog';
import { VoidLogDialog } from './VoidLogDialog';

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-[13px] text-text-muted">{label}</dt>
      <dd className="mono">{value}</dd>
    </div>
  );
}

function shiftText(shift: ShiftInstance | null): string {
  if (!shift) return 'No schedule';
  const { day } = shift;
  if (day.isRestDay) return `Rest day${shift.scheduleCode ? ` (${shift.scheduleCode})` : ''}`;
  const times = `${day.startTime?.slice(0, 5) ?? ''} to ${day.endTime?.slice(0, 5) ?? ''}${
    day.crossesMidnight ? ' (next day)' : ''
  }`;
  const brk = day.breakMinutes
    ? `, break ${day.breakMinutes} min ${day.breakPaid ? 'paid' : 'unpaid'}`
    : '';
  return `${shift.scheduleCode ?? 'Schedule'}: ${times}${brk}, ${hoursMinutes(day.expectedMinutes)} expected${
    shift.source === 'OVERRIDE' ? ' (override)' : ''
  }`;
}

function LogsTable({
  logs,
  caption,
  reasonOf,
  action,
}: {
  logs: AttendanceLog[];
  caption: string;
  reasonOf?: (log: AttendanceLog) => string;
  action?: (log: AttendanceLog) => ReactNode;
}) {
  return (
    <Table>
      <caption className="sr-only">{caption}</caption>
      <TableHeader>
        <TableRow>
          <TableHead scope="col">Time</TableHead>
          <TableHead scope="col">Type</TableHead>
          <TableHead scope="col">Source</TableHead>
          {reasonOf ? <TableHead scope="col">Why not used</TableHead> : null}
          {action ? (
            <TableHead scope="col">
              <span className="sr-only">Actions</span>
            </TableHead>
          ) : null}
        </TableRow>
      </TableHeader>
      <TableBody>
        {logs.map((l) => (
          <TableRow key={l.id} className="h-9">
            <TableCell className="mono">{time24(l.at)}</TableCell>
            <TableCell>{l.type ?? 'None'}</TableCell>
            <TableCell>
              {l.source === 'IMPORT' ? `Import${l.deviceId ? ` (${l.deviceId})` : ''}` : l.source}
            </TableCell>
            {reasonOf ? <TableCell>{reasonOf(l)}</TableCell> : null}
            {action ? <TableCell className="text-right">{action(l)}</TableCell> : null}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function Body({ detail, onClose }: { detail: RecordDetail; onClose: () => void }) {
  const canManage = usePermission('attendance:manage');
  const { record, usedLogs, ignoredLogs, adjustments, resolution } = detail;
  const locked = record.approved;
  const [dialog, setDialog] = useState<
    { kind: 'manual' } | { kind: 'resolve' } | { kind: 'void'; log: AttendanceLog } | null
  >(null);
  const label = `${record.employeeName} (${record.employeeNo})`;

  return (
    <div className="grid gap-5 px-4 pb-6">
      <div className="flex flex-wrap items-center gap-2">
        <AttendanceStatusBadge status={record.status} />
        <FlagChips flags={record.flags} />
        {locked ? <LockedBadge /> : null}
      </div>

      <dl className="grid grid-cols-3 gap-x-4 gap-y-3 text-sm">
        <Metric label="In" value={time24(record.firstIn) || 'None'} />
        <Metric label="Out" value={time24(record.lastOut) || 'None'} />
        <Metric label="Worked" value={hoursMinutes(record.workedMin)} />
        <Metric label="Late" value={`${record.lateMin} min`} />
        <Metric label="Undertime" value={`${record.undertimeMin} min`} />
        <Metric label="Break" value={`${record.breakMin} min`} />
        <Metric label="OT candidate" value={`${record.otCandidateMin} min`} />
        <Metric label="OT approved" value={`${record.otApprovedMin} min`} />
        <Metric label="Night diff." value={`${record.ndMin} min`} />
      </dl>

      {canManage ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={locked}
            onClick={() => setDialog({ kind: 'manual' })}
          >
            Manual entry
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={locked}
            onClick={() => setDialog({ kind: 'resolve' })}
          >
            Resolve day
          </Button>
          {locked ? (
            <span className="text-[13px] text-text-muted">
              This period is approved. Reopen it to change this day.
            </span>
          ) : null}
        </div>
      ) : null}

      <section aria-labelledby="drawer-shift" className="grid gap-1">
        <h3 id="drawer-shift" className="font-semibold">
          Shift
        </h3>
        <p className="text-sm">{shiftText(record.shiftSnapshot)}</p>
        {record.computedFrom.error ? <FormAlert>{record.computedFrom.error}</FormAlert> : null}
      </section>

      <section aria-labelledby="drawer-used" className="grid gap-1">
        <h3 id="drawer-used" className="font-semibold">
          Logs used
        </h3>
        {usedLogs.length === 0 ? (
          <p className="text-sm text-text-muted">No logs were used.</p>
        ) : (
          <LogsTable
            logs={usedLogs}
            caption="Logs used"
            action={
              canManage
                ? (log) => (
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={locked}
                      aria-label={`Void ${log.type ?? 'untyped'} log at ${time24(log.at)}`}
                      onClick={() => setDialog({ kind: 'void', log })}
                    >
                      Void
                    </Button>
                  )
                : undefined
            }
          />
        )}
      </section>

      <section aria-labelledby="drawer-ignored" className="grid gap-1">
        <h3 id="drawer-ignored" className="font-semibold">
          Logs not used
        </h3>
        {ignoredLogs.length === 0 ? (
          <p className="text-sm text-text-muted">Every log on this day was used.</p>
        ) : (
          <LogsTable
            logs={ignoredLogs}
            caption="Logs not used"
            reasonOf={(l) => {
              const why = IGNORED_LABELS[(l as (typeof ignoredLogs)[number]).ignoredReason];
              return l.voided && l.reason ? `${why}: ${l.reason}` : why;
            }}
          />
        )}
      </section>

      <section aria-labelledby="drawer-resolution" className="grid gap-1">
        <h3 id="drawer-resolution" className="font-semibold">
          Resolution
        </h3>
        {resolution ? (
          <p className="text-sm">
            <span className="font-medium">{RESOLUTION_LABELS[resolution.kind].label}</span>:{' '}
            {resolution.reason}{' '}
            <span className="text-text-muted">({formatDateTime(resolution.createdAt)})</span>
          </p>
        ) : (
          <p className="text-sm text-text-muted">None.</p>
        )}
      </section>

      <section aria-labelledby="drawer-adjustments" className="grid gap-1">
        <h3 id="drawer-adjustments" className="font-semibold">
          Adjustment history
        </h3>
        {adjustments.length === 0 ? (
          <p className="text-sm text-text-muted">No adjustments.</p>
        ) : (
          <ul className="grid gap-1 text-sm">
            {adjustments.map((a) => (
              <li key={a.id}>
                <span className="mono text-[13px]">{a.field}</span>: {a.reason}{' '}
                <span className="text-text-muted">
                  ({a.source === 'MANUAL' ? 'manual' : 'correction request'},{' '}
                  {formatDateTime(a.createdAt)})
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <p className="text-[13px]">
        <Link
          className="text-primary underline"
          to={`/attendance/calendar/${record.employeeId}?month=${record.workDate.slice(0, 7)}`}
          onClick={onClose}
        >
          View the month calendar
        </Link>
      </p>

      {dialog?.kind === 'manual' ? (
        <ManualEntryDialog
          employee={{ id: record.employeeId, label }}
          workDate={record.workDate}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog?.kind === 'resolve' ? (
        <ResolveDialog
          employeeId={record.employeeId}
          employeeLabel={label}
          workDate={record.workDate}
          existing={resolution ? { id: resolution.id, kind: resolution.kind } : null}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog?.kind === 'void' ? (
        <VoidLogDialog log={dialog.log} onClose={() => setDialog(null)} />
      ) : null}
    </div>
  );
}

/** One day of one employee: what the engine used and ignored, and the actions on it. */
export function RecordDrawer({
  employeeId,
  workDate,
  onClose,
}: {
  employeeId: string;
  workDate: string;
  onClose: () => void;
}) {
  const detail = useRecordDetail(employeeId, workDate);
  const record: AttendanceRecord | undefined = detail.data?.record;
  return (
    <Sheet open onOpenChange={(open) => (open ? undefined : onClose())}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-xl">
        <SheetHeader>
          <SheetTitle>{record ? record.employeeName : 'Attendance record'}</SheetTitle>
          <SheetDescription>
            {record ? `${record.employeeNo}, ` : ''}
            {formatDate(workDate)}
          </SheetDescription>
        </SheetHeader>
        {detail.isPending ? (
          <InlineLoader label="Loading record" />
        ) : detail.isError ? (
          toApiError(detail.error).status === 404 ? (
            <EmptyState
              title="No record for this day"
              description="The day has no attendance record (no logs, or it is not a scheduled day)."
            />
          ) : (
            <FormAlert>{toApiError(detail.error).message}</FormAlert>
          )
        ) : (
          <Body detail={detail.data} onClose={onClose} />
        )}
      </SheetContent>
    </Sheet>
  );
}
