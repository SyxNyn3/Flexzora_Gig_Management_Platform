import React, { useState, useEffect } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { useAuth } from '@/contexts/AuthContext';
import SetupChecklist from '@/components/onboarding/SetupChecklist';
import ForwardingCard from '@/components/offers/ForwardingCard';
import CompanyAccessCard from '@/components/dashboard/CompanyAccessCard';
import { supabase } from '@/lib/supabase';
import { useGigs, useApplications, usePayments, useExpenses, useRealtimeNotifications, useNotifications, useSupabaseQuery } from '@/hooks/useSupabaseQuery';
import { fetchLedgerSummary } from '@/lib/ledger';
import { money } from '@/components/marketplace/format';
import ReviewStars from '@/components/reviews/ReviewStars';
import {
  Calendar,
  DollarSign,
  Clock,
  MapPin,
  Wallet,
  Bell,
  ArrowRight,
  CheckCircle,
  AlertCircle,
  Star,
  Briefcase,
  Users,
  Building2,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { format, isToday, isTomorrow } from 'date-fns';
import { PageShell, PageHeader, StatGrid } from '@/components/layout/PageShell';

const WorkerDashboard: React.FC = () => {
  const { profile } = useAuth();
  const navigate = useNavigate();
  const [loading, setLoading] = useState(true);
  const [greeting, setGreeting] = useState('');

  // Fetch data
  const { data: availableGigs = [] } = useGigs({ status: 'published' });
  const { data: myApplicationsRaw } = useApplications({ workerId: profile?.id });
  const myApplications = myApplicationsRaw || [];
  const { data: paymentsRaw } = usePayments({ workerId: profile?.id });
  const payments = paymentsRaw || [];
  useExpenses({ workerId: profile?.id });
  const { data: notifications } = useNotifications(profile?.id);
  const unreadNotifications = (notifications || []).filter((n) => !n.read).length;

  // UX-6: exactly one money figure on Today — "Still owed" from the ledger
  // summary (same RPC LedgerPage reads), current calendar year. Display
  // only: no other page's earnings computation changes. On error the card
  // shows "—" rather than a fabricated $0.
  const ledgerYear = new Date().getFullYear();
  const ledgerSummary = useSupabaseQuery(() => fetchLedgerSummary(ledgerYear), [ledgerYear]);
  const outstandingCents = ledgerSummary.data?.outstanding_cents;

  // UX-4: forwarding card on Today until the worker's first gig_offers row
  // exists, then never again — head-count signal, same discipline as the
  // checklist. null while loading keeps the card hidden until we know.
  const [hasOffers, setHasOffers] = useState<boolean | null>(null);
  useEffect(() => {
    if (!profile?.id) return;
    let cancelled = false;
    supabase.from('gig_offers').select('id', { count: 'exact', head: true })
      .eq('worker_id', profile.id)
      .then(({ count }) => { if (!cancelled) setHasOffers((count ?? 0) > 0); });
    return () => { cancelled = true; };
  }, [profile?.id]);
  
  // Set up real-time notifications
  useRealtimeNotifications(profile?.id, (notification) => {
    // This will automatically show a toast when a new notification arrives
    console.log('New notification received:', notification);
  });

  useEffect(() => {
    const hour = new Date().getHours();
    if (hour < 12) setGreeting('Good morning');
    else if (hour < 17) setGreeting('Good afternoon');
    else setGreeting('Good evening');
    
    // Set loading to false after all data is fetched
    const timer = setTimeout(() => setLoading(false), 1000);
    return () => clearTimeout(timer);
  }, []);

  // PostgREST many-to-one embeds come back as objects, not arrays — normalize both shapes
  const one = <T,>(v: T | T[] | null | undefined): T | undefined =>
    Array.isArray(v) ? v[0] : (v ?? undefined);

  // Schedule from real ACCEPTED applications only — pending/rejected apps
  // are pipeline, not schedule.
  const upcomingGigs = myApplications
    .filter(a => a.status === 'accepted')
    .map(a => ({ a, gig: one(a.gig) }))
    .filter(({ gig }) => !!gig?.start_date && new Date(gig.start_date) >= new Date(new Date().toDateString()))
    .map(({ a, gig }) => ({
      id: gig!.id,
      title: gig!.title,
      company: one(gig!.company)?.name ?? 'Company',
      date: new Date(gig!.start_date),
      time: gig!.end_date
        ? `${format(new Date(gig!.start_date), 'h:mm a')} - ${format(new Date(gig!.end_date), 'h:mm a')}`
        : '',
      location: gig!.location ?? 'TBD',
      rate: a.proposed_rate ?? gig!.hourly_rate ?? 0,
      status: a.status,
      avatar: '',
    }));

  const recentApplications = myApplications.slice(0, 3);

  // Companies the worker is booked with
  const connectedCompanies = [...new Map(
    upcomingGigs.map(g => [g.company, g.company] as const)
  ).values()];
      
  const todaysGigs = upcomingGigs.filter(gig => isToday(gig.date));
  const tomorrowsGigs = upcomingGigs.filter(gig => isTomorrow(gig.date));

  // No dashboard-level earnings totals (UX-6): the payments-derived
  // "Total Earnings"/"This Month" figures competed with the ledger's
  // "Still owed" — the ledger card above is now the single money number.
  const stats = {
    pendingApplications: myApplications.filter(app => app.status === 'pending').length,
    upcomingGigs: upcomingGigs.length,
    // Counts paid payment records, not gigs — labeled "Paid payments".
    completedGigs: payments.filter(p => p.status === 'paid').length,
    rating: profile?.average_rating || 0
  };


  const getStatusColor = (status: string) => {
    switch (status) {
      case 'confirmed': return 'bg-emerald-500/10 text-green-800';
      case 'pending': return 'bg-amber-500/10 text-yellow-800';
      case 'accepted': return 'bg-primary/10 text-primary';
      case 'rejected': return 'bg-destructive/10 text-red-800';
      default: return 'bg-muted text-foreground';
    }
  };

  if (loading && !profile) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <div className="animate-spin rounded-full h-32 w-32 border-b-2 border-primary"></div>
      </div>
    );
  }
  
  // UI-3: Quick Actions data shared by the desktop rail card and the
  // below-xl horizontal row under the header (primary actions must never
  // sit at the bottom of the page on mobile).
  const quickActions = [
    { label: 'Find Available Gigs', icon: Briefcase, primary: true, to: '/gigs' },
    { label: 'My Applications', icon: Clock, primary: false, to: '/applications' },
    { label: 'Money overview', icon: DollarSign, primary: false, to: '/finances' },
    { label: 'Profile & settings', icon: Users, primary: false, to: '/profile' },
  ];

  return (
    <div className="min-h-screen bg-background">
      {/* Header */}
      <div className="bg-card border-b border-border">
        <PageShell width="wide" className="py-6">
          <PageHeader
            title={
              <>
                {greeting}, {profile?.full_name?.split(' ')[0]}! 👋
              </>
            }
            subtitle="Here's what's happening with your gigs today"
            actions={
              <>
                <Button variant="outline" size="sm" onClick={() => navigate('/feed')}>
                  <Bell className="h-4 w-4 mr-2" />
                  {unreadNotifications > 0 ? unreadNotifications : ''}
                </Button>
                <Avatar className="h-10 w-10">
                  <AvatarImage src={profile?.avatar_url} />
                  <AvatarFallback>
                    {profile?.full_name?.split(' ').map(n => n[0]).join('')}
                  </AvatarFallback>
                </Avatar>
              </>
            }
          />
        </PageShell>
      </div>

      <PageShell width="wide">
        {/* UI-3: below xl the rail's primary actions surface as a
            horizontal row directly under the header — never bottom-of-page. */}
        <div className="xl:hidden mb-8">
          <div className="flex gap-2 overflow-x-auto pb-1">
            {quickActions.map((a) => (
              <Button
                key={a.to}
                variant={a.primary ? 'default' : 'outline'}
                size="sm"
                className="shrink-0 min-h-[44px]"
                onClick={() => navigate(a.to)}
              >
                <a.icon className="h-4 w-4 mr-2" />
                {a.label}
              </Button>
            ))}
          </div>
        </div>

        {/* First-run setup checklist — hides itself once done */}
        <div className="mb-8">
          <SetupChecklist />
        </div>
        {/* UX-4: forwarding setup until the first offer lands */}
        {hasOffers === false && <div className="mb-8"><ForwardingCard /></div>}

        {/* Quick Stats — one Ledger-sourced money number (UX-6) plus
            non-money stats. Neutral cards, colored text labels.
            UI-3 StatGrid: 3 stats → grid-cols-2 sm:grid-cols-3 (no
            desktop orphan). */}
        <StatGrid className="mb-8">
          <Card
            className="cursor-pointer hover:border-primary/40 transition-colors"
            onClick={() => navigate('/ledger')}
          >
            <CardContent className="p-4">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm text-emerald-600 dark:text-emerald-400">Still owed</p>
                  {ledgerSummary.loading ? (
                    <div className="h-8 w-28 bg-muted animate-pulse rounded mt-1" />
                  ) : ledgerSummary.error || outstandingCents == null ? (
                    <p className="text-2xl font-bold text-foreground">—</p>
                  ) : (
                    <p className="text-2xl font-bold text-emerald-600 dark:text-emerald-400">
                      {money(outstandingCents / 100)}
                    </p>
                  )}
                  <p className="text-xs text-muted-foreground mt-1">
                    Across platform + off-platform work — from your ledger
                  </p>
                </div>
                <Wallet className="h-8 w-8 text-emerald-600/60 dark:text-emerald-400/60" />
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="p-4">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm text-violet-600 dark:text-violet-400">Paid payments</p>
                  <p className="text-2xl font-bold text-violet-600 dark:text-violet-400">{stats.completedGigs}</p>
                </div>
                <Briefcase className="h-8 w-8 text-violet-600/60 dark:text-violet-400/60" />
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="p-4">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm text-amber-600 dark:text-amber-400">Rating</p>
                  <div className="flex items-center">
                    <p className="text-2xl font-bold text-amber-600 dark:text-amber-400">{stats.rating}</p>
                    <Star className="h-5 w-5 text-amber-500 ml-1" />
                    <ReviewStars rating={stats.rating} size="sm" className="ml-1" />
                  </div>
                </div>
                <Users className="h-8 w-8 text-amber-600/60 dark:text-amber-400/60" />
              </div>
            </CardContent>
          </Card>
        </StatGrid>

        <div className="grid grid-cols-1 xl:grid-cols-3 gap-8">
          {/* Today's Schedule */}
          <div className="xl:col-span-2 space-y-6">
            <Card>
              <CardHeader className="pb-4">
                <div className="flex items-center justify-between">
                  <CardTitle className="flex items-center">
                    <Calendar className="h-5 w-5 mr-2 text-primary" />
                    Today's Schedule
                  </CardTitle>
                  <div className="flex items-center space-x-2">
                    <Button variant="outline" size="sm" onClick={() => navigate('/availability')}>
                      Availability
                    </Button>
                    <Button variant="outline" size="sm" onClick={() => navigate('/calendar')}>
                      View All
                    </Button>
                  </div>
                </div>
              </CardHeader>
              <CardContent>
                {todaysGigs.length > 0 ? (
                  <div className="space-y-4">
                    {todaysGigs.map((gig) => (
                      <div key={gig.id} className="flex items-center p-4 bg-primary/10 rounded-lg border border-primary/30">
                        <div className="text-3xl mr-4">{gig.avatar}</div>
                        <div className="flex-1">
                          <h3 className="font-semibold text-foreground">{gig.title}</h3>
                          <p className="text-sm text-muted-foreground">{gig.company}</p>
                          <div className="flex items-center mt-2 space-x-4 text-sm text-muted-foreground">
                            <div className="flex items-center">
                              <Clock className="h-4 w-4 mr-1" />
                              {gig.time}
                            </div>
                            <div className="flex items-center">
                              <MapPin className="h-4 w-4 mr-1" />
                              {gig.location}
                            </div>
                            <div className="flex items-center">
                              <DollarSign className="h-4 w-4 mr-1" />
                              ${gig.rate}/hr
                            </div>
                          </div>
                        </div>
                        <Badge className={getStatusColor(gig.status)}>
                          {gig.status}
                        </Badge>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="text-center py-8">
                    <Calendar className="h-12 w-12 text-muted-foreground mx-auto mb-4" />
                    <h3 className="text-lg font-medium text-foreground mb-2">No gigs today</h3>
                    <p className="text-muted-foreground mb-4">Take a break or look for new opportunities!</p>
                    <Button onClick={() => navigate('/gigs')}>
                      Browse Available Gigs
                    </Button>
                  </div>
                )}
              </CardContent>
            </Card>

            {/* Tomorrow's Preview */}
            {tomorrowsGigs.length > 0 && (
              <Card>
                <CardHeader className="pb-4">
                  <CardTitle className="flex items-center">
                    <Clock className="h-5 w-5 mr-2 text-emerald-500" />
                    Tomorrow's Preview
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="space-y-3">
                    {tomorrowsGigs.map((gig) => (
                      <div key={gig.id} className="flex items-center p-3 bg-emerald-500/10 rounded-lg border border-emerald-500/30">
                        <div className="text-2xl mr-3">{gig.avatar}</div>
                        <div className="flex-1">
                          <h4 className="font-medium text-foreground">{gig.title}</h4>
                          <p className="text-sm text-muted-foreground">{gig.time} • {gig.location}</p>
                        </div>
                        <Badge className={getStatusColor(gig.status)}>
                          {gig.status}
                        </Badge>
                      </div>
                    ))}
                  </div>
                </CardContent>
              </Card>
            )}

            {/* Available Gigs */}
            <Card>
              <CardHeader className="pb-4">
                <div className="flex items-center justify-between">
                  <CardTitle className="flex items-center">
                    <Briefcase className="h-5 w-5 mr-2 text-purple-600" />
                    New Opportunities
                  </CardTitle>
                  <Button variant="outline" size="sm" onClick={() => navigate('/gigs')}>
                    View All
                  </Button>
                </div>
              </CardHeader>
              <CardContent>
                <div className="space-y-4">
                  {(availableGigs || []).slice(0, 3).map((gig) => (
                    <div 
                      key={gig.id} 
                      className="p-4 border border-border rounded-lg hover:border-primary/40 hover:bg-primary/10 transition-colors cursor-pointer"
                      onClick={() => navigate(`/gigs/${gig.id}`)}
                    >
                      <div className="flex items-start justify-between">
                        <div className="flex-1">
                          <h4 className="font-semibold text-foreground">{gig.title}</h4>
                          <p className="text-sm text-muted-foreground mt-1">{gig.company?.name}</p>
                          <div className="flex items-center mt-2 space-x-4 text-sm text-muted-foreground">
                            <div className="flex items-center">
                              <Calendar className="h-4 w-4 mr-1" />
                              {format(new Date(gig.start_date), 'MMM d')}
                            </div>
                            <div className="flex items-center">
                              <MapPin className="h-4 w-4 mr-1" />
                              {gig.location}
                            </div>
                            {gig.hourly_rate && (
                              <div className="flex items-center">
                                <DollarSign className="h-4 w-4 mr-1" />
                                ${gig.hourly_rate}/hr
                              </div>
                            )}
                          </div>
                        </div>
                        <ArrowRight className="h-5 w-5 text-muted-foreground" />
                      </div>
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>
          </div>

          {/* Sidebar */}
          <div className="space-y-6">
            {/* Dual-role: workers can run a production company under the same login */}
            <CompanyAccessCard />

            {/* Quick Actions */}
            <Card>
              <CardHeader className="pb-4">
                <CardTitle>Quick Actions</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                {quickActions.map((a) => (
                  <Button
                    key={a.to}
                    variant={a.primary ? 'default' : 'outline'}
                    className="w-full justify-start min-h-[44px]"
                    onClick={() => navigate(a.to)}
                  >
                    <a.icon className="h-4 w-4 mr-2" />
                    {a.label}
                  </Button>
                ))}
              </CardContent>
            </Card>

            {/* Recent Applications */}
            <Card>
              <CardHeader className="pb-4">
                <div className="flex items-center justify-between">
                  <CardTitle>Recent Applications</CardTitle>
                  <Button variant="ghost" size="sm" onClick={() => navigate('/applications')}>
                    View All
                  </Button>
                </div>
              </CardHeader>
              <CardContent>
                {recentApplications.length > 0 ? (
                  <div className="space-y-3">
                    {recentApplications.map((application) => (
                      <div key={application.id} className="flex items-center justify-between p-3 bg-muted/40 rounded-lg">
                        <div className="flex-1">
                          <h4 className="font-medium text-sm text-foreground">
                            {application.gig?.title}
                          </h4>
                          <p className="text-xs text-muted-foreground">
                            Applied {format(new Date(application.application_date), 'MMM d')}
                          </p>
                        </div>
                        <Badge className={getStatusColor(application.status)}>
                          {application.status}
                        </Badge>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="text-center py-4">
                    <AlertCircle className="h-8 w-8 text-muted-foreground mx-auto mb-2" />
                    <p className="text-sm text-muted-foreground">No recent applications</p>
                  </div>
                )}
              </CardContent>
            </Card>

            {/* Company Integrations */}
            <Card>
              <CardHeader className="pb-4">
                <div className="flex items-center justify-between">
                  <CardTitle className="flex items-center">
                    <Building2 className="h-5 w-5 mr-2" />
                    Connected Companies
                  </CardTitle>
                </div>
              </CardHeader>
              <CardContent>
                {connectedCompanies.length > 0 ? (
                  <div className="space-y-3">
                    {connectedCompanies.map(name => (
                      <div key={name} className="flex items-center justify-between p-3 bg-emerald-500/10 rounded-lg border border-emerald-500/30">
                        <div className="flex items-center">
                          <Building2 className="h-5 w-5 mr-3 text-muted-foreground" />
                          <div>
                            <p className="font-medium text-sm">{name}</p>
                            <p className="text-xs text-muted-foreground">{upcomingGigs.filter(g => g.company === name).length} upcoming</p>
                          </div>
                        </div>
                        <CheckCircle className="h-4 w-4 text-emerald-500" />
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-sm text-muted-foreground py-4 text-center">
                    No connected companies yet — companies that book you will appear here.
                  </p>
                )}
              </CardContent>
            </Card>

            {/* Performance */}
            <Card>
              <CardHeader className="pb-4">
                <CardTitle>This Month</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="flex items-center justify-between">
                  <span className="text-sm text-muted-foreground">Paid payments</span>
                  <span className="font-semibold">{stats.completedGigs}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-sm text-muted-foreground">Avg. Rating</span>
                  <div className="flex items-center">
                    <span className="font-semibold mr-1">{stats.rating}</span>
                    <Star className="h-4 w-4 text-yellow-500 fill-current" />
                    <ReviewStars rating={stats.rating} size="sm" className="ml-1" />
                  </div>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-sm text-muted-foreground">Response Rate</span>
                  <span className="font-semibold">{Math.round((myApplications.length - stats.pendingApplications) / Math.max(myApplications.length, 1) * 100)}%</span>
                </div>
              </CardContent>
            </Card>
          </div>
        </div>
      </PageShell>
    </div>
  );
};

export default WorkerDashboard;