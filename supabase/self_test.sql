-- ============================================================================
-- PortBackhaul self-test. Run AFTER the migration, in the SQL Editor.
--
-- It plays through a whole job with made-up people (sign up, approve, register
-- a truck, book, send a price, accept, load, track, report a problem, deliver)
-- and shows one row per step. Everything it creates is undone before it ends,
-- so nothing is left in your database.
-- ============================================================================

create or replace function pg_temp.pb_act_as(p_user uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce(p_user::text, ''), true);
  perform set_config('request.jwt.claims',
    case when p_user is null then '' else json_build_object('sub', p_user, 'role', 'authenticated')::text end, true);
end;
$$;

create or replace function pg_temp.pb_self_test()
returns table (step text, result text)
language plpgsql
as $$
declare
  v_steps text[] := '{}';
  v_now text := 'setup';
  v_owner uuid := gen_random_uuid();
  v_driver uuid := gen_random_uuid();
  v_admin uuid;
  v_truck uuid;
  v_book jsonb;
  v_quote uuid;
  v_trip uuid;
  v_incident uuid;
  v_code text;
  v_res jsonb;
  v_ok boolean;
  v_n integer;
  v_txt text;
begin
  begin
    v_now := 'find an approved admin who can approve users';
    select p.id into v_admin from public.profiles p
      where p.role = 'ADMIN' and p.account_status = 'APPROVED'
        and exists (select 1 from public.admin_permissions ap where ap.admin_user_id = p.id and ap.permission = 'USER_APPROVE')
        and exists (select 1 from public.admin_permissions ap where ap.admin_user_id = p.id and ap.permission = 'DOCUMENT_REVIEW')
      limit 1;
    if v_admin is null then raise exception 'no such admin found'; end if;
    v_steps := v_steps || v_now;

    v_now := 'cargo owner can sign up';
    insert into auth.users (instance_id, id, aud, role, email, raw_user_meta_data, raw_app_meta_data, created_at, updated_at)
    values ('00000000-0000-0000-0000-000000000000', v_owner, 'authenticated', 'authenticated',
            'selftest-owner-' || v_owner || '@example.invalid',
            '{"role":"CARGO_OWNER","full_name":"Self Test Owner","phone":"0240000001"}', '{}', now(), now());
    select role || ' / ' || account_status into v_txt from public.profiles where id = v_owner;
    if v_txt is distinct from 'CARGO_OWNER / PENDING' then raise exception 'profile is %', coalesce(v_txt, 'missing'); end if;
    v_steps := v_steps || v_now;

    v_now := 'driver can sign up';
    insert into auth.users (instance_id, id, aud, role, email, raw_user_meta_data, raw_app_meta_data, created_at, updated_at)
    values ('00000000-0000-0000-0000-000000000000', v_driver, 'authenticated', 'authenticated',
            'selftest-driver-' || v_driver || '@example.invalid',
            '{"role":"DRIVER","full_name":"Self Test Driver","phone":"0240000002"}', '{}', now(), now());
    select role into v_txt from public.profiles where id = v_driver;
    if v_txt is distinct from 'DRIVER' then raise exception 'role is %', coalesce(v_txt, 'missing'); end if;
    v_steps := v_steps || v_now;

    v_now := 'admin can approve both accounts';
    perform pg_temp.pb_act_as(v_admin);
    perform public.admin_set_account_status(p_user_id => v_owner, p_action => 'APPROVE', p_reason => null);
    perform public.admin_set_account_status(p_user_id => v_driver, p_action => 'APPROVE', p_reason => null);
    select count(*) into v_n from public.profiles where id in (v_owner, v_driver) and account_status = 'APPROVED';
    if v_n <> 2 then raise exception 'accounts were not approved'; end if;
    v_steps := v_steps || v_now;

    v_now := 'driver can register a truck and an admin can approve it';
    perform pg_temp.pb_act_as(v_driver);
    v_truck := public.register_my_truck('ST-' || substr(v_driver::text, 1, 8), 'FLATBED', 30);
    perform pg_temp.pb_act_as(v_admin);
    perform public.admin_review_truck(v_truck, 'VERIFIED');
    v_steps := v_steps || v_now;

    v_now := 'approving a driver account also verifies the driver';
    select verification_status into v_txt from public.drivers where profile_id = v_driver;
    if v_txt is distinct from 'VERIFIED' then raise exception 'driver record is %', coalesce(v_txt, 'missing'); end if;
    v_steps := v_steps || v_now;

    v_now := 'driver can switch availability off and on';
    perform pg_temp.pb_act_as(v_driver);
    set local role authenticated;
    update public.drivers set is_available = false where profile_id = v_driver;
    update public.drivers set is_available = true where profile_id = v_driver;
    get diagnostics v_n = row_count;
    reset role;
    if v_n <> 1 then raise exception 'row level security blocked the update'; end if;
    v_steps := v_steps || v_now;

    v_now := 'cargo owner can book transport and see it';
    perform pg_temp.pb_act_as(v_owner);
    v_book := public.book_transport(
      p_truck_type => 'FLATBED', p_capacity => 20, p_pickup_at => now() + interval '1 day',
      p_origin => 'Tema Port', p_destination => 'Kumasi', p_description => 'Self-test cargo', p_weight_kg => 18000,
      p_pickup_lat => 5.63, p_pickup_lng => 0.01, p_destination_lat => 6.69, p_destination_lng => -1.62);
    set local role authenticated;
    select count(*) into v_n from public.cargo_shipments where id = (v_book ->> 'shipment_id')::uuid;
    reset role;
    if v_n <> 1 then raise exception 'the owner cannot read their shipment'; end if;
    v_steps := v_steps || v_now;

    v_now := 'driver sees the job and sends a price';
    perform pg_temp.pb_act_as(v_driver);
    select count(*) into v_n from public.driver_open_jobs() where assignment_id = (v_book ->> 'assignment_id')::uuid;
    if v_n <> 1 then raise exception 'the job is not in the driver list'; end if;
    v_quote := public.submit_transport_quote((v_book ->> 'assignment_id')::uuid, 4500, 'Includes tarpaulin');
    v_steps := v_steps || v_now;

    v_now := 'cargo owner accepts the price: one trip, one payment, owner pays';
    perform pg_temp.pb_act_as(v_owner);
    v_trip := public.accept_transport_quote(v_quote);
    select count(*) into v_n from public.trip_assignments where shipment_id = (v_book ->> 'shipment_id')::uuid;
    if v_n <> 1 then raise exception '% trips were created', v_n; end if;
    set local role authenticated;
    select count(*) into v_n from public.payments
      where trip_id = v_trip and payer_id = v_owner and amount_ghs = 4500 and status = 'PENDING';
    reset role;
    if v_n <> 1 then raise exception '% matching payments', v_n; end if;
    v_steps := v_steps || v_now;

    v_now := 'driver confirms arrival at pickup';
    perform pg_temp.pb_act_as(v_driver);
    perform public.driver_advance_trip(p_trip_id => v_trip, p_action => 'CONFIRM_ARRIVAL');
    v_steps := v_steps || v_now;

    v_now := 'cargo owner confirms loading';
    perform pg_temp.pb_act_as(v_owner);
    perform public.confirm_trip_loading(v_trip, false);
    perform public.confirm_trip_loading(v_trip, true);
    v_steps := v_steps || v_now;

    v_now := 'driver starts the trip and shares location';
    perform pg_temp.pb_act_as(v_driver);
    perform public.driver_advance_trip(p_trip_id => v_trip, p_action => 'START_TRIP');
    v_ok := public.record_trip_location(p_trip_id => v_trip, p_lat => 5.9::double precision, p_lng => (-0.3)::double precision,
      p_speed => 40::numeric, p_heading => 90::numeric, p_accuracy => 10::numeric);
    if v_ok is not true then raise exception 'record_trip_location returned %, so no position was saved (trip is %)', coalesce(v_ok::text, 'null'), (select status from public.trip_assignments where id = v_trip); end if;
    select count(*) into v_n from public.trip_locations where trip_id = v_trip;
    if v_n < 1 then raise exception 'record_trip_location returned true but saved no row'; end if;
    perform pg_temp.pb_act_as(v_owner);
    set local role authenticated;
    select count(*) into v_n from public.trip_locations where trip_id = v_trip;
    reset role;
    if v_n < 1 then raise exception 'the owner cannot see the location'; end if;
    v_steps := v_steps || v_now;

    v_now := 'driver reports a truck problem and the owner is told';
    perform pg_temp.pb_act_as(v_driver);
    v_incident := public.report_trip_incident(v_trip, 'BREAKDOWN', 'Self-test breakdown');
    select count(*) into v_n from public.notifications where user_id = v_owner and event_type = 'TRUCK_PROBLEM';
    if v_n <> 1 then raise exception 'the owner was not notified'; end if;
    perform pg_temp.pb_act_as(v_owner);
    perform public.update_trip_incident(v_incident, 'ACKNOWLEDGED', 'Help is coming');
    perform pg_temp.pb_act_as(v_driver);
    perform public.update_trip_incident(v_incident, 'RESOLVED', 'Fixed');
    v_steps := v_steps || v_now;

    v_now := 'delivery is confirmed with the owner''s code';
    perform public.driver_advance_trip(p_trip_id => v_trip, p_action => 'ARRIVED_DESTINATION');
    perform pg_temp.pb_act_as(v_owner);
    v_code := public.issue_trip_delivery_code(v_trip);
    perform pg_temp.pb_act_as(v_driver);
    v_res := public.confirm_trip_delivery(v_trip, v_code, 'Self Test Receiver');
    if not (v_res ->> 'ok')::boolean then raise exception '%', v_res ->> 'error'; end if;
    select status into v_txt from public.trip_assignments where id = v_trip;
    if v_txt not in ('DELIVERY_CONFIRMED', 'COMPLETED') then raise exception 'trip is %', v_txt; end if;
    v_steps := v_steps || v_now;

    v_now := null;
    -- Undo everything above. Caught just below.
    raise exception 'PB_SELF_TEST_UNDO';
  exception when others then
    v_txt := sqlerrm;
  end;

  return query select s, 'PASS'::text from unnest(v_steps) s;
  if v_now is not null then
    return query select v_now, 'FAIL: ' || v_txt;
    return query select 'steps after this were not run'::text, '-'::text;
  end if;
end;
$$;

select * from pg_temp.pb_self_test();
