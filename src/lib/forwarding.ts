// Shared constants/helpers for the guided email-forwarding setup
// (EO work order). Single source of truth so the stepper, ForwardingCard,
// and checklist can never drift apart — especially the filter string,
// which must stay byte-identical everywhere it appears.

/** Ingest domain — must match the Resend inbound MX (inbound.flexzora.pro). */
export const INGEST_DOMAIN = 'inbound.flexzora.pro';

/** Per-worker ingest address. The token IS the credential — owner-only display. */
export const ingestAddressFor = (token: string) => `crew-${token}@${INGEST_DOMAIN}`;

/**
 * Gmail filter search string. Shown in ForwardingCard AND the setup
 * stepper — change it in exactly one place or the surfaces will disagree.
 */
export const FILTER_QUERY = 'subject:(gig OR call OR crew) OR from:(staging OR productions)';

export type MailProvider = 'gmail' | 'icloud' | 'outlook' | 'yahoo' | 'other';

const PROVIDER_DOMAINS: Record<Exclude<MailProvider, 'other'>, string[]> = {
  gmail: ['gmail.com', 'googlemail.com'],
  icloud: ['icloud.com', 'me.com', 'mac.com'],
  outlook: ['outlook.com', 'hotmail.com', 'live.com', 'msn.com'],
  yahoo: ['yahoo.com', 'ymail.com', 'rocketmail.com', 'yahoo.co.uk', 'yahoo.ca', 'yahoo.com.au'],
};

/**
 * Guess the inbox provider from the signup email domain. Returns null for
 * custom domains / Workspace / unknown — the stepper then asks. This is a
 * default, not a lock: the worker can always switch providers.
 */
export function detectProvider(email: string | null | undefined): MailProvider | null {
  const domain = email?.split('@')[1]?.toLowerCase();
  if (!domain) return null;
  for (const [provider, domains] of Object.entries(PROVIDER_DOMAINS)) {
    if (domains.some((d) => domain === d || domain.endsWith('.' + d))) {
      return provider as MailProvider;
    }
  }
  return null;
}

export const PROVIDER_LABELS: Record<MailProvider, string> = {
  gmail: 'Gmail',
  icloud: 'iCloud Mail',
  outlook: 'Outlook / Microsoft 365',
  yahoo: 'Yahoo Mail',
  other: 'Another provider',
};
