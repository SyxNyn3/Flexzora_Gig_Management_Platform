import React, { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Tooltip, TooltipContent, TooltipProvider, TooltipTrigger,
} from '@/components/ui/tooltip';
import { useAuth } from '@/contexts/AuthContext';
import { useHasCompanyMembership } from '@/hooks/useMarketplace';
import { useLocalStorage, useMediaQuery } from '@/hooks/useLocalStorage';
import { Bell, Calendar, DollarSign, LogOut, User, Briefcase, Plus, MessageSquare, Users, CalendarDays, Upload, Sparkles, Megaphone, KanbanSquare, FileDown, AlertTriangle, ShieldCheck, Clock, UserCog, Wallet, FileCheck, Menu, X, Landmark, Store, FileSignature, Plug, Mail, Receipt, ChevronDown, PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { useNotifications } from '@/hooks/useSupabaseQuery';
import { COPILOT_ENABLED } from '@/lib/copilot/service';
import { useTheme } from 'next-themes';
import { Sun, Moon } from 'lucide-react';

// Left-sidebar navigation for the logged-in app (was a top navbar).
// Desktop: collapsible w-60 sidebar ↔ w-16 icon rail (UI-1), full height.
// Mobile: hamburger top bar + slide-over drawer (UI-2 mechanics land here).
// All nav data, gates, and the user menu are unchanged — only the chrome moved.

interface NavItem {
  path: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  /** Extra query string appended to the link target (e.g. '?tab=expenses'). */
  search?: string;
  /** Match pathname exactly instead of as a prefix. */
  exact?: boolean;
}

interface NavSection {
  label: string;
  items: NavItem[];
}

const Navbar: React.FC = () => {
  const { user, profile } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  // UX-7: the bell is a link to /feed — FeedPage is the single inbox and
  // marks notifications read on open. NotificationCenter is no longer
  // rendered here (component file kept for now).
  // UI-2 drawer mechanics: `mobileOpen` is the semantic flag (Escape,
  // scroll-lock, focus); `drawerMounted`/`drawerShown` drive the mount +
  // slide animation so close animates before unmount.
  const [mobileOpen, setMobileOpen] = useState(false);
  // UI-5a: theme toggle state — next-themes persists the choice; the
  // button flips dark↔light (default is dark per the provider).
  const { theme, setTheme } = useTheme();
  const [drawerMounted, setDrawerMounted] = useState(false);
  const [drawerShown, setDrawerShown] = useState(false);
  const hamburgerRef = useRef<HTMLButtonElement>(null);
  const drawerRef = useRef<HTMLElement>(null);
  const isDesktop = useMediaQuery('(min-width: 768px)');

  const openDrawer = () => {
    setMobileOpen(true);
    setDrawerMounted(true);
    // Double rAF: paint the off-canvas position first so the slide-in
    // transition actually runs (motion-safe: variant honors reduced-motion).
    requestAnimationFrame(() => requestAnimationFrame(() => setDrawerShown(true)));
  };

  const closeDrawer = () => {
    if (!mobileOpen) return;
    setMobileOpen(false);
    setDrawerShown(false);
    // Match the 200ms transition below; unmount after it finishes.
    window.setTimeout(() => setDrawerMounted(false), 200);
  };

  // Escape closes; body scroll-locks while open; focus moves into the
  // drawer on open and returns to the hamburger on close.
  useEffect(() => {
    if (!mobileOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeDrawer();
    };
    document.addEventListener('keydown', onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    // Focus the close (X) button — first meaningful control in the drawer.
    drawerRef.current?.querySelector<HTMLElement>('button[aria-label="Close menu"]')?.focus();
    const hamburger = hamburgerRef.current;
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
      hamburger?.focus();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mobileOpen]);

  // Crossing into the desktop band unmounts the drawer instantly — no
  // exit animation needed and no scroll-lock may leak across the resize.
  useEffect(() => {
    if (isDesktop && mobileOpen) {
      setMobileOpen(false);
      setDrawerMounted(false);
      setDrawerShown(false);
    }
  }, [isDesktop, mobileOpen]);
  // Real unread count for the badge — was hardcoded to 3, which showed a
  // phantom count whenever the panel was actually empty.
  const { data: notifications } = useNotifications(profile?.id);
  const unreadCount = (notifications || []).filter((n) => !n.read).length;

  // UI-1: sidebar mode. 'fz:sidebar' stores the user's explicit choice
  // ('expanded' | 'rail'); null means no preference — then the 768–1024px
  // tablet band defaults to rail and ≥1024 defaults to expanded. A stored
  // preference always wins over the band default.
  const [sidebarPref, setSidebarPref] = useLocalStorage<'expanded' | 'rail' | null>('fz:sidebar', null);
  const tabletBand = useMediaQuery('(min-width: 768px) and (max-width: 1023px)');
  const rail = sidebarPref ? sidebarPref === 'rail' : tabletBand;
  const toggleRail = () => setSidebarPref(rail ? 'expanded' : 'rail');

  // UI-1: per-section open state. Absent key = follow the active route
  // (auto-open on navigation without writing); an explicit true/false is
  // the user's stored preference and always wins.
  const [openSections, setOpenSections] = useLocalStorage<Record<string, boolean>>('fz:nav-open', {});
  const toggleSection = (label: string, currentlyOpen: boolean) =>
    setOpenSections((prev) => ({ ...prev, [label]: !currentlyOpen }));

  // UX-1: worker nav regrouped 18 flat items → 6 sections. Labels here
  // are the UX-2 destination names (Today / Call offers / Open shifts /
  // Available gigs / Money overview / Tax / Start packs / Gear market /
  // Crew boards / Profile & settings). Every former route is preserved;
  // /feed, /profile, /integrations live in the footer block instead.
  // Companies is a seam only — Start packs + Deal memos group here until
  // the catalog thin slice lands (no /companies route is created).
  const workerNavSections: NavSection[] = [
    { label: 'Today', items: [
      { path: '/dashboard', label: 'Today', icon: Briefcase, exact: true },
    ]},
    { label: 'Calls', items: [
      { path: '/offers', label: 'Call offers', icon: Mail },
      { path: '/shifts', label: 'Open shifts', icon: Calendar },
      { path: '/gigs', label: 'Available gigs', icon: Briefcase },
      { path: '/applications', label: 'Applications', icon: MessageSquare },
    ]},
    { label: 'Calendar', items: [
      { path: '/calendar', label: 'Calendar', icon: CalendarDays },
      { path: '/availability', label: 'Availability', icon: Clock },
    ]},
    { label: 'Companies', items: [
      { path: '/start-pack', label: 'Start packs', icon: FileCheck },
      { path: '/deal-memos', label: 'Deal memos', icon: FileSignature },
    ]},
    { label: 'Money', items: [
      { path: '/ledger', label: 'Ledger', icon: Wallet },
      { path: '/invoices', label: 'Invoices', icon: FileDown },
      { path: '/payouts', label: 'Payouts', icon: DollarSign },
      { path: '/finances', search: '?tab=expenses', label: 'Expenses', icon: Receipt },
      { path: '/finances', label: 'Money overview', icon: DollarSign },
      { path: '/tax-playbook', label: 'Tax', icon: Landmark },
    ]},
    { label: 'Crew', items: [
      { path: '/crew', label: 'Crew boards', icon: Users },
      { path: '/market', label: 'Gear market', icon: Store },
    ]},
  ];

  // Flat lookups for dedup + company-side rendering. /feed and
  // /integrations left both lists — the shared footer owns them now.
  const workerNavItems: NavItem[] = workerNavSections.flatMap((s) => s.items);
  const workerPaths = new Set(workerNavItems.map((i) => i.path));
  const footerPaths = new Set(['/feed', '/profile', '/integrations']);

  const companyNavItems: NavItem[] = [
    { path: '/dashboard', label: 'Dashboard', icon: Briefcase },
    { path: '/events', label: 'Events', icon: CalendarDays },
    { path: '/timesheets', label: 'Timesheets', icon: Calendar },
    { path: '/roster', label: 'Roster', icon: Users },
    { path: '/import', label: 'Import', icon: Upload },
    { path: '/staff', label: 'Staff', icon: Users },
    { path: '/team', label: 'Team', icon: UserCog },
    { path: '/broadcast', label: 'Broadcast', icon: Megaphone },
    { path: '/ops', label: 'Ops', icon: KanbanSquare },
    { path: '/exports', label: 'Exports', icon: FileDown },
    { path: '/deal-memos/manage', label: 'Deal memos', icon: FileSignature },
    { path: '/alerts', label: 'Alerts', icon: AlertTriangle },
    { path: '/cert-reviews', label: 'Cert reviews', icon: ShieldCheck },
    ...(COPILOT_ENABLED ? [{ path: '/copilot', label: 'Copilot', icon: Sparkles }] : []),
    { path: '/gigs', label: 'Gigs', icon: Briefcase },
    { path: '/workforce', label: 'Workforce', icon: Users },
    { path: '/finances', label: 'Finances', icon: DollarSign },
  ];

  // A worker-profile account with a company_members row operates a company
  // under the same login — worker sections first, then the company items
  // under a single "Company" header, deduped by path (and against the
  // footer destinations). No mode switcher — grouping only.
  const hasCompanyMembership = useHasCompanyMembership();
  const isCompanySide = profile?.role === 'company' || hasCompanyMembership;
  const isWorkerSide = profile?.role !== 'company';
  const companyGroupItems = companyNavItems.filter(
    (c) => !workerPaths.has(c.path) && !footerPaths.has(c.path),
  );
  const waitlistItem: NavItem = { path: '/admin/waitlist', label: 'Waitlist', icon: Users };

  // Active matching (UX-1 item 6): /dashboard is exact-only; the two
  // /finances items split on ?tab= (Expenses ↔ Money overview, bogus
  // values land on Money overview); everything else prefix-matches as
  // before. /shifts/:id/crew therefore highlights Calls ▸ Open shifts —
  // documented choice, not both Crew boards and Open shifts.
  const isItemActive = (item: NavItem) => {
    if (item.exact) return location.pathname === item.path;
    if (item.path === '/finances') {
      const isExpensesTab = new URLSearchParams(location.search).get('tab') === 'expenses';
      return location.pathname === '/finances' && isExpensesTab === (item.search === '?tab=expenses');
    }
    return location.pathname.startsWith(item.path);
  };

  // --- Renderers -------------------------------------------------------
  // `railMode` is only ever true for the desktop aside — the mobile
  // drawer always renders the expanded list.

  const navLinkExpanded = (item: NavItem, indented: boolean, key: string, inDrawer: boolean) => {
    const Icon = item.icon;
    const active = isItemActive(item);
    return (
      <Link
        key={key}
        to={`${item.path}${item.search ?? ''}`}
        onClick={closeDrawer}
        className={`flex items-center space-x-3 px-3 py-2 rounded-md text-sm font-medium transition-colors ${
          inDrawer ? 'min-h-[44px]' : ''
        } ${
          indented ? 'pl-9' : ''
        } ${
          active
            ? 'text-primary bg-primary/10'
            : 'text-muted-foreground hover:text-foreground hover:bg-accent/90'
        }`}
      >
        <Icon className="w-4 h-4 shrink-0" />
        <span>{item.label}</span>
      </Link>
    );
  };

  // Icon-rail destination: icon-only link, label exposed via Radix
  // Tooltip on hover AND focus. Active state keeps the primary tint.
  const navLinkRail = (item: NavItem, key: string, sectionPrefix?: string) => {
    const Icon = item.icon;
    const active = isItemActive(item);
    const label = sectionPrefix ? `${sectionPrefix} · ${item.label}` : item.label;
    return (
      <Tooltip key={key}>
        <TooltipTrigger asChild>
          <Link
            to={`${item.path}${item.search ?? ''}`}
            aria-label={label}
            className={`flex items-center justify-center w-10 h-10 mx-auto rounded-md transition-colors ${
              active
                ? 'text-primary bg-primary/10'
                : 'text-muted-foreground hover:text-foreground hover:bg-accent/90'
            }`}
          >
            <Icon className="w-5 h-5" />
          </Link>
        </TooltipTrigger>
        <TooltipContent side="right">{label}</TooltipContent>
      </Tooltip>
    );
  };

  const navLink = (item: NavItem, indented: boolean, key: string, railMode: boolean, sectionPrefix?: string, inDrawer = false) =>
    railMode ? navLinkRail(item, key, sectionPrefix) : navLinkExpanded(item, indented, key, inDrawer);

  // Collapsible section header (expanded mode only — rail renders a
  // divider instead). Real <button> with aria-expanded; the chevron
  // rotates on open.
  const sectionToggle = (label: string, anyActive: boolean, open: boolean, key: string, inDrawer = false) => (
    <button
      key={key}
      type="button"
      aria-expanded={open}
      aria-controls={`nav-section-${key}`}
      onClick={() => toggleSection(label, open)}
      className={`w-full flex items-center justify-between px-3 pt-4 pb-1 text-[11px] font-semibold uppercase tracking-wider transition-colors ${
        inDrawer ? 'min-h-[44px]' : ''
      } ${
        anyActive ? 'text-primary' : 'text-muted-foreground/70 hover:text-foreground'
      }`}
    >
      {label}
      <ChevronDown className={`w-3 h-3 transition-transform ${open ? '' : '-rotate-90'}`} />
    </button>
  );

  // A thin divider marking a section boundary in rail mode.
  const railDivider = (key: string) => (
    <div key={key} className="mx-3 my-2 border-t border-border/60" aria-hidden="true" />
  );

  const workerNavList = (railMode: boolean, inDrawer: boolean) => (
    <>
      {workerNavSections.map((section) => {
        const anyActive = section.items.some(isItemActive);
        // Effective open: stored preference wins; absent → follow the
        // active route (auto-open on navigation, no write needed).
        const open = openSections[section.label] ?? anyActive;
        if (railMode) {
          return (
            <div key={section.label}>
              {section.label !== 'Today' && railDivider(section.label)}
              {section.items.map((item) => navLink(item, false, item.path + (item.search ?? ''), true, section.label))}
            </div>
          );
        }
        if (section.items.length === 1) {
          return (
            <div key={section.label} className="pt-2">
              {navLink(section.items[0], false, section.label, false, undefined, inDrawer)}
            </div>
          );
        }
        return (
          <div key={section.label}>
            {sectionToggle(section.label, anyActive, open, section.label, inDrawer)}
            {open && (
              <div id={`nav-section-${section.label}`} className="space-y-1">
                {section.items.map((item) => navLink(item, true, item.path + (item.search ?? ''), false, undefined, inDrawer))}
              </div>
            )}
          </div>
        );
      })}
      {profile?.role === 'admin' && navLink(waitlistItem, false, 'admin-waitlist', railMode, undefined, inDrawer)}
      {isWorkerSide && isCompanySide && companyGroupItems.length > 0 && (
        railMode ? (
          <div>
            {railDivider('company')}
            {companyGroupItems.map((item) => navLink(item, false, 'co-' + item.path, true, 'Company'))}
          </div>
        ) : (
          <div>
            {sectionToggle('Company', companyGroupItems.some(isItemActive), openSections['Company'] ?? companyGroupItems.some(isItemActive), 'company', inDrawer)}
            {(openSections['Company'] ?? companyGroupItems.some(isItemActive)) && (
              <div id="nav-section-company" className="space-y-1">
                {companyGroupItems.map((item) => navLink(item, true, 'co-' + item.path, false, undefined, inDrawer))}
              </div>
            )}
          </div>
        )
      )}
    </>
  );

  // Company-only shell: the flat list, unchanged destinations. Rail mode
  // shows icons with tooltips; expanded shows the flat list as before.
  const companyNavList = (railMode: boolean, inDrawer: boolean) => (
    <>
      {companyNavItems.map((item) => navLink(item, false, item.path, railMode, undefined, inDrawer))}
      {profile?.role === 'admin' && navLink(waitlistItem, false, 'admin-waitlist', railMode, undefined, inDrawer)}
    </>
  );

  const navList = (railMode: boolean, inDrawer = false) => (
    <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-1">
      {isWorkerSide ? workerNavList(railMode, inDrawer) : companyNavList(railMode, inDrawer)}
    </nav>
  );

  // Shared footer block. Expanded: labeled rows. Rail: icons only with
  // tooltips; the account avatar doubles as the menu trigger (footer
  // icons only + account avatar only per UI-1 spec — exactly one Feed
  // entry, the badged button, in both modes).
  // inDrawer bumps every footer row to the 44px touch-target minimum;
  // desktop keeps the compact density.
  const footerExpanded = (inDrawer: boolean) => (
    <div className="border-t border-border/60 p-3 space-y-2">
      {/* UX-1 footer destinations: Feed (bell → /feed lands in UX-7),
          Profile & settings, Integrations. UI-2 deduped the Feed rows —
          the badged button below is the single Feed entry. */}
      <Link
        to="/profile"
        onClick={closeDrawer}
        className={`flex items-center space-x-3 px-3 py-2 rounded-md text-sm font-medium transition-colors ${
          inDrawer ? 'min-h-[44px]' : ''
        } ${
          location.pathname === '/profile'
            ? 'text-primary bg-primary/10'
            : 'text-muted-foreground hover:text-foreground hover:bg-accent/90'
        }`}
      >
        <User className="w-4 h-4 shrink-0" />
        <span>Profile &amp; settings</span>
      </Link>
      <Link
        to="/integrations"
        onClick={closeDrawer}
        className={`flex items-center space-x-3 px-3 py-2 rounded-md text-sm font-medium transition-colors ${
          inDrawer ? 'min-h-[44px]' : ''
        } ${
          location.pathname.startsWith('/integrations')
            ? 'text-primary bg-primary/10'
            : 'text-muted-foreground hover:text-foreground hover:bg-accent/90'
        }`}
      >
        <Plug className="w-4 h-4 shrink-0" />
        <span>Integrations</span>
      </Link>
      <div className="flex items-center gap-2">
        {/* UI-5a theme toggle — flips dark↔light, persists via next-themes */}
        <Button
          variant="ghost"
          size="sm"
          className={`px-2 ${inDrawer ? 'min-h-[44px] min-w-[44px]' : ''}`}
          onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
          aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
        >
          {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className={`relative flex-1 justify-start ${inDrawer ? 'min-h-[44px]' : ''}`}
          onClick={() => { closeDrawer(); navigate('/feed'); }}
        >
          <Bell className="w-4 h-4 mr-2" />
          Feed
          {unreadCount > 0 && (
            <Badge className="ml-auto h-5 min-w-5 rounded-full px-1 text-xs bg-primary">
              {unreadCount > 99 ? '99+' : unreadCount}
            </Badge>
          )}
        </Button>
      </div>
      <AccountMenu railMode={false} inDrawer={inDrawer} />
    </div>
  );

  const footerRail = (
    <div className="border-t border-border/60 p-2 space-y-1">
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            aria-label="Feed"
            onClick={() => navigate('/feed')}
            className={`relative flex items-center justify-center w-10 h-10 mx-auto rounded-md transition-colors ${
              location.pathname === '/feed'
                ? 'text-primary bg-primary/10'
                : 'text-muted-foreground hover:text-foreground hover:bg-accent/90'
            }`}
          >
            <Bell className="w-5 h-5" />
            {unreadCount > 0 && (
              <Badge className="absolute top-1 right-1 h-4 min-w-4 rounded-full px-0.5 text-[10px] bg-primary">
                {unreadCount > 99 ? '99+' : unreadCount}
              </Badge>
            )}
          </button>
        </TooltipTrigger>
        <TooltipContent side="right">Feed{unreadCount > 0 ? ` (${unreadCount} unread)` : ''}</TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger asChild>
          <Link
            to="/integrations"
            aria-label="Integrations"
            className={`flex items-center justify-center w-10 h-10 mx-auto rounded-md transition-colors ${
              location.pathname.startsWith('/integrations')
                ? 'text-primary bg-primary/10'
                : 'text-muted-foreground hover:text-foreground hover:bg-accent/90'
            }`}
          >
            <Plug className="w-5 h-5" />
          </Link>
        </TooltipTrigger>
        <TooltipContent side="right">Integrations</TooltipContent>
      </Tooltip>
      {/* UI-5a theme toggle — rail mode icon button */}
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
            onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
            className="flex items-center justify-center w-10 h-10 mx-auto rounded-md text-muted-foreground hover:text-foreground hover:bg-accent/90 transition-colors"
          >
            {theme === 'dark' ? <Sun className="w-5 h-5" /> : <Moon className="w-5 h-5" />}
          </button>
        </TooltipTrigger>
        <TooltipContent side="right">{theme === 'dark' ? 'Light mode' : 'Dark mode'}</TooltipContent>
      </Tooltip>
      <AccountMenu railMode />
    </div>
  );

  const footer = user ? (rail ? footerRail : footerExpanded(false)) : null;

  return (
    <TooltipProvider delayDuration={200}>
    <>
      {/* Mobile top bar — fixed overlay (the flex row would otherwise treat
          it as a sidebar sibling). Main content pads below it via Layout. */}
      <div className="md:hidden fixed top-0 inset-x-0 z-40 glass glass-strong">
        <div className="flex items-center justify-between h-14 px-4">
          <div className="flex items-center gap-3">
            <Button
              ref={hamburgerRef}
              variant="ghost"
              size="sm"
              className="px-2 min-h-[44px] min-w-[44px]"
              onClick={openDrawer}
              aria-label="Open menu"
              aria-expanded={mobileOpen}
              aria-controls="mobile-nav-drawer"
            >
              <Menu className="w-5 h-5" />
            </Button>
            <Link to="/dashboard" className="flex items-center space-x-2">
              <div className="w-7 h-7 bg-gradient-to-br from-muted-foreground/60 to-foreground/80 rounded-lg flex items-center justify-center">
                <span className="text-white font-bold text-sm">F</span>
              </div>
              <span className="text-lg font-bold text-foreground">Flex<span className="text-primary">zora</span></span>
            </Link>
          </div>
          {user && (
            <div className="flex items-center gap-2">
              {isCompanySide && (
                <Button size="sm" onClick={() => navigate('/gigs/create')} className="bg-gradient-to-r from-primary-dark to-primary">
                  <Plus className="w-4 h-4" />
                </Button>
              )}
              <Button variant="ghost" size="sm" className="relative" onClick={() => navigate('/feed')} aria-label="Feed">
                <Bell className="w-5 h-5" />
                {unreadCount > 0 && (
                  <Badge className="absolute -top-1 -right-1 h-5 min-w-5 rounded-full px-1 text-xs bg-primary">
                    {unreadCount > 99 ? '99+' : unreadCount}
                  </Badge>
                )}
              </Button>
            </div>
          )}
        </div>
      </div>

      {/* Mobile drawer — UI-2: slide animation (motion-safe honors
          prefers-reduced-motion), Escape/backdrop/X/destination-tap all
          close, body scroll-lock + focus in/out handled by the effect
          above, rows ≥44px, width capped at 85vw. */}
      {drawerMounted && (
        <div
          className={`md:hidden fixed inset-0 z-50 bg-black/60 transition-opacity duration-200 ${
            drawerShown ? 'opacity-100' : 'opacity-0'
          }`}
          onClick={closeDrawer}
        >
          <aside
            id="mobile-nav-drawer"
            ref={drawerRef}
            role="dialog"
            aria-modal="true"
            aria-label="Navigation"
            className={`glass absolute left-0 top-0 h-full w-72 max-w-[85vw] flex flex-col transition-transform duration-200 ease-out motion-reduce:transition-none ${
              drawerShown ? 'translate-x-0' : '-translate-x-full'
            }`}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between h-14 px-4 border-b border-border/60">
              <Link to="/dashboard" className="flex items-center space-x-2" onClick={closeDrawer}>
                <div className="w-7 h-7 bg-gradient-to-br from-muted-foreground/60 to-foreground/80 rounded-lg flex items-center justify-center">
                  <span className="text-white font-bold text-sm">F</span>
                </div>
                <span className="text-lg font-bold">Flex<span className="text-primary">zora</span></span>
              </Link>
              <Button variant="ghost" size="sm" className="px-2 min-h-[44px] min-w-[44px]" onClick={closeDrawer} aria-label="Close menu">
                <X className="w-5 h-5" />
              </Button>
            </div>
            {user && navList(false, true)}
            {user ? footerExpanded(true) : (
              <div className="border-t border-border/60 p-3 space-y-2">
                <Button variant="outline" className="w-full min-h-[44px]" onClick={() => { closeDrawer(); navigate('/auth'); }}>
                  Sign In
                </Button>
                <Button className="w-full min-h-[44px] bg-gradient-to-r from-primary-dark to-primary" onClick={() => { closeDrawer(); navigate('/auth?mode=signup'); }}>
                  Sign Up
                </Button>
              </div>
            )}
          </aside>
        </div>
      )}

      {/* Desktop sidebar — w-60 expanded ↔ w-16 icon rail (UI-1). */}
      <aside className={`glass hidden md:flex flex-col shrink-0 sticky top-0 h-screen transition-[width] duration-200 motion-reduce:transition-none ${rail ? 'w-16' : 'w-60'}`}>
        <div className={`flex items-center border-b border-border/60 h-16 ${rail ? 'justify-center px-2' : 'justify-between px-4'}`}>
          {rail ? (
            <Link to="/dashboard" aria-label="Flexzora dashboard" className="w-8 h-8 bg-gradient-to-br from-muted-foreground/60 to-foreground/80 rounded-lg flex items-center justify-center shrink-0">
              <span className="text-white font-bold text-lg">F</span>
            </Link>
          ) : (
            <>
              <Link to="/dashboard" className="flex items-center space-x-3">
                <div className="w-8 h-8 bg-gradient-to-br from-muted-foreground/60 to-foreground/80 rounded-lg flex items-center justify-center">
                  <span className="text-white font-bold text-lg">F</span>
                </div>
                <span className="text-xl font-bold text-foreground">Flex<span className="text-primary">zora</span></span>
              </Link>
              {isCompanySide && user && (
                <Button
                  size="sm"
                  onClick={() => navigate('/gigs/create')}
                  className="bg-gradient-to-r from-primary-dark to-primary"
                >
                  <Plus className="w-4 h-4 mr-1" />
                  Gig
                </Button>
              )}
            </>
          )}
        </div>

        {user && (
          <>
            {navList(rail)}
            {footer}
          </>
        )}

        {/* Rail/expanded toggle — reachable and labeled in both states. */}
        <div className={`border-t border-border/60 p-2 ${rail ? 'flex justify-center' : ''}`}>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="sm"
                onClick={toggleRail}
                aria-label={rail ? 'Expand sidebar' : 'Collapse sidebar'}
                className={rail ? 'w-10 h-10 px-0' : 'w-full justify-start'}
              >
                {rail ? <PanelLeftOpen className="w-5 h-5" /> : <PanelLeftClose className="w-4 h-4 mr-2" />}
                {!rail && <span>Collapse</span>}
              </Button>
            </TooltipTrigger>
            <TooltipContent side="right">{rail ? 'Expand sidebar' : 'Collapse sidebar'}</TooltipContent>
          </Tooltip>
        </div>

        {!user && (
          <div className="p-3 space-y-2 mt-auto">
            <Button variant="outline" className="w-full" onClick={() => navigate('/auth')}>
              Sign In
            </Button>
            <Button className="w-full bg-gradient-to-r from-primary-dark to-primary" onClick={() => navigate('/auth?mode=signup')}>
              Sign Up
            </Button>
          </div>
        )}
      </aside>

    </>
    </TooltipProvider>
  );
};

// Account dropdown — extracted so the rail can render the avatar-only
// trigger while expanded keeps the full name/email row. Same menu items.
const AccountMenu: React.FC<{ railMode: boolean; inDrawer?: boolean }> = ({ railMode, inDrawer }) => {
  const { profile, signOut } = useAuth();
  const navigate = useNavigate();
  const handleSignOut = async () => {
    await signOut();
    navigate('/auth');
  };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        {railMode ? (
          <button className="w-10 h-10 mx-auto rounded-md hover:bg-accent/90 transition-colors flex items-center justify-center" aria-label="Account menu">
            <Avatar className="h-8 w-8">
              <AvatarImage src={profile?.avatar_url || ''} alt={profile?.full_name || ''} />
              <AvatarFallback>
                {profile?.full_name?.split(' ').map(n => n[0]).join('') || 'U'}
              </AvatarFallback>
            </Avatar>
          </button>
        ) : (
          <button className={`w-full flex items-center gap-3 px-2 py-2 rounded-md hover:bg-accent/90 transition-colors text-left ${inDrawer ? 'min-h-[44px]' : ''}`}>
            <Avatar className="h-8 w-8">
              <AvatarImage src={profile?.avatar_url || ''} alt={profile?.full_name || ''} />
              <AvatarFallback>
                {profile?.full_name?.split(' ').map(n => n[0]).join('') || 'U'}
              </AvatarFallback>
            </Avatar>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium truncate">{profile?.full_name}</p>
              <p className="text-xs text-muted-foreground truncate">{profile?.email}</p>
            </div>
          </button>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-56" align="start" forceMount>
        <DropdownMenuLabel className="font-normal">
          <div className="flex flex-col space-y-1">
            <p className="text-sm font-medium leading-none">{profile?.full_name}</p>
            <p className="text-xs leading-none text-muted-foreground">{profile?.email}</p>
            <Badge variant="outline" className="w-fit mt-1">
              {profile?.role ? profile.role.charAt(0).toUpperCase() + profile.role.slice(1) : 'User'}
            </Badge>
          </div>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => navigate('/profile')}>
          <User className="mr-2 h-4 w-4" />
          <span>Profile &amp; settings</span>
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => navigate('/calendar')}>
          <Calendar className="mr-2 h-4 w-4" />
          <span>Calendar</span>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={handleSignOut}>
          <LogOut className="mr-2 h-4 w-4" />
          <span>Log out</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

export default Navbar;
