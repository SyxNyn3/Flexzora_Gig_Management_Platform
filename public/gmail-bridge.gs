/**
 * Flexzora Gmail Bridge — forwards gig-offer-looking emails from your
 * Gmail to your Flexzora Offers inbox.
 *
 * SETUP (one time, ~5 min):
 *   1. Go to https://script.google.com while signed into the Gmail
 *      account you want scanned.
 *   2. New project → delete the default code → paste this whole file.
 *   3. Fill in CONFIG below: INGEST_TOKEN comes from Flexzora →
 *      Offers page → "Gmail bridge" card.
 *   4. Save, then run install() once (it asks for authorization —
 *      approve the Gmail + external-request permissions it requests).
 *   5. Done. scan() runs automatically on the schedule install() sets.
 *
 * WHAT IT DOES:
 *   Every run it searches recent inbox mail (or your configured year /
 *   company filter), keeps messages that look like production crew
 *   offers, and POSTs them to Flexzora. Flexzora parses each one with
 *   AI, dedupes it, and applies your auto-rules — same pipeline as the
 *   native Gmail sync.
 *
 * Nothing leaves Google except the offer candidates themselves —
 * your whole inbox is never uploaded.
 */

const CONFIG = {
  // From Flexzora → Offers → Gmail bridge card:
  INGEST_URL: 'https://qgjtrosadftjrplubjaw.supabase.co/functions/v1/gmail-ingest',
  INGEST_TOKEN: 'PASTE_YOUR_INGEST_TOKEN_HERE',

  // Optional narrowing — leave as-is to scan everything offer-like.
  // YEAR: only mail from that year, e.g. '2025'. '' = last 3 days.
  YEAR: '',
  // COMPANIES: only mail from/mentioning these, e.g. ['rhino staging', 'delicate productions'].
  // [] = no company filter.
  COMPANIES: [] as string[],

  // Safety cap per run — raise if you do a big historical backfill.
  MAX_PER_RUN: 50,
};

/** Run once after pasting — authorizes and starts the schedule. */
function install() {
  // Remove any prior trigger so re-running install doesn't double-scan.
  ScriptApp.getProjectTriggers().forEach((t) => {
    if (t.getHandlerFunction() === 'scan') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('scan').timeBased().everyMinutes(30).create();
  Logger.log('Installed — scan() now runs every 30 minutes.');
}

/** Main scan — safe to run manually anytime from the editor. */
function scan() {
  if (!CONFIG.INGEST_TOKEN || CONFIG.INGEST_TOKEN.indexOf('PASTE_') === 0) {
    Logger.log('Set CONFIG.INGEST_TOKEN first (Flexzora → Offers → Gmail bridge).');
    return;
  }

  const query = buildQuery();
  Logger.log('Searching: ' + query);

  const threads = GmailApp.search(query, 0, CONFIG.MAX_PER_RUN);
  const messages = [];
  for (const thread of threads) {
    // Only the newest message per thread — offers are one-shot emails,
    // and old replies in a thread would just re-send the same offer.
    const message = thread.getMessages()[thread.getMessageCount() - 1];
    messages.push({
      id: message.getId(),
      from: message.getFrom(),
      subject: message.getSubject(),
      snippet: message.getSnippet(),
      date: message.getDate().toISOString(),
    });
  }

  if (!messages.length) {
    Logger.log('No mail matched.');
    return;
  }

  // POST in batches — UrlFetchApp payloads stay small and a mid-run
  // failure only loses the tail of the batch, not everything.
  let inserted = 0;
  for (let i = 0; i < messages.length; i += 25) {
    const batch = messages.slice(i, i + 25);
    const res = UrlFetchApp.fetch(CONFIG.INGEST_URL, {
      method: 'post',
      contentType: 'application/json',
      headers: { 'X-Ingest-Token': CONFIG.INGEST_TOKEN },
      payload: JSON.stringify({ messages: batch }),
      muteHttpExceptions: true,
    });
    const code = res.getResponseCode();
    if (code === 200) {
      try {
        inserted += JSON.parse(res.getContentText()).inserted || 0;
      } catch (e) { /* count is informational only */ }
    } else {
      Logger.log('Ingest failed: HTTP ' + code + ' ' + res.getContentText().slice(0, 300));
    }
    Utilities.sleep(500); // be polite to the endpoint
  }
  Logger.log('Sent ' + messages.length + ' candidates, ' + inserted + ' new offers landed.');
}

/** Build the Gmail search query from CONFIG. */
function buildQuery() {
  let q = 'is:inbox';
  if (CONFIG.YEAR) {
    const y = parseInt(CONFIG.YEAR, 10);
    if (!isNaN(y)) q += ' after:' + y + '/1/1 before:' + (y + 1) + '/1/1';
  } else {
    q += ' newer_than:3d';
  }
  if (CONFIG.COMPANIES.length) {
    // Gmail {} = OR. Quote multi-word names so they stay one term.
    const terms = CONFIG.COMPANIES.map((c) => 'from:"' + c + '"').join(' ');
    q += ' {' + terms + '}';
  }
  return q;
}
