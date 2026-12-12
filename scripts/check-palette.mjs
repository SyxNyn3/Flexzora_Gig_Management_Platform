// UI-5c palette ban — fails if hardcoded color values appear in swept
// areas of src/. Semantic tokens (bg-primary, text-success, hsl(var(--x)))
// are the only allowed color source outside components/ui and landing.
//
// Banned:
//   - Tailwind palette-shade classes: bg-amber-500, text-zinc-400,
//     hover:border-emerald-500/30, from-blue-600, etc. (any variant prefix)
//   - hex literals: #fff, #3B82F6, #0A0A0B
//   - rgb()/rgba() literals (hsl(var(--token)) stays allowed)
//
// Exempt: src/components/ui/** (shadcn primitives) and landing surfaces
// (components/landing/**, LandingPage) — landing stays dark by design.
// Documented exceptions (modal scrims bg-black/*, signature canvas
// bg-white, brand-mark text-white) use plain white/black classes which
// are intentionally NOT banned here.
import fs from 'fs';
import path from 'path';

const SRC = path.resolve('src');
const BANNED = [
  /\b(?:[a-zA-Z-]+:)*(?:bg|text|border|ring|from|via|to|fill|stroke|divide|placeholder|decoration|outline|caret|accent|shadow)-(?:amber|yellow|orange|red|rose|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|zinc|slate|gray|stone|neutral)-\d{2,3}\b/,
  /#[0-9a-fA-F]{3,8}\b/,
  /\brgba?\([^)]*\)/,
];

function* walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === 'ui' && /components[\\/]$/.test(dir + path.sep)) continue;
      if (/^landing/i.test(e.name)) continue;
      yield* walk(p);
    } else if (/\.(tsx?|css)$/.test(e.name) && !/landing/i.test(p)) {
      yield p;
    }
  }
}

// Documented exceptions — hardcoded values that are data or third-party
// config, not theme surfaces. Format: "path/fragment :: literal".
const ALLOW = [
  'src/components/calendar/CalendarView.tsx :: #3B82F6',   // user note-color data + picker swatches
  'src/components/dealMemos/SignaturePad.tsx :: #111827', // ink on white signature canvas
  'src/components/payments/StripeCheckout.tsx :: #3b82f6', // Stripe Appearance API requires hex
  'src/components/payments/StripeCheckout.tsx :: #ffffff',
  'src/components/payments/StripeCheckout.tsx :: #1f2937',
  'src/components/payments/StripeCheckout.tsx :: #ef4444',
  'src/components/payments/StripePaymentForm.tsx :: #3b82f6',
  'src/components/payments/StripePaymentForm.tsx :: #ffffff',
  'src/components/payments/StripePaymentForm.tsx :: #1f2937',
  'src/components/payments/StripePaymentForm.tsx :: #ef4444',
  'src/index.css :: rgba(0, 0, 0, 0.05)',                  // token-definition file
  'src/lib/marketplace/service.ts :: #3B82F6',             // stored event-color default (data)
];
const norm = (p) => p.split(path.sep).join('/');

let violations = 0;
for (const f of walk(SRC)) {
  const rel = norm(path.relative(process.cwd(), f));
  const lines = fs.readFileSync(f, 'utf8').split('\n');
  lines.forEach((line, i) => {
    for (const re of BANNED) {
      const m = line.match(re);
      if (!m) continue;
      const allowed = ALLOW.some((a) => {
        const [p, lit] = a.split(' :: ');
        return rel === p && line.includes(lit);
      });
      if (allowed) continue;
      violations++;
      console.log(`${rel}:${i + 1}: ${m[0]}`);
      break;
    }
  });
}
if (violations) {
  console.error(`\nPalette ban: ${violations} hardcoded color(s) found. Use semantic tokens (bg-primary, text-success, hsl(var(--token))).`);
  process.exit(1);
}
console.log('Palette ban: clean.');
