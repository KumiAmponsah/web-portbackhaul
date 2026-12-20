-- ============================================================================
-- PortBackhaul: fix live GPS tracking.
--
-- The database had two versions of record_trip_location. The one taking
-- "double precision" for speed/heading/accuracy compares trip_assignments.driver_id
-- (a drivers.id) with auth.uid() (a profile id), so it never matches and always
-- returns false: no position is ever saved. It also writes to a column named
-- "accuracy" instead of "accuracy_m". Having two versions also makes calls from
-- the app ambiguous.
--
-- This removes that broken version. The correct version (numeric speed/heading/
-- accuracy, with the approved-driver check, active-trip check and throttle) stays.
--
-- It also sets how often a position may be saved to 30 seconds, so customers
-- see the truck move more smoothly (it was 120 seconds by default).
--
-- HOW TO RUN: SQL Editor > paste > Run. Safe to run more than once.
-- ============================================================================

begin;

drop function if exists public.record_trip_location(
  uuid, double precision, double precision, double precision, double precision, double precision);

-- Signed-in drivers must still be able to call the remaining version.
grant execute on function public.record_trip_location(
  uuid, double precision, double precision, numeric, numeric, numeric) to authenticated;

-- 30 seconds between saved positions. Change the number to adjust.
update public.platform_settings set value = to_jsonb(30)
  where key = 'gps_ping_interval_seconds';
insert into public.platform_settings (key, value)
  select 'gps_ping_interval_seconds', to_jsonb(30)
  where not exists (select 1 from public.platform_settings where key = 'gps_ping_interval_seconds');

notify pgrst, 'reload schema';

commit;
