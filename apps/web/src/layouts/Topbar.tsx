import type { MeDto } from '@careview/shared';
import { ChevronRight, Menu, Search } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useLocation } from 'react-router';
import { Button } from '@/components/ui/button';
import { breadcrumbsFor } from '@/lib/nav';
import { cn } from '@/lib/utils';
import { useUiStore } from '@/stores/ui';
import { AccountMenu, ThemeMenu } from './AccountMenu';

function useScrolledPast(px: number): boolean {
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > px);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, [px]);
  return scrolled;
}

const isMac = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform);

/** 56px top bar: breadcrumbs, palette trigger, theme and account (§4). Glass after 8px scroll. */
export function Topbar({ me, onOpenMobileNav }: { me: MeDto; onOpenMobileNav: () => void }) {
  const { pathname } = useLocation();
  const crumbs = breadcrumbsFor(pathname);
  const scrolled = useScrolledPast(8);
  const setCommandOpen = useUiStore((s) => s.setCommandOpen);

  return (
    <header
      className={cn(
        'sticky top-0 z-20 flex h-14 items-center gap-3 border-b border-transparent px-4 transition-[background,box-shadow,border-color] md:px-6',
        scrolled && 'glass shadow-e1',
      )}
    >
      <Button
        variant="ghost"
        size="icon-lg"
        className="md:hidden"
        aria-label="Open navigation"
        onClick={onOpenMobileNav}
      >
        <Menu aria-hidden="true" />
      </Button>
      <nav aria-label="Breadcrumb" className="min-w-0">
        <ol className="flex items-center gap-1.5 text-[13px] text-text-muted">
          {crumbs.map((crumb, i) => {
            const last = i === crumbs.length - 1;
            return (
              <li key={crumb} className="flex min-w-0 items-center gap-1.5">
                {i > 0 ? <ChevronRight aria-hidden="true" className="size-3.5 flex-none" /> : null}
                <span
                  aria-current={last ? 'page' : undefined}
                  className={cn('truncate', last && 'font-medium text-text')}
                >
                  {crumb}
                </span>
              </li>
            );
          })}
        </ol>
      </nav>
      <div className="ml-auto flex items-center gap-1.5">
        <button
          type="button"
          onClick={() => setCommandOpen(true)}
          className="hidden h-9 w-64 items-center gap-2 rounded-sm border bg-surface px-2.5 text-left text-text-faint sm:flex lg:w-72"
        >
          <Search aria-hidden="true" className="size-4" />
          <span className="flex-1 truncate">Search pages</span>
          <kbd className="mono rounded-xs border bg-surface-2 px-1.5 py-0.5 text-[11px] text-text-muted">
            {isMac ? '⌘K' : 'Ctrl K'}
          </kbd>
        </button>
        <Button
          variant="ghost"
          size="icon-lg"
          className="sm:hidden"
          aria-label="Search pages"
          onClick={() => setCommandOpen(true)}
        >
          <Search aria-hidden="true" />
        </Button>
        <ThemeMenu />
        <AccountMenu me={me} />
      </div>
    </header>
  );
}
