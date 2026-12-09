import { BentoGrid, Tile } from '@/components/app/bento';
import { PageHeader } from '@/components/app/common';

/** §5.3 layout, empty until released payroll produces journal entries. */
export function BookkeepingDashboard() {
  return (
    <>
      <PageHeader
        title="Bookkeeping dashboard"
        description="Released payroll, journal entries and remittances."
      />
      <BentoGrid>
        <Tile title="Payroll cost by branch" size="L" empty="Appears after the first released payroll." />
        <Tile title="Remittances due" size="L" empty="SSS, PhilHealth and Pag-IBIG amounts due appear here." />
        <Tile title="Journal entry" size="full" empty="Journal entries for released payroll appear here." />
      </BentoGrid>
    </>
  );
}
