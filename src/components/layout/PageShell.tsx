import React from 'react';

// PageShell — the single page container primitive (UI-3). Every migrated
// page renders inside one of three widths; no page hand-rolls
// max-width/padding after adoption.
//
// Widths:
//   content (max-w-5xl, default) — lists, forms, detail pages
//   wide    (max-w-7xl)          — dashboards, calendar, ops, market browse
//   narrow  (max-w-3xl)          — settings-like pages, memos, cert review
//
// Padding is identical everywhere: px-4 sm:px-6 lg:px-8 py-6 sm:py-8.

export type PageWidth = 'content' | 'wide' | 'narrow';

const WIDTH_CLASS: Record<PageWidth, string> = {
  content: 'max-w-5xl',
  wide: 'max-w-7xl',
  narrow: 'max-w-3xl',
};

interface PageShellProps {
  width?: PageWidth;
  children: React.ReactNode;
  className?: string;
}

export const PageShell: React.FC<PageShellProps> = ({ width = 'content', children, className }) => (
  <div className={`mx-auto w-full ${WIDTH_CLASS[width]} px-4 sm:px-6 lg:px-8 py-6 sm:py-8 ${className ?? ''}`}>
    {children}
  </div>
);

// PageHeader — one title size everywhere (text-2xl font-semibold), optional
// subtitle, and an actions slot that wraps BELOW the title on mobile
// (flex-wrap) instead of pinning far-right; sm:ml-auto restores the
// right-aligned desktop layout. Header actions stay reachable at 360px.

interface PageHeaderProps {
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  actions?: React.ReactNode;
  className?: string;
}

export const PageHeader: React.FC<PageHeaderProps> = ({ title, subtitle, actions, className }) => (
  <div className={`flex flex-wrap items-start gap-3 ${className ?? ''}`}>
    <div className="min-w-0">
      <h1 className="text-2xl font-semibold text-foreground">{title}</h1>
      {subtitle && <p className="mt-1 text-sm text-muted-foreground">{subtitle}</p>}
    </div>
    {actions && <div className="flex flex-wrap items-center gap-3 sm:ml-auto">{actions}</div>}
  </div>
);

// StatGrid — shared stat-card grid. Orphan rule (UI-3, documented choice):
//   • ≤2 stats  → grid-cols-2 (mobile) / lg:grid-cols-4 is irrelevant
//   • 3 stats   → grid-cols-2 sm:grid-cols-3 — kills the desktop 4-col
//                 orphan; mobile keeps the accepted 2+1 baseline
//   • 4+ stats  → grid-cols-2 lg:grid-cols-4
// Count is derived from React.Children so callers don't pass it.

interface StatGridProps {
  children: React.ReactNode;
  className?: string;
}

export const StatGrid: React.FC<StatGridProps> = ({ children, className }) => {
  const count = React.Children.count(children);
  const cols = count === 3
    ? 'grid-cols-2 sm:grid-cols-3'
    : 'grid-cols-2 lg:grid-cols-4';
  return <div className={`grid ${cols} gap-4 ${className ?? ''}`}>{children}</div>;
};

// CardGrid — card collections with one gap/breakpoint rule.

interface CardGridProps {
  children: React.ReactNode;
  className?: string;
}

export const CardGrid: React.FC<CardGridProps> = ({ children, className }) => (
  <div className={`grid gap-4 sm:grid-cols-2 lg:grid-cols-3 ${className ?? ''}`}>{children}</div>
);

// StickyActionBar — mobile sticky bottom bar for pages with ONE primary
// CTA. Sticky (not fixed) so it participates in flow; safe-area padding
// keeps it clear of the home indicator; pages add bottom padding via
// PageShell's py-* so the bar never covers the last content row.
// Apply only where a primary CTA already exists — never invent CTAs.

interface StickyActionBarProps {
  children: React.ReactNode;
  className?: string;
}

export const StickyActionBar: React.FC<StickyActionBarProps> = ({ children, className }) => (
  <div
    className={`sticky bottom-0 z-30 -mx-4 sm:-mx-6 lg:-mx-8 mt-6 border-t border-border/60 bg-background/80 backdrop-blur-md px-4 sm:px-6 lg:px-8 pt-3 ${
      // safe-area inset as minimum bottom padding on notched devices
      'pb-[max(0.75rem,env(safe-area-inset-bottom))]'
    } ${className ?? ''}`}
  >
    <div className="mx-auto flex w-full max-w-5xl items-center gap-3">{children}</div>
  </div>
);
