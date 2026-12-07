import { BentoGrid, Tile } from '@/components/app/bento';
import { PageHeader } from '@/components/app/common';

/** §5.1 layout. Every tile is empty until the employee and payroll modules ship. */
export function HrDashboard() {
  return (
    <>
      <PageHeader title="HR dashboard" description="What needs your attention across Careview." />
      <BentoGrid>
        <Tile
          title="Needs your decision"
          size="XL"
          empty="Payroll approvals, leave requests and documents waiting for you appear here."
        />
        <Tile title="Headcount" size="M" empty="Appears once employees are added." />
        <Tile title="Present today" size="S" empty="Appears once attendance is imported." />
        <Tile title="Late today" size="S" empty="Appears once attendance is imported." />
        <Tile title="Payroll cost trend" size="L" empty="Appears after the first payroll run." />
        <Tile
          title="People events"
          size="L"
          empty="Probation ends, contract renewals and birthdays appear here."
        />
        <Tile
          title="Compliance"
          size="full"
          empty="SSS, PhilHealth and Pag-IBIG remittance due dates appear here."
        />
      </BentoGrid>
    </>
  );
}
