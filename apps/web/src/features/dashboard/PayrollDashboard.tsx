import { BentoGrid, Tile } from '@/components/app/bento';
import { PageHeader } from '@/components/app/common';

/** §5.2 layout, empty until payroll runs exist. */
export function PayrollDashboard() {
  return (
    <>
      <PageHeader title="Payroll dashboard" description="The current cutoff and recent runs." />
      <BentoGrid>
        <Tile title="Current run" size="full" empty="No payroll run has been started yet." />
        <Tile title="DTR imports this cutoff" size="L" empty="Appears once DTR files are imported." />
        <Tile title="Exceptions" size="S" empty="Unapproved overtime and missing punches appear here." />
        <Tile title="Next cutoff" size="S" empty="Appears once pay periods are set up." />
        <Tile title="Recent runs" size="full" empty="Completed payroll runs appear here." />
      </BentoGrid>
    </>
  );
}
