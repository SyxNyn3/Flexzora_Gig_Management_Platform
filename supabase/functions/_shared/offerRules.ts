/**
 * offer_rules.action values are imperative verbs ('accept' | 'decline' |
 * 'counter' — the CHECK constraint on the table); gig_offers.status uses
 * past-tense states ('accepted' | 'declined' | 'countered' | 'new' |
 * 'conflict'). Writing the rule action straight into status silently
 * broke every preset rule, so the mapping lives here as the single
 * source of truth for both ingest paths.
 */
export const RULE_ACTION_TO_STATUS: Record<string, string> = {
  accept: "accepted",
  decline: "declined",
  counter: "countered",
};

/** Map a rule action to the gig_offers status it should write.
 *  Returns null for unknown actions so callers skip rather than write
 *  a value outside the status domain. */
export function mapRuleAction(action: unknown): string | null {
  return RULE_ACTION_TO_STATUS[String(action)] ?? null;
}
