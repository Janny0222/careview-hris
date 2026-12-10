import { motion, useReducedMotion } from 'motion/react';
import { useState, type ReactNode } from 'react';
import { Outlet, useMatches } from 'react-router';
import { NoAccess } from '@/components/app/common';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet';
import { useMe } from '@/features/auth/api';
import { isBackOffice } from '@/lib/nav';
import { CommandPalette } from './CommandPalette';
import { SidebarBrand, Sidebar, SidebarNav } from './Sidebar';
import { Topbar } from './Topbar';

export function SkipLink() {
  return (
    <a
      href="#main"
      className="fixed top-2 -left-[999px] z-50 rounded-sm bg-surface px-3 py-2 font-medium shadow-e2 focus:left-2"
    >
      Skip to main content
    </a>
  );
}

/**
 * Fades the page in when the page changes (150ms), or not at all under reduced motion. Keyed by
 * the matched route, not the path, so a route that only changes a param (an open employee record)
 * keeps its page, and the page keeps its state.
 */
export function RouteFade({ children }: { children: ReactNode }) {
  const matches = useMatches();
  const routeKey = matches[matches.length - 1]?.id;
  const reduceMotion = useReducedMotion();
  return (
    <motion.div
      key={routeKey}
      initial={reduceMotion ? false : { opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: reduceMotion ? 0 : 0.15, ease: 'easeOut' }}
    >
      {children}
    </motion.div>
  );
}

/** Back-office shell: navy sidebar, top bar, command palette (§4). Employees never see it. */
export function AppShell() {
  const { data: me } = useMe();
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  // RequireAuth guarantees a user; this only narrows the type.
  if (!me) return null;

  if (!isBackOffice(me)) {
    return (
      <main id="main" className="px-4">
        <NoAccess homeTo="/me" />
      </main>
    );
  }

  return (
    <div className="flex min-h-svh bg-background">
      <SkipLink />
      <Sidebar me={me} className="hidden md:flex" />
      <Sheet open={mobileNavOpen} onOpenChange={setMobileNavOpen}>
        <SheetContent side="left" className="w-72 border-none bg-frame px-3 py-4 text-frame-text">
          <SheetTitle className="sr-only">Navigation</SheetTitle>
          <SheetDescription className="sr-only">Pages you can open</SheetDescription>
          <SidebarBrand />
          <SidebarNav me={me} onNavigate={() => setMobileNavOpen(false)} />
        </SheetContent>
      </Sheet>
      <div className="flex min-w-0 flex-1 flex-col">
        <Topbar me={me} onOpenMobileNav={() => setMobileNavOpen(true)} />
        <main
          id="main"
          tabIndex={-1}
          className="mx-auto w-full max-w-[1600px] flex-1 px-4 pt-2 pb-12 outline-none md:px-6"
        >
          <RouteFade>
            <Outlet />
          </RouteFade>
        </main>
      </div>
      <CommandPalette me={me} />
    </div>
  );
}
