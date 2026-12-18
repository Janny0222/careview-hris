import type { AttendanceFlag, AttendanceStatus } from '@careview/shared';
import { MAX_ATTENDANCE_RANGE_DAYS } from '@careview/validation';
import { CalendarDays, Plus } from 'lucide-react';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { EmptyState, FormAlert, InlineLoader, PageHeader } from '@/components/app/common';
import { NativeSelect } from '@/components/app/fields';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { EmployeePicker } from '@/features/attendance-setup/shared';
import { usePermission } from '@/features/auth/api';
import { useOrgList } from '@/features/org/api';
import { formatDate, todayManila } from '@/lib/format';
import { toApiError } from '@/services/http';
import { useAttendanceRecords, type AttendanceRecord } from './api';
import {
  AttendanceStatusBadge,
  FLAG_OPTIONS,
  FlagChips,
  hoursMinutes,
  LockedBadge,
  STATUS_OPTIONS,
  time24,
} from './labels';
import { ManualEntryDialog } from './ManualEntryDialog';
import { RecordDrawer } from './RecordDrawer';
import { monthBounds, Pager } from './shared';

const PAGE_SIZE = 50;
const DAY_MS = 86_400_000;
const dayNumber = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / DAY_MS;

function shiftLabel(r: AttendanceRecord): string {
  const shift = r.shiftSnapshot;
  if (!shift) return 'None';
  if (shift.day.isRestDay) return 'Rest day';
  return `${shift.day.startTime?.slice(0, 5) ?? ''}-${shift.day.endTime?.slice(0, 5) ?? ''}`;
}

