-- Open beta: signups are self-serve, so new profiles are approved by default.
-- profiles.beta_approved now acts as a revoke/ban switch instead of an
-- invite gate — ProtectedRoute still locks accounts whose flag is false
-- (existing rows keep their current value; only the DEFAULT changes).
-- Waitlist claims keep working: claim_waitlist_spot still prefills profile
-- fields and marks the founding-crew spot.

ALTER TABLE public.profiles
  ALTER COLUMN beta_approved SET DEFAULT true;
