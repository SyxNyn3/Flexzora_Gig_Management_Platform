-- WO-3: offer_rules must match something. A rule with empty match_sender
-- AND empty match_keywords matched EVERY ingested offer — a catch-all
-- preset could auto-accept the whole inbox. The UI now blocks saving one
-- and this CHECK makes it impossible at the DB layer too.
--
-- Existing catch-all rows are disabled first (not deleted — the worker
-- may want to edit and re-enable them with a real matcher). On apply,
-- production held 0 offer_rules rows total, so 0 rows were disabled.

UPDATE public.offer_rules
SET enabled = false
WHERE (match_sender IS NULL OR btrim(match_sender) = '')
  AND coalesce(cardinality(match_keywords), 0) = 0;

ALTER TABLE public.offer_rules
  ADD CONSTRAINT offer_rules_not_catchall
  CHECK (
    (match_sender IS NOT NULL AND btrim(match_sender) <> '')
    OR coalesce(cardinality(match_keywords), 0) > 0
  );