export function RecordsPage() {
  const canManage = usePermission('attendance:manage');
  const [params] = useSearchParams();
  const month = monthBounds(todayManila().slice(0, 7));
  const [from, setFrom] = useState(params.get('from') ?? month.from);
  const [to, setTo] = useState(params.get('to') ?? month.to);
  const [employeeId, setEmployeeId] = useState(params.get('employeeId') ?? '');
  const [branchId, setBranchId] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [status, setStatus] = useState<AttendanceStatus | ''>('');
  const [flag, setFlag] = useState<AttendanceFlag | ''>('');
  const [paging, setPaging] = useState({ key: '', page: 1 });
  const [opened, setOpened] = useState<{ employeeId: string; workDate: string } | null>(null);
  const [manual, setManual] = useState(false);

  const branches = useOrgList('branches');
  const departments = useOrgList('departments');

  const rangeError =
    !from || !to
      ? 'Choose both dates.'
      : to < from
        ? 'The end date must not be before the start date.'
        : dayNumber(to) - dayNumber(from) + 1 > MAX_ATTENDANCE_RANGE_DAYS
          ? `The range cannot be longer than ${MAX_ATTENDANCE_RANGE_DAYS} days.`
          : null;

  const filterKey = [from, to, employeeId, branchId, departmentId, status, flag].join('|');
  const page = paging.key === filterKey ? paging.page : 1;
  const records = useAttendanceRecords(
    {
      from,
      to,
      page,
      pageSize: PAGE_SIZE,
      ...(employeeId ? { employeeId } : {}),
      ...(branchId ? { branchId } : {}),
      ...(departmentId ? { departmentId } : {}),
      ...(status ? { status } : {}),
      ...(flag ? { flag } : {}),
    },
    rangeError === null,
  );

  return (
    <>
      <PageHeader
        title="Attendance records"
        description="Daily records computed from the logs, schedules and policy."
        actions={
          <>
            <Button asChild variant="outline">
              <Link
                to={
                  employeeId
                    ? `/attendance/calendar/${employeeId}?month=${from.slice(0, 7)}`
                    : '/attendance/calendar'
                }
              >
                <CalendarDays aria-hidden="true" /> Employee calendar
              </Link>
            </Button>
            {canManage ? (
              <Button onClick={() => setManual(true)}>
                <Plus aria-hidden="true" /> Manual entry
              </Button>
            ) : null}
          </>
        }
      />

      <form
        aria-label="Filters"
        className="mb-4 grid gap-3 sm:grid-cols-3 lg:grid-cols-4"
        onSubmit={(e) => e.preventDefault()}
      >
        <div className="grid gap-1.5">
          <label htmlFor="rec-from" className="text-sm font-medium">
            From
          </label>
          <Input id="rec-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        </div>
        <div className="grid gap-1.5">
          <label htmlFor="rec-to" className="text-sm font-medium">
            To
          </label>
          <Input id="rec-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        </div>
        <div className="grid gap-1.5">
          <label htmlFor="rec-branch" className="text-sm font-medium">
            Branch
          </label>
          <NativeSelect
            id="rec-branch"
            value={branchId}
            onChange={(e) => setBranchId(e.target.value)}
          >
            <option value="">All branches</option>
            {(branches.data ?? []).map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="grid gap-1.5">
          <label htmlFor="rec-department" className="text-sm font-medium">
            Department
          </label>
          <NativeSelect
            id="rec-department"
            value={departmentId}
            onChange={(e) => setDepartmentId(e.target.value)}
          >
            <option value="">All departments</option>
            {(departments.data ?? []).map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="grid gap-1.5">
          <label htmlFor="rec-status" className="text-sm font-medium">
            Status
          </label>
          <NativeSelect
            id="rec-status"
            value={status}
            onChange={(e) => setStatus(e.target.value as AttendanceStatus | '')}
          >
            <option value="">Any status</option>
            {STATUS_OPTIONS.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="grid gap-1.5">
          <label htmlFor="rec-flag" className="text-sm font-medium">
            Flag
          </label>
          <NativeSelect
            id="rec-flag"
            value={flag}
            onChange={(e) => setFlag(e.target.value as AttendanceFlag | '')}
          >
            <option value="">Any flag</option>
            {FLAG_OPTIONS.map((f) => (
              <option key={f.value} value={f.value}>
                {f.label}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="grid gap-1.5 sm:col-span-2">
          <span className="text-sm font-medium">Employee</span>
          <EmployeePicker id="rec-employee" value={employeeId} onChange={setEmployeeId} />
        </div>
      </form>

      {rangeError ? (
        <FormAlert>{rangeError}</FormAlert>
      ) : records.isPending ? (
        <InlineLoader label="Loading records" />
      ) : records.isError ? (
        <FormAlert>{toApiError(records.error).message}</FormAlert>
      ) : records.data.data.length === 0 ? (
        <EmptyState
          title="No records in this view"
          description="Import a DTR file or widen the dates and filters."
        />
      ) : (
        <div className="overflow-hidden rounded-xl border bg-card">
          <Table>
            <TableHeader>
              <TableRow className="h-9 bg-surface-2">
                <TableHead scope="col">Employee</TableHead>
                <TableHead scope="col">Date</TableHead>
                <TableHead scope="col">Shift</TableHead>
                <TableHead scope="col">In</TableHead>
                <TableHead scope="col">Out</TableHead>
                <TableHead scope="col" className="text-right">
                  Worked
                </TableHead>
                <TableHead scope="col" className="text-right">
                  Late (min)
                </TableHead>
                <TableHead scope="col" className="text-right">
                  Undertime (min)
                </TableHead>
                <TableHead scope="col" className="text-right">
                  OT (min)
                </TableHead>
                <TableHead scope="col">Status</TableHead>
                <TableHead scope="col">Flags</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {records.data.data.map((r) => (
                <TableRow key={r.id} className="h-9">
                  <TableCell className="py-0 whitespace-nowrap">
                    <button
                      type="button"
                      className="text-left font-medium text-primary underline-offset-4 hover:underline"
                      aria-label={`Open ${r.employeeName} ${formatDate(r.workDate)}`}
                      onClick={() => setOpened({ employeeId: r.employeeId, workDate: r.workDate })}
                    >
                      <span className="mono mr-2 font-normal text-text-muted">{r.employeeNo}</span>
                      {r.employeeName}
                    </button>
                  </TableCell>
                  <TableCell className="py-0 whitespace-nowrap">{formatDate(r.workDate)}</TableCell>
                  <TableCell className="mono py-0 whitespace-nowrap">{shiftLabel(r)}</TableCell>
                  <TableCell className="mono py-0">{time24(r.firstIn)}</TableCell>
                  <TableCell className="mono py-0">{time24(r.lastOut)}</TableCell>
                  <TableCell className="mono py-0 text-right">
                    {hoursMinutes(r.workedMin)}
                  </TableCell>
                  <TableCell className="mono py-0 text-right">{r.lateMin}</TableCell>
                  <TableCell className="mono py-0 text-right">{r.undertimeMin}</TableCell>
                  <TableCell className="mono py-0 text-right">{r.otApprovedMin}</TableCell>
                  <TableCell className="py-0">
                    <span className="flex flex-wrap items-center gap-1">
                      <AttendanceStatusBadge status={r.status} />
                      {r.approved ? <LockedBadge /> : null}
                    </span>
                  </TableCell>
                  <TableCell className="py-0">
                    <FlagChips flags={r.flags} exclude={['PRESENT']} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      {records.data ? (
        <div className="mt-3">
          <Pager
            page={page}
            pageSize={PAGE_SIZE}
            total={records.data.meta.total}
            onPage={(p) => setPaging({ key: filterKey, page: p })}
          />
        </div>
      ) : null}

      {opened ? (
        <RecordDrawer
          employeeId={opened.employeeId}
          workDate={opened.workDate}
          onClose={() => setOpened(null)}
        />
      ) : null}
      {manual ? (
        <ManualEntryDialog employee={null} workDate={null} onClose={() => setManual(false)} />
      ) : null}
    </>
  );
}
