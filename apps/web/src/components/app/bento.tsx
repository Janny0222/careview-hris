import { useId, type ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { EmptyState } from './common';

/** 12 columns at xl, 6 at md, 2 at sm, 1 on phones (§5.1, §6). */
export function BentoGrid({ children }: { children: ReactNode }) {
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 md:grid-cols-6 xl:grid-cols-12">
      {children}
    </div>
  );
}

export type TileSize = 'S' | 'M' | 'L' | 'XL' | 'full';

const SPAN: Record<TileSize, string> = {
  S: 'sm:col-span-1 md:col-span-3 xl:col-span-3',
  M: 'sm:col-span-1 md:col-span-3 xl:col-span-4',
  L: 'sm:col-span-2 md:col-span-6 xl:col-span-6',
  XL: 'sm:col-span-2 md:col-span-6 xl:col-span-8',
  full: 'sm:col-span-2 md:col-span-6 xl:col-span-12',
};

/** A dashboard tile. Phase 2 has no business data, so tiles show an honest empty state. */
export function Tile({
  title,
  size,
  empty,
  children,
}: {
  title: string;
  size: TileSize;
  /** Explains when this tile will fill in. */
  empty?: string;
  children?: ReactNode;
}) {
  const headingId = useId();
  return (
    <section
      aria-labelledby={headingId}
      className={cn('flex flex-col rounded-xl border bg-card p-5', SPAN[size])}
    >
      <h2 id={headingId} className="mb-3 text-[15px] leading-[22px] font-semibold">
        {title}
      </h2>
      {children ?? <EmptyState className="flex-1" description={empty} />}
    </section>
  );
}
