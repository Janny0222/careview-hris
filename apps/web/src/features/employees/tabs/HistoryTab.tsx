import { EmptyState, FormAlert, InlineLoader } from '@/components/app/common';
import { formatDate, formatMoney } from '@/lib/format';
import { toApiError } from '@/services/http';
import { useEmployeeHistory, type Assignment, type HistoryEvent } from '../api';
import { STATUS_LABELS } from '../shared';
import { SALARY_TYPE_LABELS } from './CompensationTab';

function assignmentText(a: Assignment | null): string {
  if (!a) return 'No assignment';
  return `${a.position.name}, ${a.department.name}, ${a.branch.name}`;
}

function describe(event: HistoryEvent): { title: string; detail: string | null } {
  switch (event.type) {
    case 'HIRED':
      return {
        title: 'Hired',
        detail: [
          assignmentText(event.employment),
          event.status ? STATUS_LABELS[event.status] : null,
        ]
          .filter(Boolean)
          .join(' · '),
      };
    case 'TRANSFER':
      return {
        title: 'Assignment changed',
        detail: `${assignmentText(event.from)} → ${assignmentText(event.to)}`,
      };
    case 'STATUS':
      return {
        title: 'Status changed',
        detail: `${event.from ? STATUS_LABELS[event.from] : 'None'} → ${STATUS_LABELS[event.to]}`,
      };
    case 'SALARY':
      return {
        title: 'Salary changed',
        detail: `${formatMoney(event.baseRate)} ${SALARY_TYPE_LABELS[event.salaryType]}`,
      };
  }
}

/** The employee's timeline, newest first. The API leaves salary events out without sensitive access. */
export function HistoryTab({ employeeId }: { employeeId: string }) {
  const history = useEmployeeHistory(employeeId);
  if (history.isPending) return <InlineLoader label="Loading history" />;
  if (history.isError) return <FormAlert>{toApiError(history.error).message}</FormAlert>;
  if (history.data.length === 0) return <EmptyState title="No history yet" />;
  const events = [...history.data].reverse();
  return (
    <ol className="grid gap-0 border-l pl-4">
      {events.map((event, i) => {
        const { title, detail } = describe(event);
        const reason = event.type === 'HIRED' ? null : event.reason;
        return (
          <li key={`${event.type}-${event.date}-${i}`} className="relative pb-5 last:pb-0">
            <span
              aria-hidden="true"
              className="absolute top-1.5 -left-[21px] size-2.5 rounded-full border bg-primary"
            />
            <p className="text-[13px] text-text-muted">{formatDate(event.date)}</p>
            <p className="font-medium">{title}</p>
            {detail ? <p className="text-text-muted">{detail}</p> : null}
            {reason ? <p className="text-[13px] text-text-muted">Reason: {reason}</p> : null}
          </li>
        );
      })}
    </ol>
  );
}
