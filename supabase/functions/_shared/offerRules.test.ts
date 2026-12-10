import { describe, expect, it } from 'vitest';
import { mapRuleAction, RULE_ACTION_TO_STATUS } from './offerRules';

describe('mapRuleAction', () => {
  it('maps every offer_rules.action verb to its gig_offers.status state', () => {
    expect(mapRuleAction('accept')).toBe('accepted');
    expect(mapRuleAction('decline')).toBe('declined');
    expect(mapRuleAction('counter')).toBe('countered');
  });

  it('covers the full CHECK-constrained action domain', () => {
    // offer_rules.action is check-constrained to exactly these three values —
    // if the constraint ever grows, this test forces the mapping to grow too.
    expect(Object.keys(RULE_ACTION_TO_STATUS).sort()).toEqual(['accept', 'counter', 'decline']);
  });

  it('returns null for unknown or malformed actions so callers skip the write', () => {
    expect(mapRuleAction('accepted')).toBeNull(); // already a status, not an action
    expect(mapRuleAction('bogus')).toBeNull();
    expect(mapRuleAction(null)).toBeNull();
    expect(mapRuleAction(undefined)).toBeNull();
    expect(mapRuleAction(42)).toBeNull();
  });
});
