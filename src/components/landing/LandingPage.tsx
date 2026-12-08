import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { Button } from '@/components/ui/button';
import { StageBuild } from './StageBuild';
import {
  ArrowRight,
  BookOpen,
  CalendarDays,
  Car,
  ChevronDown,
  FileText,
  FolderLock,
  MapPin,
  Scale,
} from 'lucide-react';
import { CREW_ROLE_GROUPS } from '@/components/waitlist/funnelOptions';

/* ------------------------------------------------------------------ */
/* LandingPage v2 — Diffui direction: option A top half (cinematic     */
/* hero + blueprint build moment) spliced with option B bottom half    */
/* (pain-led photo cards, role cards, company door, founding crew).    */
/* Backstage-industrial: near-black, one amber accent, condensed       */
/* display type + monospace call-sheet details.                        */
/* ------------------------------------------------------------------ */

/* image sources — plain photos use cover, collage panels use sprite crops.
   collage-life: 2048x1024, 3 cols x 2 rows -> each panel exactly 4:3 (pain cards).
   collage-roles: 1280x1600, 3 cols x 3 rows -> each panel exactly 4:5 (role cards). */
interface CardImg { src: string; size?: string; pos?: string }

const COL_LIFE = '/landing/collage-life.webp';
const COL_ROLE = '/landing/collage-roles.webp';

const A = (c: number, r: number): CardImg => ({ src: COL_LIFE, size: '300% 200%', pos: `${c * 50}% ${r * 100}%` });
const B = (c: number, r: number): CardImg => ({ src: COL_ROLE, size: '300% 300%', pos: `${c * 50}% ${r * 50}%` });
const P = (src: string, pos = '50% 50%', size = 'cover'): CardImg => ({ src, pos, size });
/* hero variant — aspect-preserving panel crop (hero is wider than 4:3, so
   fixing both axes would stretch faces; '300% auto' crops top/bottom instead).
   Row matters here: the sprite is 3 cols x 2 rows and '300% auto' renders it
   3x container width x 1.5x container width tall, so each row band is 0.75x
   container-width tall. background-position-y must land the viewport inside
   the right band — 50% sits exactly on the seam and shows half of each row
   (the "cut in half, bottom on top" bug). ~12.5%/87.5% keeps the window
   inside row 0/row 1 across wide viewport aspects. */
const HA = (c: number, r: number): CardImg => ({
  src: COL_LIFE,
  size: '300% auto',
  pos: `${c * 50}% ${r === 0 ? '12.5%' : '87.5%'}`,
});

function useMediaQuery(query: string) {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const f = () => setMatches(mq.matches);
    mq.addEventListener('change', f);
    return () => mq.removeEventListener('change', f);
  }, [query]);
  return matches;
}

/** Crossfading stack of card images — collage panels and photos alike.
    `captions` (optional, hero only) shows a mono call-sheet line that
    swaps with the active image so rotating pictures always arrive with
    a word about what they are — a silent photo carousel tells a first
    -time visitor nothing about the product. */
const Crossfade: React.FC<{ images: CardImg[]; captions?: string[]; interval?: number; label: string }> = ({ images, captions, interval = 5200, label }) => {
  const [i, setI] = useState(0);
  useEffect(() => {
    setI(0);
    if (images.length < 2) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const t = setInterval(() => setI((v) => (v + 1) % images.length), interval);
    return () => clearInterval(t);
  }, [images.length, interval]);
  return (
    <div className="absolute inset-0" role="img" aria-label={label}>
      {images.map((im) => (
        <div
          key={`${im.src}-${im.pos ?? ''}-${im.size ?? ''}`}
          aria-hidden="true"
          className={`absolute inset-0 transition-opacity duration-1000 ${images.indexOf(im) === i ? 'opacity-100' : 'opacity-0'}`}
          style={{
            backgroundImage: `url("${im.src}")`,
            backgroundSize: im.size ?? 'cover',
            backgroundPosition: im.pos ?? '50% 50%',
          }}
        />
      ))}
      {captions && captions.length > 0 && (
        <div className="absolute inset-x-0 bottom-14 sm:bottom-16 z-10 px-4 sm:px-6 lg:px-8 pointer-events-none">
          <AnimatePresence mode="wait">
            <motion.p
              key={i}
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.4, ease: 'easeOut' }}
              className="font-mono text-[10px] sm:text-xs tracking-[0.3em] uppercase text-amber-300/90 drop-shadow-[0_1px_4px_rgba(0,0,0,0.9)]"
            >
              {captions[i % captions.length]}
            </motion.p>
          </AnimatePresence>
        </div>
      )}
    </div>
  );
};

