import { CalendarDays, Clock, FileText, Wallet } from 'lucide-react';
import { Link } from 'react-router';
import { EmptyState, FormAlert, InlineLoader } from '@/components/app/common';
import { usePermission } from '@/features/auth/api';
import { time12 } from '@/features/attendance/labels';
import { useOwnCurrentPeriod, useOwnRecords } from '@/features/me/api';
import { summariseCutoff } from '@/features/me/cutoff';
import { ownDocumentDownloadPath, useOwnDocuments, useOwnProfile } from '@/features/employees/api';
import { Detail, EmployeeStatusBadge } from '@/features/employees/shared';
import { CATEGORY_LABELS, DownloadAction, ScanBadge } from '@/features/employees/tabs/DocumentsTab';
import { formatDate, formatMoney, todayManila } from '@/lib/format';
import { toApiError } from '@/services/http';

function greeting(now = new Date()): string {
  const hour = Number(
    new Intl.DateTimeFormat('en-PH', {
      hour: 'numeric',
      hourCycle: 'h23',
      timeZone: 'Asia/Manila',
    }).format(now),
  );
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

const UNLINKED = 'Your account is not linked to an employee record yet.';

function ProfileCard() {
  const profile = useOwnProfile();
  return (
    <section aria-labelledby="my-profile" className="rounded-xl border bg-card p-5">
      <h2 id="my-profile" className="mb-3 text-[15px] font-semibold">
        My profile
      </h2>
      {profile.isPending ? (
        <InlineLoader label="Loading your profile" />
      ) : profile.isError ? (
        toApiError(profile.error).status === 404 ? (
          <EmptyState icon={FileText} title={UNLINKED} description="Ask HR to link your account." />
        ) : (
          <FormAlert>{toApiError(profile.error).message}</FormAlert>
        )
      ) : (
        <>
          <p className="text-lg font-semibold">
            {[
              profile.data.firstName,
              profile.data.middleName,
              profile.data.lastName,
              profile.data.suffix,
            ]
              .filter(Boolean)
              .join(' ')}
          </p>
          <dl className="mt-3 grid gap-4 sm:grid-cols-2">
            <Detail label="Employee no.">
              <span className="mono">{profile.data.employeeNo}</span>
            </Detail>
            <Detail label="Status">
              <EmployeeStatusBadge status={profile.data.status} />
            </Detail>
            <Detail label="Position">{profile.data.employment?.position.name}</Detail>
            <Detail label="Branch">{profile.data.employment?.branch.name}</Detail>
            <Detail label="Date hired">{formatDate(profile.data.dateHired)}</Detail>
            {profile.data.currentSalary ? (
              <Detail label="Base rate">
                <span className="mono">{formatMoney(profile.data.currentSalary.baseRate)}</span>
              </Detail>
            ) : null}
          </dl>
        </>
      )}
    </section>
  );
}

function MyDocuments() {
  const docs = useOwnDocuments();
  return (
    <section aria-labelledby="my-documents" className="rounded-xl border bg-card p-5">
      <h2 id="my-documents" className="mb-3 text-[15px] font-semibold">
        My documents
      </h2>
      {docs.isPending ? (
        <InlineLoader label="Loading your documents" />
      ) : docs.isError ? (
        // An unlinked account has no documents; the profile card already says so.
        toApiError(docs.error).status === 404 ? (
          <EmptyState icon={FileText} description="No documents have been shared with you yet." />
        ) : (
          <FormAlert>{toApiError(docs.error).message}</FormAlert>
        )
      ) : docs.data.length === 0 ? (
        <EmptyState icon={FileText} description="No documents have been shared with you yet." />
      ) : (
        <ul className="divide-y">
          {docs.data.map((doc) => (
            <li key={doc.id} className="flex flex-wrap items-center gap-3 py-2.5">
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">{doc.title}</p>
                <p className="text-[13px] text-text-muted">{CATEGORY_LABELS[doc.category]}</p>
              </div>
              <ScanBadge status={doc.scanStatus} />
              <DownloadAction doc={doc} path={ownDocumentDownloadPath(doc.id)} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * Today's in and out, and the current payroll period so far, from the employee's own records.
 * The period comes from the API; with none covering today the tile says so (never a guessed range).
 */
function AttendanceTiles() {
  const today = todayManila();
  const todayQuery = useOwnRecords(today, today);
  const period = useOwnCurrentPeriod();
  const range = period.data ?? null;
  const cutoff = useOwnRecords(range?.startDate ?? '', range?.endDate ?? '', range !== null);
  const todays = todayQuery.data?.find((r) => r.workDate === today);
  const summary = summariseCutoff(cutoff.data ?? []);
  const unlinked = todayQuery.isError && toApiError(todayQuery.error).status === 404;
  return (
    <>
      <section aria-labelledby="today" className="rounded-xl border bg-card p-5">
        <h2 id="today" className="mb-3 text-[15px] font-semibold">
          Today In/Out
        </h2>
        {todayQuery.isPending ? (
          <InlineLoader label="Loading today" />
        ) : todayQuery.isError ? (
          <EmptyState
            icon={Clock}
            description={
              unlinked ? 'Your time in and out appear here.' : 'Could not load your attendance.'
            }
          />
        ) : (
          <dl className="grid grid-cols-2 gap-3">
            <div>
              <dt className="text-[13px] text-text-muted">In</dt>
              <dd className="text-lg font-semibold">{time12(todays?.firstIn) || '—'}</dd>
            </div>
            <div>
              <dt className="text-[13px] text-text-muted">Out</dt>
              <dd className="text-lg font-semibold">{time12(todays?.lastOut) || '—'}</dd>
            </div>
          </dl>
        )}
      </section>
      <section aria-labelledby="cutoff" className="rounded-xl border bg-card p-5">
        <h2 id="cutoff" className="mb-1 text-[15px] font-semibold">
          This cutoff
        </h2>
        {period.isPending ? (
          <InlineLoader label="Loading this cutoff" />
        ) : period.isError || range === null ? (
          <EmptyState
            icon={CalendarDays}
            title={period.isError ? 'Could not load your cutoff' : 'No cutoff set'}
            description={
              period.isError ? 'Try again in a moment.' : 'No payroll period covers today yet.'
            }
          />
        ) : cutoff.isPending ? (
          <InlineLoader label="Loading this cutoff" />
        ) : cutoff.isError ? (
          <EmptyState icon={CalendarDays} description="Your days worked appear here." />
        ) : (
          <>
            <p className="mb-3 text-[13px] text-text-muted">
              {formatDate(range.startDate)} to {formatDate(range.endDate)}
            </p>
            <p className="text-lg font-semibold">
              {summary.daysWorked} {summary.daysWorked === 1 ? 'day' : 'days'} worked
            </p>
            <p className="text-sm text-text-muted">
              {summary.lateCount > 0
                ? `${summary.lateCount} late (${summary.lateMinutes} min)`
                : 'No late arrivals'}
            </p>
          </>
        )}
        <Link
          to="/me/attendance"
          className="mt-3 inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline"
        >
          View my attendance
        </Link>
      </section>
    </>
  );
}

/** §5.4 employee home, mobile first. Pay, attendance and leave fill in with later phases. */
export function EmployeeHome() {
  const canSeeAttendance = usePermission('self:attendance');
  return (
    <div className="grid gap-4">
      <div>
        <h1 className="text-[28px] leading-[34px] font-bold tracking-[-0.02em]">My home</h1>
        <p className="mt-1 text-text-muted">{greeting()}.</p>
      </div>
      <ProfileCard />
      <section aria-labelledby="latest-pay" className="rounded-2xl border bg-card p-5">
        <h2 id="latest-pay" className="mb-3 text-[15px] font-semibold">
          Latest pay
        </h2>
        <EmptyState
          icon={Wallet}
          description="Your payslips appear here after your first payroll."
        />
      </section>
      <div className="grid gap-4 sm:grid-cols-2">
        {canSeeAttendance ? (
          <AttendanceTiles />
        ) : (
          <section aria-labelledby="today" className="rounded-xl border bg-card p-5">
            <h2 id="today" className="mb-3 text-[15px] font-semibold">
              Today
            </h2>
            <EmptyState icon={Clock} description="Your time in and out appear here." />
          </section>
        )}
        <section aria-labelledby="leave" className="rounded-xl border bg-card p-5">
          <h2 id="leave" className="mb-3 text-[15px] font-semibold">
            Leave
          </h2>
          <EmptyState icon={CalendarDays} description="Your leave balances appear here." />
        </section>
      </div>
      <MyDocuments />
    </div>
  );
}
