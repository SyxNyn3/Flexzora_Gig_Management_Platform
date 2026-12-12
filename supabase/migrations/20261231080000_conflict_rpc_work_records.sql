-- WR-3b: booked work_records join the conflict truth-set.
--
-- worker_conflicts / worker_travel_conflicts previously read only
-- confirmed shift_assignments + declared-unavailable availability. A
-- worker with a booked self-mode email gig (work_records) could still
-- be matched into an overlapping marketplace shift — the primary mode
-- was structurally invisible to matching. This adds a third EXISTS over
-- work_records where status='booked' with strict window overlap
-- (adjacency is not a conflict, same as assignments).
--
-- travel_infeasible / travel_tight are deliberately unchanged:
-- work_records carry no venue coordinates (location_text only), so no
-- travel-time computation is possible — they contribute hard conflicts
-- only. shares_party gating and SECURITY DEFINER are preserved.

CREATE OR REPLACE FUNCTION worker_conflicts(
  p_worker_ids uuid[],
  p_start timestamptz,
  p_end timestamptz,
  p_buffer_minutes integer DEFAULT 60
) RETURNS TABLE (worker_id uuid, hard_conflict boolean, buffer_conflict boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, extensions AS $$
  SELECT w.id,
         CASE WHEN shares_party(w.id) THEN EXISTS (
      SELECT 1 FROM shift_assignments a
      JOIN shifts s ON s.id = a.shift_id
      JOIN events e ON e.id = s.event_id
      WHERE a.worker_id = w.id AND a.status = 'confirmed'
        AND s.status <> 'cancelled' AND e.status <> 'cancelled'
        AND s.starts_at < p_end AND s.ends_at > p_start
    ) OR EXISTS (
      SELECT 1 FROM availability av
      WHERE av.worker_id = w.id AND av.is_available = false
        AND av.start_time < p_end AND av.end_time > p_start
    ) OR EXISTS (
      SELECT 1 FROM work_records wr
      WHERE wr.worker_id = w.id AND wr.status = 'booked'
        AND wr.starts_at < p_end AND wr.ends_at > p_start
    ) ELSE NULL END,
         CASE WHEN shares_party(w.id) THEN EXISTS (
      SELECT 1 FROM shift_assignments a
      JOIN shifts s ON s.id = a.shift_id
      JOIN events e ON e.id = s.event_id
      WHERE a.worker_id = w.id AND a.status = 'confirmed'
        AND s.status <> 'cancelled' AND e.status <> 'cancelled'
        AND s.starts_at < p_end + make_interval(mins => p_buffer_minutes)
        AND s.ends_at > p_start - make_interval(mins => p_buffer_minutes)
    ) OR EXISTS (
      SELECT 1 FROM work_records wr
      WHERE wr.worker_id = w.id AND wr.status = 'booked'
        AND wr.starts_at < p_end + make_interval(mins => p_buffer_minutes)
        AND wr.ends_at > p_start - make_interval(mins => p_buffer_minutes)
    ) ELSE NULL END
  FROM unnest(p_worker_ids) AS w(id)
$$;

CREATE OR REPLACE FUNCTION worker_travel_conflicts(
  p_worker_ids uuid[],
  p_start timestamptz,
  p_end timestamptz,
  p_venue_lat double precision DEFAULT NULL,
  p_venue_lng double precision DEFAULT NULL
) RETURNS TABLE (worker_id uuid, hard_conflict boolean, travel_infeasible boolean, travel_tight boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, extensions AS $$
  SELECT w.id,
         CASE WHEN shares_party(w.id) THEN (
    EXISTS (
      SELECT 1 FROM shift_assignments a
      JOIN shifts s ON s.id = a.shift_id
      JOIN events e ON e.id = s.event_id
      WHERE a.worker_id = w.id AND a.status = 'confirmed'
        AND s.status <> 'cancelled' AND e.status <> 'cancelled'
        AND s.starts_at < p_end AND s.ends_at > p_start
    ) OR EXISTS (
      SELECT 1 FROM availability av
      WHERE av.worker_id = w.id AND av.is_available = false
        AND av.start_time < p_end AND av.end_time > p_start
    ) OR EXISTS (
      SELECT 1 FROM work_records wr
      WHERE wr.worker_id = w.id AND wr.status = 'booked'
        AND wr.starts_at < p_end AND wr.ends_at > p_start
    )) ELSE NULL END,
         CASE WHEN shares_party(w.id) THEN (
    p_venue_lat IS NOT NULL AND p_venue_lng IS NOT NULL AND EXISTS (
      SELECT 1 FROM shift_assignments a
      JOIN shifts s ON s.id = a.shift_id
      JOIN events e ON e.id = s.event_id
      LEFT JOIN venues v ON v.id = e.venue_id
      WHERE a.worker_id = w.id AND a.status = 'confirmed'
        AND s.status <> 'cancelled' AND e.status <> 'cancelled'
        AND (
          (s.ends_at <= p_start AND extract(epoch from (p_start - s.ends_at)) / 60
             < COALESCE(travel_minutes(v.latitude, v.longitude, p_venue_lat, p_venue_lng), 60))
          OR
          (s.starts_at >= p_end AND extract(epoch from (s.starts_at - p_end)) / 60
             < COALESCE(travel_minutes(v.latitude, v.longitude, p_venue_lat, p_venue_lng), 60))
        )
    )) ELSE NULL END,
         CASE WHEN shares_party(w.id) THEN EXISTS (
      SELECT 1 FROM shift_assignments a
      JOIN shifts s ON s.id = a.shift_id
      JOIN events e ON e.id = s.event_id
      LEFT JOIN venues v ON v.id = e.venue_id
      WHERE a.worker_id = w.id AND a.status = 'confirmed'
        AND s.status <> 'cancelled' AND e.status <> 'cancelled'
        AND (
          (s.ends_at <= p_start AND extract(epoch from (p_start - s.ends_at)) / 60
             < COALESCE(travel_minutes(v.latitude, v.longitude, p_venue_lat, p_venue_lng), 60) + 60)
          OR
          (s.starts_at >= p_end AND extract(epoch from (s.starts_at - p_end)) / 60
             < COALESCE(travel_minutes(v.latitude, v.longitude, p_venue_lat, p_venue_lng), 60) + 60)
        )
    ) ELSE NULL END
  FROM unnest(p_worker_ids) AS w(id)
$$;

revoke all on function worker_conflicts(uuid[], timestamptz, timestamptz, integer) from public, anon;
revoke all on function worker_travel_conflicts(uuid[], timestamptz, timestamptz, double precision, double precision) from public, anon;
grant execute on function worker_conflicts(uuid[], timestamptz, timestamptz, integer) to authenticated, service_role;
grant execute on function worker_travel_conflicts(uuid[], timestamptz, timestamptz, double precision, double precision) to authenticated, service_role;
