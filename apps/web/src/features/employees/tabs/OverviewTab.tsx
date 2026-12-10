import { formatDate } from '@/lib/format';
import type { EmployeeDto } from '../api';
import { Detail, EmployeeStatusBadge, orNone } from '../shared';

export function OverviewTab({ employee: e }: { employee: EmployeeDto }) {
  const emergency = [e.emergencyContactName, e.emergencyContactRelationship]
    .filter(Boolean)
    .join(', ');
  return (
    <div className="grid gap-5">
      <dl className="grid gap-4 sm:grid-cols-2">
        <Detail label="Employee no.">
          <span className="mono">{e.employeeNo}</span>
        </Detail>
        <Detail label="Status">
          <EmployeeStatusBadge status={e.status} />
        </Detail>
        <Detail label="Date hired">{formatDate(e.dateHired)}</Detail>
        <Detail label="Regularization date">
          {e.regularizationDate ? formatDate(e.regularizationDate) : orNone(null)}
        </Detail>
        {e.separationDate ? (
          <Detail label="Separation date">{formatDate(e.separationDate)}</Detail>
        ) : null}
        <Detail label="Company email">{orNone(e.companyEmail)}</Detail>
        <Detail label="Personal email">{orNone(e.personalEmail)}</Detail>
        <Detail label="Mobile">{orNone(e.mobile)}</Detail>
        {e.birthDate !== undefined ? (
          <Detail label="Birth date">{e.birthDate ? formatDate(e.birthDate) : orNone(null)}</Detail>
        ) : null}
        {e.address !== undefined ? <Detail label="Address">{orNone(e.address)}</Detail> : null}
      </dl>
      <section aria-labelledby="emergency-heading">
        <h3 id="emergency-heading" className="mb-2 text-[15px] font-semibold">
          Emergency contact
        </h3>
        <dl className="grid gap-4 sm:grid-cols-2">
          <Detail label="Contact">{orNone(emergency)}</Detail>
          <Detail label="Phone">{orNone(e.emergencyContactPhone)}</Detail>
        </dl>
      </section>
      {e.archivedAt ? (
        <p className="text-[13px] text-text-muted">
          Archived on {formatDate(e.archivedAt.slice(0, 10))}.
        </p>
      ) : null}
    </div>
  );
}
