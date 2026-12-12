import React, { useState } from 'react';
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
import { useAuth } from '@/contexts/AuthContext';
import { useHasCompanyMembership } from '@/hooks/useMarketplace';
import { Bell, Calendar, DollarSign, LogOut, User, Briefcase, Plus, MessageSquare, Users, CalendarDays, Upload, Sparkles, Megaphone, KanbanSquare, FileDown, AlertTriangle, ShieldCheck, Clock, UserCog, Wallet, FileCheck, Menu, X, Landmark, Store, FileSignature, Plug, Mail, Receipt, Rss } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import NotificationCenter from '@/components/notifications/NotificationCenter';
import { useNotifications } from '@/hooks/useSupabaseQuery';
import { COPILOT_ENABLED } from '@/lib/copilot/service';

// Left-sidebar navigation for the logged-in app (was a top navbar).
// Desktop: fixed-width aside, full height, scrollable nav list.
// Mobile: collapses to a hamburger top bar + slide-over drawer.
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
  const { user, profile, signOut } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const [showNotifications, setShowNotifications] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  // Real unread count for the badge — was hardcoded to 3, which showed a
  // phantom count whenever the panel was actually empty.
  const { data: notifications } = useNotifications(profile?.id);
  const unreadCount = (notifications || []).filter((n) => !n.read).length;

  const handleSignOut = async () => {
    await signOut();
    navigate('/auth');
  };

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

  const navLink = (item: NavItem, indented: boolean, key: string) => {
    const Icon = item.icon;
    const active = isItemActive(item);
    return (
      <Link
        key={key}
        to={`${item.path}${item.search ?? ''}`}
        onClick={() => setMobileOpen(false)}
        className={`flex items-center space-x-3 px-3 py-2 rounded-md text-sm font-medium transition-colors ${
          indented ? 'pl-9' : ''
        } ${
          active
            ? 'text-primary bg-primary/10'
            : 'text-muted-foreground hover:text-foreground hover:bg-accent'
        }`}
      >
        <Icon className="w-4 h-4 shrink-0" />
        <span>{item.label}</span>
      </Link>
    );
  };

  const sectionHeader = (label: string, active: boolean, key: string) => (
    <p
      key={key}
      className={`px-3 pt-4 pb-1 text-[11px] font-semibold uppercase tracking-wider ${
        active ? 'text-primary' : 'text-muted-foreground/70'
      }`}
    >
      {label}
    </p>
  );

  // Worker shell: six sections, sub-items always visible (indented).
  // A single-item section (Today) renders the link at header weight —
  // header and link are the same row per the work order.
  const workerNavList = (
    <>
      {workerNavSections.map((section) => {
        const anyActive = section.items.some(isItemActive);
        if (section.items.length === 1) {
          return (
            <div key={section.label} className="pt-2">
              {navLink(section.items[0], false, section.label)}
            </div>
          );
        }
        return (
          <div key={section.label}>
            {sectionHeader(section.label, anyActive, section.label)}
            {section.items.map((item) => navLink(item, true, item.path + (item.search ?? '')))}
          </div>
        );
      })}
      {profile?.role === 'admin' && navLink(waitlistItem, false, 'admin-waitlist')}
      {isWorkerSide && isCompanySide && companyGroupItems.length > 0 && (
        <div>
          {sectionHeader('Company', companyGroupItems.some(isItemActive), 'company')}
          {companyGroupItems.map((item) => navLink(item, true, 'co-' + item.path))}
        </div>
      )}
    </>
  );

  // Company-only shell: the flat 17-item list, unchanged destinations.
  const companyNavList = (
    <>
      {companyNavItems.map((item) => navLink(item, false, item.path))}
      {profile?.role === 'admin' && navLink(waitlistItem, false, 'admin-waitlist')}
    </>
  );

  const navList = (
    <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-1">
      {isWorkerSide ? workerNavList : companyNavList}
    </nav>
  );

  // Shared footer block: notifications + account menu. Rendered at the
  // bottom of the sidebar on desktop and the drawer on mobile.
  const footer = user ? (
    <div className="border-t border-border/60 p-3 space-y-2">
      {/* UX-1 footer destinations: Feed (bell → /feed lands in UX-7),
          Profile & settings, Integrations. */}
      <Link
        to="/feed"
        onClick={() => setMobileOpen(false)}
        className={`flex items-center space-x-3 px-3 py-2 rounded-md text-sm font-medium transition-colors ${
          location.pathname === '/feed'
            ? 'text-primary bg-primary/10'
            : 'text-muted-foreground hover:text-foreground hover:bg-accent'
        }`}
      >
        <Rss className="w-4 h-4 shrink-0" />
        <span>Feed</span>
      </Link>
      <Link
        to="/profile"
        onClick={() => setMobileOpen(false)}
        className={`flex items-center space-x-3 px-3 py-2 rounded-md text-sm font-medium transition-colors ${
          location.pathname === '/profile'
            ? 'text-primary bg-primary/10'
            : 'text-muted-foreground hover:text-foreground hover:bg-accent'
        }`}
      >
        <User className="w-4 h-4 shrink-0" />
        <span>Profile &amp; settings</span>
      </Link>
      <Link
        to="/integrations"
        onClick={() => setMobileOpen(false)}
        className={`flex items-center space-x-3 px-3 py-2 rounded-md text-sm font-medium transition-colors ${
          location.pathname.startsWith('/integrations')
            ? 'text-primary bg-primary/10'
            : 'text-muted-foreground hover:text-foreground hover:bg-accent'
        }`}
      >
        <Plug className="w-4 h-4 shrink-0" />
        <span>Integrations</span>
      </Link>
      <div className="flex items-center gap-2">
        <Button
          variant="ghost"
          size="sm"
          className="relative flex-1 justify-start"
          onClick={() => setShowNotifications(true)}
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
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button className="w-full flex items-center gap-3 px-2 py-2 rounded-md hover:bg-accent transition-colors text-left">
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
    </div>
  ) : null;

  return (
    <>
      {/* Mobile top bar — fixed overlay (the flex row would otherwise treat
          it as a sidebar sibling). Main content pads below it via Layout. */}
      <div className="md:hidden fixed top-0 inset-x-0 z-40 glass glass-strong">
        <div className="flex items-center justify-between h-14 px-4">
          <div className="flex items-center gap-3">
            <Button variant="ghost" size="sm" className="px-2" onClick={() => setMobileOpen(true)} aria-label="Open menu">
              <Menu className="w-5 h-5" />
            </Button>
            <Link to="/dashboard" className="flex items-center space-x-2">
              <div className="w-7 h-7 bg-gradient-to-br from-zinc-500 to-zinc-900 rounded-lg flex items-center justify-center">
                <span className="text-white font-bold text-sm">F</span>
              </div>
              <span className="text-lg font-bold text-foreground">Flex<span className="text-amber-400">zora</span></span>
            </Link>
          </div>
          {user && (
            <div className="flex items-center gap-2">
              {isCompanySide && (
                <Button size="sm" onClick={() => navigate('/gigs/create')} className="bg-gradient-to-r from-blue-600 to-amber-400">
                  <Plus className="w-4 h-4" />
                </Button>
              )}
              <Button variant="ghost" size="sm" className="relative" onClick={() => setShowNotifications(true)}>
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

      {/* Mobile drawer overlay */}
      {mobileOpen && (
        <div className="md:hidden fixed inset-0 z-50 bg-black/60" onClick={() => setMobileOpen(false)}>
          <aside
            className="glass absolute left-0 top-0 h-full w-72 flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between h-14 px-4 border-b border-border/60">
              <Link to="/dashboard" className="flex items-center space-x-2" onClick={() => setMobileOpen(false)}>
                <div className="w-7 h-7 bg-gradient-to-br from-zinc-500 to-zinc-900 rounded-lg flex items-center justify-center">
                  <span className="text-white font-bold text-sm">F</span>
                </div>
                <span className="text-lg font-bold">Flex<span className="text-amber-400">zora</span></span>
              </Link>
              <Button variant="ghost" size="sm" className="px-2" onClick={() => setMobileOpen(false)} aria-label="Close menu">
                <X className="w-5 h-5" />
              </Button>
            </div>
            {user && navList}
            {user ? footer : (
              <div className="border-t border-border/60 p-3 space-y-2">
                <Button variant="outline" className="w-full" onClick={() => { setMobileOpen(false); navigate('/auth'); }}>
                  Sign In
                </Button>
                <Button className="w-full bg-gradient-to-r from-blue-600 to-amber-400" onClick={() => { setMobileOpen(false); navigate('/auth?mode=signup'); }}>
                  Sign Up
                </Button>
              </div>
            )}
          </aside>
        </div>
      )}

      {/* Desktop sidebar */}
      <aside className="glass hidden md:flex flex-col w-60 shrink-0 sticky top-0 h-screen">
        <div className="flex items-center justify-between h-16 px-4 border-b border-border/60">
          <Link to="/dashboard" className="flex items-center space-x-3">
            <div className="w-8 h-8 bg-gradient-to-br from-zinc-500 to-zinc-900 rounded-lg flex items-center justify-center">
              <span className="text-white font-bold text-lg">F</span>
            </div>
            <span className="text-xl font-bold text-foreground">Flex<span className="text-amber-400">zora</span></span>
          </Link>
          {isCompanySide && user && (
            <Button
              size="sm"
              onClick={() => navigate('/gigs/create')}
              className="bg-gradient-to-r from-blue-600 to-amber-400"
            >
              <Plus className="w-4 h-4 mr-1" />
              Gig
            </Button>
          )}
        </div>

        {user && (
          <>
            {navList}
            {footer}
          </>
        )}

        {!user && (
          <div className="p-3 space-y-2 mt-auto">
            <Button variant="outline" className="w-full" onClick={() => navigate('/auth')}>
              Sign In
            </Button>
            <Button className="w-full bg-gradient-to-r from-blue-600 to-amber-400" onClick={() => navigate('/auth?mode=signup')}>
              Sign Up
            </Button>
          </div>
        )}
      </aside>

      <NotificationCenter
        isOpen={showNotifications}
        onClose={() => setShowNotifications(false)}
      />
    </>
  );
};

export default Navbar;