const painCards: { images: CardImg[]; alt: string; title: string; sub: string; details: string[] }[] = [
  {
    images: [A(0, 0), A(2, 1)],
    alt: 'Phone showing a job feed with load-in, show call and load-out offers',
    title: "Every company's calls land in one feed.",
    sub: 'Tour Co, Festival Prod, Stadium Ops — one sheet, not ten threads.',
    details: [
      'Calls from every company you roll with land in one feed — no digging through ten text threads.',
      'Rate, call time, venue and position are on the post. Tap to claim, confirmation texts itself.',
      'Your crew card decides what you see first — calls matched to your skills, not broadcast spam.',
    ],
  },
  {
    images: [A(1, 0), A(1, 1), P('/landing/pain-car.webp', '50% 42%', 'auto 124%')],
    alt: 'Crew member resting in a van between cities, crew carpool',
    title: 'Stop sleeping in the car alone.',
    sub: 'Split lodging and rides with crew already on the call.',
    details: [
      'Crew on the same call can flag a spare seat or an open hotel bed before anyone books solo.',
      'Call sheets mark crew-safe parking — if you\'re crashing in the car, at least park with the crew around you.',
      'Gas and lodging splits settle inside the call, so nobody chases IOUs at load-out.',
    ],
  },
  {
    images: [A(2, 0), P('/landing/pain-food-v2.webp')],
    alt: 'Mixed crew of stagehands sharing pizza off a road case, hard hats nearby',
    title: 'One food run feeds the whole crew.',
    sub: 'Pool the run instead of $30 a head at the venue window.',
    details: [
      'One runner, one list — drop your order on the call sheet and chip in without the cash scramble.',
      'Totals settle themselves in the app. The venue-window markup dies here.',
    ],
  },
  {
    images: [A(0, 1), A(2, 1)],
    alt: 'Road case with an amber tape strip and steel latches',
    title: 'Your pay is on paper before you lift a case.',
    sub: 'Rate, hours and OT written down up front — before you lift a case.',
    details: [
      'Rate, hours and OT terms are written on the call before you agree — no surprises at load-out.',
      'Payment terms are on the post up front — you know what you are owed before the call sheet goes out.',
      'GPS clock-in kills the paper timesheet — and the pay rules for your state are right there with it.',
    ],
  },
];

/* "Free for crew" grid — every line item is a shipped feature, not a
   promise. Copy rules: no "no fees" claim (invoices carry a platform
   fee), ledger/start-pack shipped in PR #171. Escrow-backed calls was
   removed 2026-11-08: we don't control the escrow provider yet, so the
   page can't claim it (same reason the pain-card and company-band copy
   below no longer promise escrow). */
const crewFeatures: { icon: React.ComponentType<{ className?: string }>; title: string; sub: string }[] = [
  { icon: CalendarDays, title: 'One feed for every call', sub: 'Calls from every company you roll with — rate, call time and venue on the post. Tap to claim.' },
  { icon: MapPin, title: 'GPS clock-in/out', sub: 'Digital timesheets tied to the shift. No paper sheet, no "I forgot to write it down".' },
  { icon: Car, title: 'Crew splits that settle', sub: 'Rides, bunks and food runs pool on the call sheet. IOUs settle in-app, not in cash at load-out.' },
  { icon: FileText, title: 'Invoices & exports', sub: 'Invoice companies directly. Earnings statements, CSV and PDF — your records stay portable.' },
  { icon: FolderLock, title: 'Paperwork vault', sub: 'W-9 wizard, I-9 and compliance docs in one place. Start-pack checklists track what each production needs.' },
  { icon: BookOpen, title: 'Work ledger', sub: 'Mileage, per diem and off-platform income in one ledger — always know what every company owes you.' },
  { icon: Scale, title: 'Pay rules by state', sub: 'Payday law, overtime triggers and break rules for every state. Free reference, no signup.' },
];

