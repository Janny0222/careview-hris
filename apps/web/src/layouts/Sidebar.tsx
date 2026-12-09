import type { MeDto } from '@careview/shared';
import { ChevronsLeft } from 'lucide-react';
import { motion, useReducedMotion } from 'motion/react';
import { NavLink } from 'react-router';
import { BrandMark } from '@/components/app/common';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { buildNav, type NavGroup, type NavItem } from '@/lib/nav';
import { cn } from '@/lib/utils';
import { useUiStore } from '@/stores/ui';

const EXPANDED = 256;
const COLLAPSED = 72;

function groupItems(items: NavItem[]): [NavGroup, NavItem[]][] {
  const groups = new Map<NavGroup, NavItem[]>();
  for (const item of items) groups.set(item.group, [...(groups.get(item.group) ?? []), item]);
  return [...groups.entries()];
}

function NavEntry({
  item,
  collapsed,
  onNavigate,
}: {
  item: NavItem;
  collapsed: boolean;
  onNavigate?: () => void;
}) {
  const Icon = item.icon;
  const link = (
    <NavLink
      to={item.to}
      end
      onClick={onNavigate}
      aria-label={collapsed ? item.label : undefined}
      className={({ isActive }) =>
        cn(
          'relative flex h-9 items-center gap-3 rounded-sm px-2.5 font-medium whitespace-nowrap text-frame-text transition-colors',
          'hover:bg-frame-strong/5 hover:text-frame-strong',
          isActive &&
            'bg-primary/15 text-frame-strong before:absolute before:top-2 before:bottom-2 before:-left-3 before:w-[3px] before:rounded-r-[3px] before:bg-frame-active',
          collapsed && 'justify-center px-0',
        )
      }
    >
      <Icon aria-hidden="true" className="size-[18px] flex-none" />
      {collapsed ? null : <span>{item.label}</span>}
    </NavLink>
  );
  if (!collapsed) return link;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{link}</TooltipTrigger>
      <TooltipContent side="right">{item.label}</TooltipContent>
    </Tooltip>
  );
}

/** The navigation list itself, shared by the desktop sidebar and the mobile sheet. */
export function SidebarNav({
  me,
  collapsed = false,
  onNavigate,
}: {
  me: MeDto;
  collapsed?: boolean;
  onNavigate?: () => void;
}) {
  return (
    <nav aria-label="Main" className="flex flex-col gap-0.5">
      {groupItems(buildNav(me)).map(([group, items]) => (
        <div key={group} className="flex flex-col gap-0.5">
          {collapsed ? (
            <div className="mx-2.5 my-2 h-px bg-frame-strong/10" aria-hidden="true" />
          ) : (
            <p className="px-2.5 pt-3.5 pb-1.5 text-xs whitespace-nowrap text-frame-muted">{group}</p>
          )}
          {items.map((item) => (
            <NavEntry key={item.key} item={item} collapsed={collapsed} onNavigate={onNavigate} />
          ))}
        </div>
      ))}
    </nav>
  );
}

export function SidebarBrand({ collapsed = false }: { collapsed?: boolean }) {
  return (
    <div className={cn('flex items-center gap-2.5 px-1.5 pt-1 pb-3', collapsed && 'justify-center px-0')}>
      <BrandMark />
      {collapsed ? null : (
        <div className="min-w-0 leading-tight">
          <span className="block font-heading text-base font-bold tracking-[-0.02em] text-frame-strong">
            Careview
          </span>
          <span className="block text-[11px] text-frame-muted">HRIS</span>
        </div>
      )}
    </div>
  );
}

/** Desktop sidebar: the navy frame, 256px expanded or 72px icon-only (§4). */
export function Sidebar({ me, className }: { me: MeDto; className?: string }) {
  const collapsed = useUiStore((s) => s.sidebarCollapsed);
  const toggleSidebar = useUiStore((s) => s.toggleSidebar);
  const reduceMotion = useReducedMotion();

  return (
    <motion.aside
      initial={false}
      animate={{ width: collapsed ? COLLAPSED : EXPANDED }}
      transition={{ duration: reduceMotion ? 0 : 0.2, ease: [0.2, 0.8, 0.2, 1] }}
      style={{ width: collapsed ? COLLAPSED : EXPANDED }}
      className={cn(
        'sticky top-0 h-svh flex-none flex-col overflow-hidden bg-frame px-3 py-4 text-frame-text',
        className,
      )}
    >
      <SidebarBrand collapsed={collapsed} />
      <SidebarNav me={me} collapsed={collapsed} />
      <div className="flex-1" />
      <button
        type="button"
        onClick={toggleSidebar}
        aria-expanded={!collapsed}
        aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
        className={cn(
          'flex h-9 items-center gap-3 rounded-sm px-2.5 whitespace-nowrap text-frame-muted hover:text-frame-strong',
          collapsed && 'justify-center px-0',
        )}
      >
        <ChevronsLeft
          aria-hidden="true"
          className={cn('size-[18px] flex-none transition-transform', collapsed && 'rotate-180')}
        />
        {collapsed ? null : <span>Hide</span>}
      </button>
    </motion.aside>
  );
}
