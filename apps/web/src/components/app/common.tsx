import { Inbox, Loader2, ShieldOff, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { cn } from '@/lib/utils';

/** The Careview mark: indigo-to-teal tile with the initials. */
export function BrandMark({ className }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'grid size-8 flex-none place-items-center rounded-[9px] font-heading text-[13px] font-bold text-frame-strong',
        'bg-[conic-gradient(from_210deg,var(--primary),var(--teal),var(--primary))]',
        className,
      )}
    >
      CV
    </span>
  );
}

export function PageHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="mt-2 mb-5 flex flex-wrap items-end gap-4">
      <div className="min-w-0">
        <h1 className="text-[28px] leading-[34px] font-bold tracking-[-0.02em]">{title}</h1>
        {description ? <p className="mt-1 text-text-muted">{description}</p> : null}
      </div>
      {actions ? <div className="ml-auto flex flex-wrap gap-2">{actions}</div> : null}
    </div>
  );
}

/** A quiet "nothing here yet" block. Never invents data. */
export function EmptyState({
  title = 'No data yet',
  description,
  icon: Icon = Inbox,
  className,
}: {
  title?: string;
  description?: ReactNode;
  icon?: LucideIcon;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'flex flex-col items-center justify-center gap-2 rounded-md border border-dashed border-line-strong px-4 py-8 text-center',
        className,
      )}
    >
      <Icon aria-hidden="true" className="size-5 text-text-faint" />
      <p className="font-medium text-text">{title}</p>
      {description ? <p className="max-w-sm text-[13px] text-text-muted">{description}</p> : null}
    </div>
  );
}

export function FullPageLoader({ label = 'Loading' }: { label?: string }) {
  return (
    <div role="status" className="grid min-h-svh place-items-center bg-background">
      <span className="flex items-center gap-2 text-text-muted">
        <Loader2 aria-hidden="true" className="size-4 animate-spin" />
        {label}…
      </span>
    </div>
  );
}

export function InlineLoader({ label = 'Loading' }: { label?: string }) {
  return (
    <p role="status" className="flex items-center gap-2 py-6 text-text-muted">
      <Loader2 aria-hidden="true" className="size-4 animate-spin" />
      {label}…
    </p>
  );
}

/** Error text for forms and pages, announced by screen readers. */
export function FormAlert({ children }: { children: ReactNode }) {
  return (
    <div
      role="alert"
      className="rounded-sm border border-danger/40 bg-danger-soft px-3 py-2 text-[13px] text-danger-text"
    >
      {children}
    </div>
  );
}

export function NoAccess({ homeTo = '/' }: { homeTo?: string }) {
  return (
    <div className="mx-auto flex max-w-md flex-col items-center gap-3 py-16 text-center">
      <span className="grid size-12 place-items-center rounded-full bg-surface-2 text-text-muted">
        <ShieldOff aria-hidden="true" className="size-6" />
      </span>
      <h1 className="text-[22px] leading-7 font-semibold">You don't have access</h1>
      <p className="text-text-muted">
        Your role doesn't include this page. If you need it, ask an HR administrator to update
        your access.
      </p>
      <Link to={homeTo} className="font-medium text-link underline-offset-4 hover:underline">
        Go to your dashboard
      </Link>
    </div>
  );
}

/** Centered card used by the sign-in, MFA and activation pages. */
export function AuthLayout({
  title,
  description,
  children,
}: {
  title: string;
  description?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="grid min-h-svh place-items-center bg-background px-4 py-10">
      <main id="main" className="w-full max-w-sm">
        <div className="mb-6 flex items-center gap-2.5">
          <BrandMark />
          <span className="font-heading text-base font-bold tracking-[-0.02em]">Careview</span>
        </div>
        <div className="rounded-xl border bg-card p-6 shadow-e1">
          <h1 className="text-[22px] leading-7 font-bold tracking-[-0.02em]">{title}</h1>
          {description ? <p className="mt-1 text-text-muted">{description}</p> : null}
          <div className="mt-5">{children}</div>
        </div>
      </main>
    </div>
  );
}