/* `dept` links a card to a CREW_ROLE_GROUPS entry — tiered departments
   expand in place to seat picks instead of navigating straight away */
const roleCards: { images: CardImg[]; alt: string; title: string; sub: string; dept?: string; seat?: string }[] = [
  { images: [B(0, 0), P('/landing/role-rigger.webp')], alt: 'Rigger in a harness climbing box truss', title: 'Rigging', sub: 'Heights pay different', dept: 'Rigging' },
  { images: [B(1, 0), P('/landing/role-audio.webp')], alt: 'A1 audio engineer at the FOH console', title: 'Audio', sub: 'Make it hit', dept: 'Audio' },
  { images: [B(2, 0), P('/landing/role-lighting.webp')], alt: 'Lighting tech focusing a moving head in haze', title: 'Lighting', sub: 'Shape the moment', dept: 'Lighting' },
  { images: [B(0, 1), P('/landing/role-video.webp')], alt: 'Video tech building a massive LED wall', title: 'Video', sub: 'Big picture people', dept: 'Video' },
  { images: [B(1, 1), P('/landing/role-stagehand.webp')], alt: 'Stagehands pushing road cases up a ramp', title: 'Stagehands', sub: 'The show moves because of you' },
  { images: [B(2, 1), P('/landing/pain-case.webp', '32% 55%', 'auto 142%')], alt: 'Backline tech beside amps and guitar cases', title: 'Backline', sub: 'The boxes wait for you' },
  { images: [B(0, 2), P('/landing/closer-badge.webp')], alt: 'Stage manager with headset and clipboard', title: 'Stage Managers', sub: 'You call it, they move' },
  { images: [B(1, 2)], alt: 'Wardrobe hand sorting jackets on a rack', title: 'Wardrobe', sub: 'Look sharp, stay warm' },
  { images: [B(2, 2), P('/landing/pain-car.webp', '50% 40%', 'auto 118%')], alt: 'Crew driver at the wheel of a production van at night', title: 'Drivers', sub: 'Get the crew there' },
  { images: [B(1, 1), P('/landing/pain-case.webp', '50% 75%', 'auto 150%')], alt: 'Loading dock with road cases rolling toward the truck', title: 'Loaders', sub: 'Every truck is a puzzle', seat: 'Truck Loader' },
  { images: [B(0, 1), P('/landing/role-stagehand.webp', '30% 80%', 'auto 140%')], alt: 'Forklift moving heavy road cases during load-in', title: 'Forklift Ops', sub: 'The heavy half of load-in', seat: 'Forklift / Lift Operator' },
];

const heroPhotos: CardImg[] = [
  P('/landing/hero-crew.webp'),
  P('/landing/pain-food-v2.webp'),
  P('/landing/role-video.webp'),
  P('/landing/pain-car.webp', '50% 40%', 'auto 118%'),
];

/* Hero crossfade captions — one line per active image, in the same
   order as the `images` array below (wideHero variant first, then the
   portrait fallback). Written from each asset's known content (see the
   pain/role card alts) in call-sheet mono so the rotating pictures
   always arrive with a word about what they show. */
const heroCaptionsWide = [
  'Show call — harness up',
  'Between calls — the crew',
  'Food run — whole crew eats',
  'Every call — one feed',
  'LED wall — video crew',
  'Backstage — the build',
  'Load-in — cases roll',
];
const heroCaptionsPortrait = [
  'Show call — harness up',
  'Food run — whole crew eats',
  'LED wall — video crew',
  'Between cities — crew van',
];

const railItems = ['Stagehands', 'Riggers', 'Audio', 'Lighting', 'Video', 'Load In', 'Show Call', 'Load Out'];
/* one copy must be wider than the widest viewport or the loop dead-ends —
   4x the item set keeps the seam off-screen up to ~5K widths */
const railLoop = [...railItems, ...railItems, ...railItems, ...railItems];

