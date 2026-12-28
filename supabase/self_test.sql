-- ============================================================================
-- PortBackhaul self-test. Run AFTER the migration, in the SQL Editor.
--
-- It plays through a whole job with made-up people: the clearing agent requests
-- the truck, shares tracking with the cargo owner and names one payer, then the
-- cargo is loaded, tracked and delivered. It shows one row per step. Everything it creates is undone before it ends,
-- so nothing is left in your database.
-- ============================================================================

create or replace function pg_temp.pb_act_as(p_user uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce(p_user::text, ''), true);
  perform set_config('request.jwt.claims',
    case when p_user is null then '' else json_build_object('sub', p_user, 'role', 'authenticated')::text end, true);
end;
$$;

-- Runs a statement that must be refused, and checks the reason.
create or replace function pg_temp.pb_expect(p_sql text, p_code text) returns void language plpgsql as $$
declare
  v_got text := 'it was allowed';
begin
  begin
    execute p_sql;
  exception when others then
    v_got := sqlerrm;
  end;
  if position(p_code in v_got) = 0 then raise exception 'expected %, but %', p_code, v_got; end if;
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
  v_agent uuid := gen_random_uuid();
  v_driver uuid := gen_random_uuid();
  v_owner_email text;
  v_where text;
  v_shipment uuid;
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
    v_owner_email := 'selftest-owner-' || v_owner || '@example.invalid';
    insert into auth.users (instance_id, id, aud, role, email, raw_user_meta_data, raw_app_meta_data, created_at, updated_at)
    values ('00000000-0000-0000-0000-000000000000', v_owner, 'authenticated', 'authenticated', v_owner_email,
            '{"role":"CARGO_OWNER","full_name":"Self Test Owner","phone":"0240000001"}', '{}', now(), now());
    select role || ' / ' || account_status into v_txt from public.profiles where id = v_owner;
    if v_txt is distinct from 'CARGO_OWNER / PENDING_APPROVAL' then raise exception 'profile is %', coalesce(v_txt, 'missing'); end if;
    v_steps := v_steps || v_now;

    v_now := 'cargo owner can confirm their email';
    update auth.users set email_confirmed_at = now(), updated_at = now() where id = v_owner;
    select role into v_txt from public.profiles where id = v_owner;
    if v_txt is distinct from 'CARGO_OWNER' then raise exception 'role is %', coalesce(v_txt, 'missing'); end if;
    v_steps := v_steps || v_now;

    v_now := 'clearing agent can sign up';
    insert into auth.users (instance_id, id, aud, role, email, raw_user_meta_data, raw_app_meta_data, created_at, updated_at)
    values ('00000000-0000-0000-0000-000000000000', v_agent, 'authenticated', 'authenticated',
            'selftest-agent-' || v_agent || '@example.invalid',
            '{"role":"CLEARING_AGENT","full_name":"Self Test Agent","phone":"0240000003"}', '{}', now(), now());
    select role into v_txt from public.profiles where id = v_agent;
    if v_txt is distinct from 'CLEARING_AGENT' then raise exception 'role is %', coalesce(v_txt, 'missing'); end if;
    v_steps := v_steps || v_now;

    v_now := 'driver can sign up';
    insert into auth.users (instance_id, id, aud, role, email, raw_user_meta_data, raw_app_meta_data, created_at, updated_at)
    values ('00000000-0000-0000-0000-000000000000', v_driver, 'authenticated', 'authenticated',
            'selftest-driver-' || v_driver || '@example.invalid',
            '{"role":"DRIVER","full_name":"Self Test Driver","phone":"0240000002"}', '{}', now(), now());
    select role into v_txt from public.profiles where id = v_driver;
    if v_txt is distinct from 'DRIVER' then raise exception 'role is %', coalesce(v_txt, 'missing'); end if;
    v_steps := v_steps || v_now;

    v_now := 'admin sees the new cargo owner waiting for approval';
    perform pg_temp.pb_act_as(v_admin);
    select count(*) into v_n from public.admin_list_users(p_status => 'PENDING_APPROVAL', p_role => 'CARGO_OWNER', p_search => v_owner_email) u
      where u.id = v_owner;
    if v_n <> 1 then raise exception 'the owner is not in the list'; end if;
    v_steps := v_steps || v_now;

    v_now := 'admin can approve the agent and the driver';
    perform public.admin_set_account_status(p_user_id => v_agent, p_action => 'APPROVE', p_reason => null);
    perform public.admin_set_account_status(p_user_id => v_driver, p_action => 'APPROVE', p_reason => null);
    select count(*) into v_n from public.profiles where id in (v_agent, v_driver) and account_status = 'APPROVED';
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

    v_now := 'clearing agent requests a truck';
    perform pg_temp.pb_act_as(v_agent);
    v_book := public.book_transport(
      p_truck_type => 'FLATBED', p_capacity => 20, p_pickup_at => now() + interval '1 day',
      p_origin => 'Tema Port', p_destination => 'Kumasi', p_description => 'Self-test cargo', p_weight_kg => 18000,
      p_pickup_lat => 5.63, p_pickup_lng => 0.01, p_destination_lat => 6.69, p_destination_lng => -1.62);
    v_shipment := (v_book ->> 'shipment_id')::uuid;
    if v_book ->> 'assignment_id' is null then raise exception 'no truck request was created'; end if;
    v_steps := v_steps || v_now;

    v_now := 'agent shares tracking with an owner who is not approved yet: the invitation waits';
    v_txt := public.share_tracking(v_shipment, upper(v_owner_email));
    if v_txt <> 'INVITED' then raise exception 'it returned %', v_txt; end if;
    v_steps := v_steps || v_now;

    v_now := 'driver sees the job and sends a price';
    perform pg_temp.pb_act_as(v_driver);
    select count(*) into v_n from public.driver_open_jobs() where assignment_id = (v_book ->> 'assignment_id')::uuid;
    if v_n <> 1 then raise exception 'the job is not in the driver list'; end if;
    v_quote := public.submit_transport_quote((v_book ->> 'assignment_id')::uuid, 4500, 'Includes tarpaulin');
    v_steps := v_steps || v_now;

    v_now := 'a price cannot be accepted until the payer is named';
    perform pg_temp.pb_act_as(v_agent);
    perform pg_temp.pb_expect(format('select public.accept_transport_quote(%L)', v_quote), 'PAYER_REQUIRED');
    perform public.set_payment_terms(v_shipment, 'OWNER', 'MOMO');
    perform pg_temp.pb_expect(format('select public.accept_transport_quote(%L)', v_quote), 'OWNER_NOT_LINKED');
    v_steps := v_steps || v_now;

    v_now := 'approving the owner gives them the tracking';
    perform pg_temp.pb_act_as(v_admin);
    perform public.admin_set_account_status(p_user_id => v_owner, p_action => 'APPROVE', p_reason => null);
    select count(*) into v_n from public.notifications where user_id = v_owner and event_type = 'TRACKING_SHARED';
    if v_n <> 1 then raise exception 'the owner got % notifications', v_n; end if;
    perform pg_temp.pb_act_as(v_owner);
    set local role authenticated;
    select count(*) into v_n from public.cargo_shipments where id = v_shipment;
    reset role;
    if v_n <> 1 then raise exception 'the owner cannot read the cargo'; end if;
    v_steps := v_steps || v_now;

    v_now := 'cargo owner cannot request a truck, see prices or accept one';
    perform pg_temp.pb_expect('select public.book_transport(''FLATBED'', 20, now(), ''Tema'', ''Kumasi'', p_description => ''x'')', 'AGENT_REQUESTS_TRUCK');
    select count(*) into v_n from public.transport_quotes_for_me();
    if v_n <> 0 then raise exception 'the owner can see % prices', v_n; end if;
    perform pg_temp.pb_expect(format('select public.accept_transport_quote(%L)', v_quote), 'ROLE_NOT_AUTHORIZED');
    v_steps := v_steps || v_now;

    v_now := 'agent accepts the price: one trip, one payment, and only the owner pays';
    perform pg_temp.pb_act_as(v_agent);
    v_trip := public.accept_transport_quote(v_quote);
    select count(*) into v_n from public.trip_assignments
      where shipment_id = v_shipment and cargo_owner_id = v_owner and clearing_agent_id = v_agent;
    if v_n <> 1 then raise exception '% trips were created', v_n; end if;
    select count(*) into v_n from public.payments where trip_id = v_trip;
    if v_n <> 1 then raise exception '% payments were created', v_n; end if;
    perform pg_temp.pb_act_as(v_owner);
    set local role authenticated;
    select count(*) into v_n from public.payments
      where trip_id = v_trip and payer_id = v_owner and amount_ghs = 4500 and status = 'PENDING';
    reset role;
    if v_n <> 1 then raise exception 'the owner is not the payer'; end if;
    v_steps := v_steps || v_now;

    v_now := 'agent can switch the job to paying in cash, still one payer';
    perform pg_temp.pb_expect(format('select public.set_payment_terms(%L, ''AGENT'', ''CASH'')', v_shipment), 'ROLE_NOT_AUTHORIZED');
    perform pg_temp.pb_act_as(v_agent);
    perform public.set_payment_terms(v_shipment, 'AGENT', 'CASH');
    select count(*) into v_n from public.payments where trip_id = v_trip and payer_id = v_agent and payment_method = 'CASH';
    if v_n <> 1 then raise exception 'the agent is not the payer'; end if;
    v_steps := v_steps || v_now;

    v_now := 'driver confirms the cash, and the payer is then fixed';
    perform pg_temp.pb_act_as(v_driver);
    perform public.confirm_cash_received(v_trip);
    perform pg_temp.pb_expect(format('select public.confirm_cash_received(%L)', v_trip), 'ALREADY_PAID');
    select count(*) into v_n from public.notifications where user_id in (v_owner, v_agent) and event_type = 'CASH_RECEIVED';
    if v_n <> 2 then raise exception '% of 2 people were told', v_n; end if;
    perform pg_temp.pb_act_as(v_agent);
    perform pg_temp.pb_expect(format('select public.set_payment_terms(%L, ''OWNER'', ''MOMO'')', v_shipment), 'ALREADY_PAID');
    v_steps := v_steps || v_now;

    v_now := 'driver confirms arrival at pickup';
    perform pg_temp.pb_act_as(v_driver);
    perform public.driver_advance_trip(p_trip_id => v_trip, p_action => 'CONFIRM_ARRIVAL');
    v_steps := v_steps || v_now;

    v_now := 'clearing agent confirms loading';
    perform pg_temp.pb_act_as(v_owner);
    perform pg_temp.pb_expect(format('select public.confirm_trip_loading(%L, true)', v_trip), 'AGENT_CONFIRMS_LOADING');
    perform pg_temp.pb_act_as(v_agent);
    perform public.confirm_trip_loading(v_trip, false);
    perform public.confirm_trip_loading(v_trip, true);
    v_steps := v_steps || v_now;

    v_now := 'the owner cannot be cut off once the cargo is loaded';
    perform pg_temp.pb_expect(format('select public.share_tracking(%L, ''someone.else@example.invalid'')', v_shipment), 'TRACKING_LOCKED');
    v_steps := v_steps || v_now;

    v_now := 'driver shares location, and the owner and the agent both see it';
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
    if public.trip_people(v_trip) ->> 'driver_phone' is null then raise exception 'the owner cannot see the driver'; end if;
    perform pg_temp.pb_act_as(v_agent);
    set local role authenticated;
    select count(*) into v_n from public.trip_locations where trip_id = v_trip;
    reset role;
    if v_n < 1 then raise exception 'the agent cannot see the location'; end if;
    v_steps := v_steps || v_now;

    v_now := 'the owner is told as the truck moves';
    set constraints all immediate;
    set constraints all deferred;
    select count(*) into v_n from public.notifications
      where user_id = v_owner and event_type = 'TRIP_UPDATE' and data ->> 'trip_id' = v_trip::text;
    if v_n < 1 then raise exception 'the owner was not told'; end if;
    v_steps := v_steps || v_now;

    v_now := 'driver reports a truck problem, and the owner and the agent are told';
    perform pg_temp.pb_act_as(v_driver);
    v_incident := public.report_trip_incident(v_trip, 'BREAKDOWN', 'Self-test breakdown');
    select count(*) into v_n from public.notifications where user_id in (v_owner, v_agent) and event_type = 'TRUCK_PROBLEM';
    if v_n <> 2 then raise exception '% of 2 people were notified', v_n; end if;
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
    get stacked diagnostics v_txt = message_text, v_where = pg_exception_context;
    v_txt := v_txt || ' | where: ' || left(v_where, 700);
  end;

  return query select s, 'PASS'::text from unnest(v_steps) s;
  if v_now is not null then
    return query select v_now, 'FAIL: ' || v_txt;
    return query select 'steps after this were not run'::text, '-'::text;
  end if;
end;
$$;

select * from pg_temp.pb_self_test();
