import { CalendarDays, Clock, Wallet } from 'lucide-react';
import { EmptyState } from '@/components/app/common';

function greeting(now = new Date()): string {
  const hour = Number(
    new Intl.DateTimeFormat('en-PH', { hour: 'numeric', hourCycle: 'h23', timeZone: 'Asia/Manila' }).format(now),
  );
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

/** §5.4 employee home, mobile first. Pay, attendance and leave fill in with later phases. */
export function EmployeeHome() {
  return (
    <div className="grid gap-4">
      <div>
        <h1 className="text-[28px] leading-[34px] font-bold tracking-[-0.02em]">My home</h1>
        <p className="mt-1 text-text-muted">{greeting()}.</p>
      </div>
      <section aria-labelledby="latest-pay" className="rounded-2xl border bg-card p-5">
        <h2 id="latest-pay" className="mb-3 text-[15px] font-semibold">
          Latest pay
        </h2>
        <EmptyState icon={Wallet} description="Your payslips appear here after your first payroll." />
      </section>
      <div className="grid gap-4 sm:grid-cols-2">
        <section aria-labelledby="today" className="rounded-xl border bg-card p-5">
          <h2 id="today" className="mb-3 text-[15px] font-semibold">
            Today
          </h2>
          <EmptyState icon={Clock} description="Your time in and out appear here." />
        </section>
        <section aria-labelledby="leave" className="rounded-xl border bg-card p-5">
          <h2 id="leave" className="mb-3 text-[15px] font-semibold">
            Leave
          </h2>
          <EmptyState icon={CalendarDays} description="Your leave balances appear here." />
        </section>
      </div>
    </div>
  );
}
