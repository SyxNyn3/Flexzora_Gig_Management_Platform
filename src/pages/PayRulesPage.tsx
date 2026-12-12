import { useState } from 'react';
import { Link } from 'react-router-dom';
import { PAY_RULES, FEDERAL_BASELINE } from '@/lib/payRules';

/**
 * Public pay-rules reference — payday, final pay, daily OT and break
 * rules by state. Pre-login on purpose: it is genuinely useful to crew
 * whether or not they join, which is exactly the kind of trust the
 * waitlist is built on. Informational only — not legal advice.
 */

export default function PayRulesPage() {
  const [code, setCode] = useState('CA');
  const rule = PAY_RULES.find((r) => r.code === code) ?? PAY_RULES[0];

  return (
    <div className="min-h-screen bg-card text-muted-foreground">
      <div className="max-w-3xl mx-auto px-4 py-12">
        <Link to="/" className="text-sm text-muted-foreground hover:text-foreground transition-colors">
          ← Flexzora
        </Link>
        <h1 className="mt-4 text-3xl font-bold text-foreground">
          Know your pay rules.
        </h1>
        <p className="mt-2 text-muted-foreground">
          Payday law, final paycheck deadlines, daily overtime and break rules —
          by state. The short version of what your employer actually owes you,
          on the timeline the law sets — not the one they set.
        </p>

        {/* Federal baseline — applies everywhere */}
        <div className="mt-8 rounded-xl border border-border bg-card/60 p-6">
          <h2 className="text-lg font-semibold text-foreground">{FEDERAL_BASELINE.title}</h2>
          <ul className="mt-3 space-y-2 text-sm text-muted-foreground">
            <li>• {FEDERAL_BASELINE.overtime}</li>
            <li>• {FEDERAL_BASELINE.payday}</li>
            <li>• {FEDERAL_BASELINE.minimum}</li>
            <li>• {FEDERAL_BASELINE.record}</li>
          </ul>
        </div>

        {/* State picker */}
        <div className="mt-6 flex flex-wrap gap-2">
          {PAY_RULES.map((r) => (
            <button
              key={r.code}
              onClick={() => setCode(r.code)}
              className={`px-3 py-1.5 rounded-md text-sm border transition-colors ${
                code === r.code
                  ? 'border-success/60 bg-success/10 text-success'
                  : 'border-border bg-card/60 text-muted-foreground hover:text-foreground'
              }`}
            >
              {r.code}
            </button>
          ))}
        </div>

        {/* Selected state card */}
        <div className="mt-4 rounded-xl border border-border bg-card/60 p-6">
          <h2 className="text-lg font-semibold text-foreground">{rule.state}</h2>
          <dl className="mt-4 space-y-4 text-sm">
            <div>
              <dt className="font-medium text-muted-foreground">Payday</dt>
              <dd className="text-muted-foreground">{rule.payday}</dd>
            </div>
            <div>
              <dt className="font-medium text-muted-foreground">Final paycheck</dt>
              <dd className="text-muted-foreground">{rule.finalPay}</dd>
            </div>
            <div>
              <dt className="font-medium text-muted-foreground">Daily overtime</dt>
              <dd className="text-muted-foreground">{rule.dailyOT}</dd>
            </div>
            <div>
              <dt className="font-medium text-muted-foreground">Breaks</dt>
              <dd className="text-muted-foreground">{rule.breaks}</dd>
            </div>
          </dl>
        </div>

        <p className="mt-6 text-xs text-muted-foreground">
          Informational summary, not legal advice. Rules change — your state
          labor department publishes the definitive version. If a company owes
          you money, the written rate on your call sheet plus your clock records
          are the paper trail a wage claim starts from.
        </p>
      </div>
    </div>
  );
}