const LandingPage: React.FC = () => {
  const navigate = useNavigate();
  const [openPain, setOpenPain] = useState<number | null>(() => {
    /* ?pain=N — debug: render a card pre-expanded for screenshot checks (dev only) */
    if (!import.meta.env.DEV || typeof window === 'undefined') return null;
    const p = new URLSearchParams(window.location.search).get('pain');
    const n = p === null ? NaN : Number(p);
    return Number.isInteger(n) && n >= 0 && n < painCards.length ? n : null;
  });
  /* tiered department card flipped open to seat level — one at a time.
     Non-tiered cards never set this; they navigate on first tap. */
  const [openDept, setOpenDept] = useState<string | null>(null);
  /* ?cards — debug: render only the card sections for screenshot checks (dev only) */
  const cardsOnly = import.meta.env.DEV && typeof window !== 'undefined'
    && new URLSearchParams(window.location.search).has('cards');
  /* collage panels are 4:3 — only safe to sprite-crop into the hero when the
     hero box itself is landscape; portrait falls back to cover-fit photos */
  const wideHero = useMediaQuery('(min-aspect-ratio: 5/4)');

  /* Founding-crew content — shared by the static ?cards fallback and the
     StageBuild overlay version so both render identical copy. */
  const foundingCrewInner = (
    <>
      <h2 className="font-display font-bold uppercase text-white text-5xl sm:text-6xl leading-[0.95]">
        Join the<br />founding crew.
      </h2>
      <p className="mt-4 font-mono text-xs tracking-[0.3em] uppercase text-zinc-400">
        Real crews. Real opportunity.
      </p>
      <div className="mt-8">
        <Button
          size="lg"
          onClick={() => navigate('/auth?mode=signup')}
          className="bg-amber-400 text-zinc-950 hover:bg-amber-300 font-semibold text-base px-10 h-12"
        >
          Join the Crew
          <ArrowRight className="ml-2 w-5 h-5" />
        </Button>
        <p className="mt-4 font-mono text-[10px] tracking-[0.25em] uppercase text-zinc-500">
          Free to join — set up in minutes.
        </p>
      </div>
    </>
  );

  return (
    <div className="min-h-screen bg-[#0A0A0B] text-zinc-100 antialiased">
      {!cardsOnly && (
      <>
      {/* Navigation */}
      <nav className="fixed top-0 inset-x-0 z-50 border-b border-white/10 bg-[#0A0A0B]/80 backdrop-blur-xl">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex justify-between items-center h-16">
            <div className="flex items-center space-x-3">
              <div className="w-8 h-8 bg-amber-400 rounded-md flex items-center justify-center">
                <span className="text-zinc-950 font-black text-lg">F</span>
              </div>
              <span className="text-xl font-bold tracking-tight text-white">Flex<span className="text-amber-400">zora</span></span>
              <span className="hidden sm:inline text-[11px] font-medium tracking-[0.2em] uppercase text-zinc-500 mt-1">
                Crew Marketplace
              </span>
            </div>
            <div className="flex items-center space-x-2 sm:space-x-4">
              <button
                onClick={() => navigate('/auth')}
                className="text-sm font-medium text-zinc-300 hover:text-white transition-colors px-2"
              >
                Sign in
              </button>
              <Button
                onClick={() => navigate('/auth?mode=signup')}
                className="bg-amber-400 text-zinc-950 hover:bg-amber-300 font-semibold"
              >
                Join the Crew
              </Button>
            </div>
          </div>
        </div>
      </nav>

      {/* Hero — option A: full-bleed crew photo, condensed headline, ticker rail */}
      <section className="relative min-h-[82vh] sm:min-h-[92vh] flex items-center overflow-hidden">
        <Crossfade
          images={wideHero
            ? [heroPhotos[0], HA(1, 1), heroPhotos[1], HA(0, 0), heroPhotos[2], HA(2, 0), HA(1, 0)]
            : heroPhotos}
          captions={wideHero ? heroCaptionsWide : heroCaptionsPortrait}
          interval={6500}
          label="Crew member in a harness looking out over a packed arena"
        />
        <div className="absolute inset-0 bg-gradient-to-r from-[#0A0A0B] via-[#0A0A0B]/60 to-transparent" />
        <div className="absolute inset-0 bg-gradient-to-t from-[#0A0A0B] via-transparent to-[#0A0A0B]/40" />

        <div className="relative max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pb-16 pt-24 w-full">
          <p className="font-mono text-[10px] sm:text-xs tracking-[0.35em] uppercase text-amber-400/90 mb-4">
            For the crew. By the crew.
          </p>
          <h1 className="font-display font-bold uppercase leading-[0.95] tracking-tight text-white text-5xl sm:text-7xl lg:text-8xl">
            Flexzora —<br />your smart gig<br />management friend.
          </h1>
          <p className="mt-4 sm:mt-5 font-mono text-xs sm:text-sm tracking-[0.3em] uppercase text-amber-300/90">
            Need to post or find your next gig? Calls, paychecks &amp; paperwork in one place.
          </p>
          <div className="mt-7 sm:mt-8 flex flex-wrap items-center gap-4">
            <Button
              size="lg"
              onClick={() => navigate('/auth?mode=signup')}
              className="bg-amber-400 text-zinc-950 hover:bg-amber-300 font-semibold text-base px-8 h-12"
            >
              Join the Crew
              <ArrowRight className="ml-2 w-5 h-5" />
            </Button>
          </div>
          <div className="mt-9 sm:mt-12 grid grid-cols-4 max-w-xl gap-3 sm:gap-4 font-mono text-[9px] sm:text-[10px] tracking-[0.18em] uppercase text-zinc-400">
            <div><span className="block text-zinc-200 text-xs sm:text-sm">12:00</span>Load In</div>
            <div><span className="block text-zinc-200 text-xs sm:text-sm">Gate B</span>Call Time</div>
            <div><span className="block text-zinc-200 text-xs sm:text-sm">Stage 1</span>Location</div>
            <div><span className="block text-zinc-200 text-xs sm:text-sm">$320</span>Day Rate</div>
          </div>
        </div>

        {/* horizontal crew ticker across the bottom */}
        <div className="absolute bottom-0 inset-x-0 border-t border-white/10 bg-[#0A0A0B]/60 backdrop-blur-sm overflow-hidden">
          <div className="flex whitespace-nowrap animate-marquee py-3">
            {[0, 1].map((copy) => (
              <div key={copy} className="flex shrink-0">
                {railLoop.map((item, i) => (
                  <span key={`${copy}-${i}`} className="font-mono text-[11px] tracking-[0.3em] uppercase text-zinc-400 px-6">
                    {item}<span className="text-amber-400/60 pl-6">·</span>
                  </span>
                ))}
              </div>
            ))}
          </div>
        </div>
      </section>
      </>
      )}

      {/* What Flexzora is — plain-language purpose strip. Deliberately
          sits between hero and pain cards: a first-time visitor (and
          Google's brand reviewer, which does not execute this SPA's
          JavaScript) gets the answer before the poetry. */}
      <section className="border-t border-white/5 bg-zinc-950/60">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-10 text-center">
          <p className="font-mono text-[10px] sm:text-xs tracking-[0.3em] uppercase text-amber-400/90 mb-4">
            What Flexzora is
          </p>
          <p className="text-zinc-300 text-base sm:text-lg leading-relaxed">
            Flexzora is the marketplace and operations platform for live-event production.
            Production companies post crew calls for riggers, stagehands, drivers and more;
            workers find shifts matched to their skills and location, clock in on site,
            and get paid when the work is approved. Scheduling, compliance paperwork,
            deal memos and invoicing — one place instead of ten threads.
          </p>
        </div>
      </section>

      {/* Real life. Solved. — option B pain cards. Sits directly under the
          hero: this is the "here's what Flexzora actually does" section,
          so it must come before the StageBuild brand moment, not after. */}
      <section className="py-20 border-t border-white/5">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex flex-wrap items-end justify-between gap-4 mb-10">
            <h2 className="font-display font-bold uppercase text-white text-4xl sm:text-5xl">
              Real life. <span className="text-amber-400">Solved.</span>
            </h2>
            <p className="font-mono text-[11px] tracking-[0.2em] uppercase text-zinc-500">
              Tap a card — here's how it actually works
            </p>
          </div>
          <div id="features" className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 items-start">
            {painCards.map((c, ci) => (
              <div key={c.title} className="group overflow-hidden rounded-xl border border-white/10 bg-zinc-900/40">
                <button
                  type="button"
                  onClick={() => setOpenPain(openPain === ci ? null : ci)}
                  aria-expanded={openPain === ci}
                  className="block w-full text-left"
                >
                  <div className="aspect-[4/3] overflow-hidden relative">
                    <Crossfade images={c.images} interval={5200 + ci * 800} label={c.alt} />
                    <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-[#0A0A0B] via-[#0A0A0B]/85 to-transparent pt-14 pb-4 px-4">
                      <h3 className="font-display font-semibold uppercase text-white text-lg leading-tight">{c.title}</h3>
                      <p className="mt-1.5 text-xs text-zinc-400 leading-relaxed">{c.sub}</p>
                      <p className="mt-2.5 font-mono text-[10px] tracking-[0.2em] uppercase text-amber-400/80">
                        {openPain === ci ? 'How it works −' : 'How it works +'}
                      </p>
                    </div>
                  </div>
                </button>
                <AnimatePresence initial={false}>
                  {openPain === ci && (
                    <motion.div
                      initial={{ height: 0, opacity: 0 }}
                      animate={{ height: 'auto', opacity: 1 }}
                      exit={{ height: 0, opacity: 0 }}
                      transition={{ duration: 0.3, ease: 'easeOut' }}
                      className="overflow-hidden"
                    >
                      <ul className="space-y-2.5 border-t border-white/10 px-4 py-4">
                        {c.details.map((d) => (
                          <li key={d} className="flex gap-2.5 text-xs leading-relaxed text-zinc-300">
                            <span className="shrink-0 text-amber-400">▸</span>
                            {d}
                          </li>
                        ))}
                      </ul>
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Free for crew — concrete feature list. Every item here is shipped
          or shipping in this release; nothing on this grid is vaporware.
          Deliberately no "no fees" claim — invoice processing carries a
          platform fee, so the copy stays at "free tools". */}
      <section className="py-20 border-t border-white/5">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex flex-wrap items-end justify-between gap-4 mb-10">
            <div>
              <p className="font-mono text-[11px] tracking-[0.25em] uppercase text-amber-400/90 mb-3">
                What's in the app
              </p>
              <h2 className="font-display font-bold uppercase text-white text-4xl sm:text-5xl">
                Free for <span className="text-amber-400">crew.</span>
              </h2>
            </div>
            <p className="font-mono text-[11px] tracking-[0.2em] uppercase text-zinc-500">
              The tools other platforms charge for — yours free
            </p>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {crewFeatures.map((f) => (
              <div key={f.title} className="rounded-xl border border-white/10 bg-zinc-900/40 p-5">
                <f.icon className="w-5 h-5 text-amber-400 mb-3" />
                <h3 className="font-display font-semibold uppercase text-white text-sm leading-tight">{f.title}</h3>
                <p className="mt-1.5 text-xs text-zinc-400 leading-relaxed">{f.sub}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Find your role — option B role photo cards */}
      <section className="py-20 border-t border-white/5">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex flex-wrap items-end justify-between gap-4 mb-10">
            <h2 className="font-display font-bold uppercase text-white text-4xl sm:text-5xl">
              Find your <span className="text-amber-400">role.</span>
            </h2>
            <p className="font-mono text-[11px] tracking-[0.2em] uppercase text-zinc-500">
              Different skills. Same crew.
            </p>
          </div>
          {/* 5-across on full screens per user direction — 11 cards land
              as 5+5+1. Cards stay aspect-[4/5] so they shrink rather than
              stretch; lg breakpoint is where 5 columns stay readable. */}
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-4 items-start">
            {roleCards.map((r, ri) => {
              /* tiered departments match a CREW_ROLE_GROUPS entry — the card
                 expands to seat picks over the same crossfading imagery */
              const group = r.dept ? CREW_ROLE_GROUPS.find((g) => g.label === r.dept) : undefined;
              const open = group !== undefined && openDept === group.label;
              /* seats deep-link: canonical values pipe-separated so the
                 waitlist form can preselect them off ?seats= */
              const seatsLink = (values: readonly string[]) =>
                `/waitlist?role=worker&seats=${encodeURIComponent(values.join('|'))}`;
              return (
                <div
                  key={r.title}
                  className={`overflow-hidden rounded-xl border transition-colors ${
                    open ? 'border-amber-400/40' : 'border-white/10'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => (group ? setOpenDept(open ? null : group.label) : navigate(r.seat ? seatsLink([r.seat]) : '/waitlist?role=worker'))}
                    aria-expanded={group ? open : undefined}
                    className="group relative block w-full text-left"
                  >
                    <div className="aspect-[4/5] overflow-hidden relative">
                      <Crossfade images={r.images} interval={4600 + ri * 550} label={r.alt} />
                    </div>
                    <div className="absolute inset-0 bg-gradient-to-t from-[#0A0A0B] via-[#0A0A0B]/30 to-transparent" />
                    <div className="absolute inset-x-0 bottom-0 p-4 flex items-end justify-between gap-2">
                      <div>
                        <h3 className="font-display font-semibold uppercase text-white text-base leading-tight">{r.title}</h3>
                        <p className="text-[11px] text-zinc-400 mt-0.5">{r.sub}</p>
                        {group && (
                          <p className="mt-1.5 font-mono text-[10px] tracking-[0.18em] uppercase text-amber-400/80">
                            {open ? 'Back to departments −' : 'Pick a seat +'}
                          </p>
                        )}
                      </div>
                      {group ? (
                        <ChevronDown
                          className={`w-4 h-4 text-amber-400 shrink-0 transition-transform duration-300 ${open ? 'rotate-180' : ''}`}
                        />
                      ) : (
                        <ArrowRight className="w-4 h-4 text-amber-400 shrink-0 opacity-0 group-hover:opacity-100 transition-opacity" />
                      )}
                    </div>
                  </button>
                  {group && (
                    <AnimatePresence initial={false}>
                      {open && (
                        <motion.div
                          initial={{ height: 0, opacity: 0 }}
                          animate={{ height: 'auto', opacity: 1 }}
                          exit={{ height: 0, opacity: 0 }}
                          transition={{ duration: 0.3, ease: 'easeOut' }}
                          className="overflow-hidden"
                        >
                          <div className="flex flex-wrap gap-2 border-t border-white/10 bg-zinc-900/60 px-3 py-3">
                            {/* "all" chip (rigging's Both) selects every seat at once */}
                            {'allLabel' in group && (
                              <button
                                type="button"
                                onClick={() => navigate(seatsLink(group.seats.map((s) => s.value)))}
                                className="rounded-full border border-amber-400/50 bg-amber-400/15 px-3 py-1.5 text-xs font-medium text-amber-300 hover:bg-amber-400/25"
                              >
                                {group.allLabel}
                              </button>
                            )}
                            {group.seats.map((seat) => (
                              <button
                                key={seat.value}
                                type="button"
                                onClick={() => navigate(seatsLink([seat.value]))}
                                className="rounded-full border border-white/15 px-3 py-1.5 text-xs font-medium text-zinc-300 hover:bg-white/5 hover:text-white"
                              >
                                {seat.label}
                              </button>
                            ))}
                          </div>
                        </motion.div>
                      )}
                    </AnimatePresence>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* Production companies — compact band, deliberately secondary.
          Crew is the primary audience (marketplace cold-start: pick one
          side, serve it in single-player mode first). Companies still get
          a path in via the demo CTA, but the section no longer competes
          with the crew pitch for attention. */}
      <section className="py-14 border-t border-white/5">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex flex-wrap items-center justify-between gap-6 rounded-xl border border-white/10 bg-zinc-900/40 px-6 py-6 sm:px-8">
            <div>
              <p className="font-mono text-[11px] tracking-[0.25em] uppercase text-amber-400/90 mb-1.5">
                For production companies
              </p>
              <p className="text-zinc-300 text-sm leading-relaxed max-w-xl">
                Running a production? Your crew is already here — post calls, manage paperwork and payouts in one place.
              </p>
            </div>
            <div className="flex flex-col sm:flex-row gap-3 shrink-0">
              <Button
                size="lg"
                onClick={() => navigate('/auth')}
                className="bg-amber-400 text-zinc-950 hover:bg-amber-300 font-semibold px-8"
              >
                Create your company account
                <ArrowRight className="ml-2 w-5 h-5" />
              </Button>
              <Button
                size="lg"
                variant="outline"
                onClick={() => navigate('/schedule-demo')}
                className="border-white/20 text-zinc-200 hover:bg-white/5 px-8"
              >
                Book a walkthrough
              </Button>
            </div>
          </div>
        </div>
      </section>

      {/* Founding crew closer — the StageBuild scroll moment now lives
          here (user direction 2026-11-08): the dead-hang build animation
          plays *behind* the waitlist ask as the page's finish line,
          instead of occupying a mid-page slot of its own. StageBuild's
          `overlay` prop renders inside its sticky viewport; the dim
          gradient keeps the waitlist numbers readable over the linework.
          ?cards debug keeps the old static closer (no 300vh scroll). */}
      <section className="relative border-t border-white/5">
        {cardsOnly ? (
          <div className="relative py-24 overflow-hidden">
            <img
              src="/landing/closer-badge.webp"
              alt=""
              aria-hidden="true"
              className="absolute inset-0 w-full h-full object-cover opacity-25"
            />
            <div className="absolute inset-0 bg-gradient-to-b from-[#0A0A0B] via-[#0A0A0B]/80 to-[#0A0A0B]" />
            <div className="relative max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 text-center">
              {foundingCrewInner}
            </div>
          </div>
        ) : (
          <StageBuild overlay={
            <div className="absolute inset-0 flex items-center justify-center">
              {/* readability scrim — the amber linework stays visible but
                  the waitlist copy needs contrast to stay legible */}
              <div className="absolute inset-0 bg-[#0A0A0B]/55" />
              <div className="absolute inset-0 bg-gradient-to-b from-[#0A0A0B]/70 via-transparent to-[#0A0A0B]/80" />
              <div className="relative max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 text-center pointer-events-auto">
                {foundingCrewInner}
              </div>
            </div>
          } />
        )}
      </section>

      {/* Footer */}
      <footer className="border-t border-white/10 bg-zinc-950 py-12">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="grid grid-cols-1 md:grid-cols-4 gap-8">
            <div className="col-span-1 md:col-span-2">
              <div className="flex items-center space-x-3 mb-4">
                <div className="w-8 h-8 bg-amber-400 rounded-md flex items-center justify-center">
                  <span className="text-zinc-950 font-black text-lg">F</span>
                </div>
                <span className="text-xl font-bold text-white">Flex<span className="text-amber-400">zora</span></span>
              </div>
              <p className="text-zinc-500 mb-4 max-w-md text-sm">
                Built by crew. For crew. The gig marketplace for concert and corporate event production.
              </p>
            </div>
            <div>
              <h3 className="font-semibold text-white mb-4 text-sm uppercase tracking-wider">Product</h3>
              <ul className="space-y-2 text-zinc-500 text-sm">
                <li>
                  <a href="#features" className="hover:text-white transition-colors">
                    Features
                  </a>
                </li>
                <li>
                  <Link to="/waitlist" className="hover:text-white transition-colors">
                    Join Waitlist
                  </Link>
                </li>
                <li>
                  <Link to="/pay-rules" className="hover:text-white transition-colors">
                    Pay Rules by State
                  </Link>
                </li>
                <li>
                  <Link to="/schedule-demo" className="hover:text-white transition-colors">
                    Schedule a Demo
                  </Link>
                </li>
              </ul>
            </div>
            <div>
              <h3 className="font-semibold text-white mb-4 text-sm uppercase tracking-wider">Legal</h3>
              <ul className="space-y-2 text-zinc-500 text-sm">
                <li>
                  <Link to="/privacy" className="hover:text-white transition-colors">
                    Privacy Policy
                  </Link>
                </li>
                <li>
                  <Link to="/terms" className="hover:text-white transition-colors">
                    Terms of Service
                  </Link>
                </li>
                <li>
                  <Link to="/schedule-demo" className="hover:text-white transition-colors">
                    Contact Us
                  </Link>
                </li>
              </ul>
            </div>
          </div>
          <div className="border-t border-white/10 mt-8 pt-8 text-center">
            <p className="text-zinc-500 text-sm max-w-2xl mx-auto leading-relaxed">
              Flexzora is a marketplace and operations platform for live-event production.
              Production companies post crew calls; workers find shifts matched to their
              skills and location, clock in on site, and get paid when the work is approved.
              Scheduling, compliance paperwork, deal memos, and invoicing live in one place.
            </p>
            <p className="text-zinc-600 text-sm mt-4">&copy; 2026 FlexZora. All rights reserved. · Built by crew, for crew.</p>
          </div>
        </div>
      </footer>
    </div>
  );
};

export default LandingPage;
