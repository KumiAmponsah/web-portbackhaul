-- ============================================================================
-- PortBackhaul: who requests, who pays, who tracks.
--
--   1. Only the clearing agent requests a truck, sees drivers' prices and
--      accepts one.
--   2. The clearing agent shares tracking with the cargo owner by email. Both
--      then see the cargo, driver, truck and live position until delivery.
--   3. One payer per job, the clearing agent OR the cargo owner, named before a
--      price is accepted. Payment is by mobile money or in cash.
--
-- HOW TO RUN: Supabase dashboard > SQL Editor > paste this whole file > Run.
-- Run it before (or just as) the matching version of the website goes live,
-- then run supabase/self_test.sql.
--
-- It runs in one transaction: if any statement fails, nothing is changed. No
-- data is deleted. Trips already on the road keep working. Safe to run twice.
-- Do not run the older file 20261220120000 again after this one: it would bring
-- back the old rules.
-- ============================================================================

begin;

-- ---------------------------------------------------------------------------
-- 1. New columns, table and notification types
-- ---------------------------------------------------------------------------

select public.pb_widen_check('public.notifications', 'event_type', array[
  'TRACKING_SHARED', 'TRACKING_REMOVED', 'TRIP_UPDATE', 'PAYMENT_DUE', 'PAYMENT_TERMS', 'CASH_RECEIVED']);

-- What the agent arranged for a shipment. No policies on purpose: it is read
-- through shipment_terms(), which hides the owner's email from the driver.
create table if not exists public.cargo_terms (
  shipment_id uuid primary key references public.cargo_shipments(id) on delete cascade,
  payer text check (payer in ('AGENT', 'OWNER')),
  payment_method text check (payment_method in ('MOMO', 'CASH')),
  owner_email text,
  shared_at timestamptz,
  updated_at timestamptz not null default now()
);
create index if not exists cargo_terms_owner_email_idx on public.cargo_terms (owner_email) where owner_email is not null;
alter table public.cargo_terms enable row level security;
revoke all on public.cargo_terms from anon, authenticated;

-- Cash never changes payments.status, so it can never trigger a mobile money
-- payout. It is recorded in its own columns.
alter table public.payments
  add column if not exists payer_party text check (payer_party in ('AGENT', 'OWNER')),
  add column if not exists payment_method text check (payment_method in ('MOMO', 'CASH')),
  add column if not exists cash_received_at timestamptz,
  add column if not exists cash_confirmed_by uuid references public.profiles(id);

-- ---------------------------------------------------------------------------
-- 2. One payer, one method
-- ---------------------------------------------------------------------------

create or replace function public.pb_notify_payment_due(p_trip_id uuid)
returns void
language sql security definer
set search_path = public, pg_temp
as $$
  select public.pb_notify(p.payer_id, 'PAYMENT_DUE', 'You are paying for this transport',
    format('%s: GHS %s, %s.', t.trip_ref, to_char(p.amount_ghs, 'FM999,999,990.00'),
           case when p.payment_method = 'CASH' then 'in cash to the driver' else 'by mobile money' end),
    jsonb_build_object('trip_id', t.id, 'shipment_id', t.shipment_id))
  from public.payments p join public.trip_assignments t on t.id = p.trip_id
  where p.trip_id = p_trip_id;
$$;

-- Stops a change while money has moved or a mobile money prompt is waiting.
create or replace function public.pb_require_unpaid(p_shipment_id uuid)
returns void
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
begin
  if exists (
    select 1 from payments p
    where p.shipment_id = p_shipment_id
      and (p.cash_received_at is not null or p.status not in ('PENDING', 'FAILED', 'CANCELLED', 'REFUNDED'))
  ) then
    raise exception 'ALREADY_PAID';
  end if;
  if exists (
    select 1 from payment_transactions x
    where (x.shipment_id = p_shipment_id
           or x.trip_id in (select id from trip_assignments where shipment_id = p_shipment_id))
      and (x.status = 'SUCCESS'
           or (x.status not in ('FAILED', 'CANCELLED', 'REFUNDED') and x.created_at > now() - interval '30 minutes'))
  ) then
    raise exception 'PAYMENT_IN_PROGRESS';
  end if;
end;
$$;

create or replace function public.set_payment_terms(p_shipment_id uuid, p_payer text, p_method text)
returns void
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := pb_require_role(array['CLEARING_AGENT']);
  s cargo_shipments;
  v_owner uuid;
  v_trip uuid;
begin
  if coalesce(p_payer, '') not in ('AGENT', 'OWNER') or coalesce(p_method, '') not in ('MOMO', 'CASH') then
    raise exception 'PAYER_REQUIRED';
  end if;
  select * into s from cargo_shipments where id = p_shipment_id for update;
  if s.id is null or s.clearing_agent_id is distinct from v_uid then raise exception 'RESOURCE_NOT_AUTHORIZED'; end if;
  perform pb_require_unpaid(s.id);

  v_owner := nullif(s.owner_id, s.clearing_agent_id);
  select id into v_trip from trip_assignments
    where shipment_id = s.id and status <> 'CANCELLED' order by created_at desc limit 1;
  if v_trip is not null and p_payer = 'OWNER' and p_method = 'MOMO' and v_owner is null then
    raise exception 'OWNER_NOT_LINKED';
  end if;

  insert into cargo_terms (shipment_id, payer, payment_method) values (s.id, p_payer, p_method)
  on conflict (shipment_id) do update
    set payer = excluded.payer, payment_method = excluded.payment_method, updated_at = now();

  if v_trip is not null then
    update payments set payer_party = p_payer, payment_method = p_method,
      payer_id = case when p_payer = 'OWNER' then v_owner else s.clearing_agent_id end
      where trip_id = v_trip;
    if p_payer = 'OWNER' then perform pb_notify_payment_due(v_trip); end if;
    perform pb_notify(d.profile_id, 'PAYMENT_TERMS', 'Payment arrangement changed',
      format('%s: the %s pays, %s.', t.trip_ref,
             case when p_payer = 'OWNER' then 'cargo owner' else 'clearing agent' end,
             case when p_method = 'CASH' then 'in cash' else 'by mobile money' end),
      jsonb_build_object('trip_id', t.id))
    from trip_assignments t join drivers d on d.id = t.driver_id where t.id = v_trip;
  end if;
  perform pb_audit('PAYMENT_TERMS_SET', 'cargo_shipment', s.id, v_trip, jsonb_build_object('payer', p_payer, 'method', p_method));
end;
$$;

-- The driver is the one receiving the cash, so the driver confirms it.
create or replace function public.confirm_cash_received(p_trip_id uuid)
returns void
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := pb_require_role(array['DRIVER']);
  t trip_assignments;
  p payments;
begin
  select ta.* into t from trip_assignments ta join drivers d on d.id = ta.driver_id
    where ta.id = p_trip_id and d.profile_id = v_uid;
  if t.id is null then raise exception 'RESOURCE_NOT_AUTHORIZED'; end if;
  select * into p from payments where trip_id = t.id order by created_at desc limit 1 for update;
  if p.id is null or p.payment_method is distinct from 'CASH' then raise exception 'NOT_A_CASH_JOB'; end if;
  perform pb_require_unpaid(t.shipment_id);

  update payments set cash_received_at = now(), cash_confirmed_by = v_uid where id = p.id;
  perform pb_notify_customers(t.id, 'CASH_RECEIVED', 'Driver confirmed the cash payment',
    format('%s: GHS %s received in cash.', t.trip_ref, to_char(p.amount_ghs, 'FM999,999,990.00')),
    jsonb_build_object('trip_id', t.id));
  perform pb_audit('CASH_RECEIVED', 'payment', p.id, t.id, jsonb_build_object('amount_ghs', p.amount_ghs));
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Sharing tracking with the cargo owner
-- ---------------------------------------------------------------------------

create or replace function public.pb_link_cargo_owner(p_shipment_id uuid, p_owner_id uuid)
returns void
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  s cargo_shipments;
  v_trip uuid;
begin
  update cargo_shipments set owner_id = p_owner_id, updated_at = now() where id = p_shipment_id returning * into s;
  update trip_assignments set cargo_owner_id = p_owner_id, updated_at = now() where shipment_id = s.id;
  update cargo_terms set shared_at = now(), updated_at = now() where shipment_id = s.id;
  update payments set payer_id = p_owner_id where shipment_id = s.id and payer_party = 'OWNER' and payer_id is null;

  select id into v_trip from trip_assignments
    where shipment_id = s.id and status <> 'CANCELLED' order by created_at desc limit 1;
  perform pb_notify(p_owner_id, 'TRACKING_SHARED', 'You can now track your cargo',
    format('%s shared %s with you: %s to %s.',
           (select coalesce(company_name, full_name, 'Your clearing agent') from profiles where id = s.clearing_agent_id),
           s.cargo_ref, s.pickup_location_text, s.destination_city),
    jsonb_strip_nulls(jsonb_build_object('shipment_id', s.id, 'trip_id', v_trip)));
  if exists (select 1 from payments where trip_id = v_trip and payer_party = 'OWNER'
             and status = 'PENDING' and cash_received_at is null) then
    perform pb_notify_payment_due(v_trip);
  end if;
  perform pb_audit('TRACKING_SHARED', 'cargo_shipment', s.id, v_trip, jsonb_build_object('owner_id', p_owner_id));
end;
$$;

-- Gives the owner's own account the tracking. If they have no approved account
-- yet, the email is kept and linked as soon as they are approved.
create or replace function public.share_tracking(p_shipment_id uuid, p_owner_email text)
returns text
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := pb_require_role(array['CLEARING_AGENT']);
  v_email text := lower(trim(coalesce(p_owner_email, '')));
  s cargo_shipments;
  v_old text;
  v_role text;
  v_new uuid;
begin
  if v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then raise exception 'OWNER_EMAIL_INVALID'; end if;
  select * into s from cargo_shipments where id = p_shipment_id for update;
  if s.id is null or s.clearing_agent_id is distinct from v_uid then raise exception 'RESOURCE_NOT_AUTHORIZED'; end if;
  select owner_email into v_old from cargo_terms where shipment_id = s.id;

  if s.owner_id <> s.clearing_agent_id then
    if v_old = v_email then return 'LINKED'; end if;
    -- An owner cannot be cut off once their goods are being loaded, or when
    -- they sent the cargo themselves.
    if v_old is null or exists (
      select 1 from trip_assignments where shipment_id = s.id
        and status not in ('ASSIGNED', 'DRIVER_ACCEPTED', 'DRIVER_ARRIVED', 'CANCELLED')
    ) then
      raise exception 'TRACKING_LOCKED';
    end if;
    perform pb_require_unpaid(s.id);
  end if;

  select p.role into v_role from auth.users u join profiles p on p.id = u.id where lower(u.email) = v_email limit 1;
  if v_role is not null and v_role <> 'CARGO_OWNER' then raise exception 'OWNER_EMAIL_WRONG_ROLE'; end if;
  select p.id into v_new from auth.users u join profiles p on p.id = u.id
    where lower(u.email) = v_email and u.email_confirmed_at is not null
      and p.role = 'CARGO_OWNER' and p.account_status = 'APPROVED'
    limit 1;

  if s.owner_id <> s.clearing_agent_id then
    if v_new is null and exists (
      select 1 from payments where shipment_id = s.id and payer_party = 'OWNER' and payment_method = 'MOMO'
    ) then
      raise exception 'OWNER_NOT_LINKED';
    end if;
    perform pb_notify(s.owner_id, 'TRACKING_REMOVED', 'Tracking removed',
      format('%s is no longer shared with you. Call your clearing agent if you did not expect this.', s.cargo_ref), '{}'::jsonb);
    update cargo_shipments set owner_id = clearing_agent_id where id = s.id;
    update trip_assignments set cargo_owner_id = clearing_agent_id where shipment_id = s.id;
    update payments set payer_id = null where shipment_id = s.id and payer_party = 'OWNER';
    perform pb_audit('TRACKING_REMOVED', 'cargo_shipment', s.id, null, jsonb_build_object('owner_id', s.owner_id));
  end if;

  insert into cargo_terms (shipment_id, owner_email) values (s.id, v_email)
  on conflict (shipment_id) do update set owner_email = excluded.owner_email, shared_at = null, updated_at = now();

  if v_new is null then return 'INVITED'; end if;
  perform pb_link_cargo_owner(s.id, v_new);
  return 'LINKED';
end;
$$;

-- Links waiting invitations when the owner's account becomes ready. The email
-- must be confirmed, so nobody can claim cargo with an address that isn't theirs.
create or replace function public.pb_link_waiting_cargo(p_profile_id uuid)
returns void
language sql security definer
set search_path = public, pg_temp
as $$
  select public.pb_link_cargo_owner(s.id, p.id)
  from public.profiles p
  join auth.users u on u.id = p.id and u.email_confirmed_at is not null
  join public.cargo_terms ct on ct.owner_email = lower(u.email)
  join public.cargo_shipments s on s.id = ct.shipment_id and s.owner_id = s.clearing_agent_id
  where p.id = p_profile_id and p.role = 'CARGO_OWNER' and p.account_status = 'APPROVED';
$$;

create or replace function public.pb_link_waiting_cargo_trigger()
returns trigger
language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  perform pb_link_waiting_cargo(new.id);
  return null;
end;
$$;

drop trigger if exists zz_pb_owner_approved on public.profiles;
create trigger zz_pb_owner_approved
  after update of account_status on public.profiles
  for each row
  when (new.role = 'CARGO_OWNER' and new.account_status = 'APPROVED' and old.account_status is distinct from 'APPROVED')
  execute function public.pb_link_waiting_cargo_trigger();

drop trigger if exists zz_pb_owner_email_confirmed on auth.users;
create trigger zz_pb_owner_email_confirmed
  after update of email_confirmed_at on auth.users
  for each row
  when (new.email_confirmed_at is not null and old.email_confirmed_at is null)
  execute function public.pb_link_waiting_cargo_trigger();

-- Everything a screen needs about who tracks and who pays.
create or replace function public.shipment_terms(p_shipment_id uuid)
returns jsonb
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
declare
  v_is_driver boolean;
begin
  if not pb_can_view_shipment(p_shipment_id) then raise exception 'RESOURCE_NOT_AUTHORIZED'; end if;
  select role = 'DRIVER' into v_is_driver from profiles where id = auth.uid();
  return (
    select jsonb_build_object(
      'payer', ct.payer,
      'payment_method', ct.payment_method,
      'owner_state', case when s.owner_id is distinct from s.clearing_agent_id then 'LINKED'
                          when ct.owner_email is not null then 'INVITED' else 'NONE' end,
      'owner_email', case when not v_is_driver then ct.owner_email end,
      'owner_name', coalesce(op.company_name, op.full_name),
      'owner_phone', op.phone,
      'agent_name', coalesce(ap.company_name, ap.full_name),
      'agent_phone', ap.phone,
      'owner_can_change', s.owner_id = s.clearing_agent_id or (ct.owner_email is not null and not exists (
        select 1 from trip_assignments t where t.shipment_id = s.id
          and t.status not in ('ASSIGNED', 'DRIVER_ACCEPTED', 'DRIVER_ARRIVED', 'CANCELLED'))))
    from cargo_shipments s
    left join cargo_terms ct on ct.shipment_id = s.id
    left join profiles op on op.id = s.owner_id and op.id is distinct from s.clearing_agent_id
    left join profiles ap on ap.id = s.clearing_agent_id
    where s.id = p_shipment_id
  );
end;
$$;

-- For cargo an owner registered earlier without an agent.
create or replace function public.send_cargo_to_agent(p_shipment_id uuid, p_agent_id uuid)
returns void
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := pb_require_role(array['CARGO_OWNER']);
  s cargo_shipments;
begin
  select * into s from cargo_shipments where id = p_shipment_id for update;
  if s.id is null or s.owner_id <> v_uid or s.clearing_agent_id is not null
     or not exists (select 1 from profiles where id = p_agent_id and role = 'CLEARING_AGENT' and account_status = 'APPROVED') then
    raise exception 'RESOURCE_NOT_AUTHORIZED';
  end if;
  if exists (select 1 from trip_assignments where shipment_id = s.id and status <> 'CANCELLED') then
    raise exception 'INVALID_STATUS_TRANSITION';
  end if;
  update cargo_shipments set clearing_agent_id = p_agent_id, updated_at = now() where id = s.id;
  -- An open truck request goes with it: the agent now answers the prices.
  update shipment_assignments set requested_by = p_agent_id, updated_at = now()
    where shipment_id = s.id and status in ('REQUESTED', 'OFFERED', 'PENDING', 'OPEN');
  perform pb_notify(p_agent_id, 'CARGO_SUBMITTED', 'New cargo to clear',
    format('%s: %s to %s', s.cargo_ref, s.pickup_location_text, s.destination_city),
    jsonb_build_object('shipment_id', s.id));
  perform pb_audit('CARGO_SENT_TO_AGENT', 'cargo_shipment', s.id, null, jsonb_build_object('agent_id', p_agent_id));
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Requesting a truck and choosing a price: clearing agent only
-- ---------------------------------------------------------------------------

-- The version without payer and owner email (new parameters mean a new function).
drop function if exists public.book_transport(
  text, numeric, timestamptz, text, text, uuid, text, text, numeric, text, text, text,
  double precision, double precision, double precision, double precision, text, uuid, uuid);

create or replace function public.book_transport(
  p_truck_type text,
  p_capacity numeric,
  p_pickup_at timestamptz,
  p_origin text,
  p_destination text,
  p_shipment_id uuid default null,
  p_cargo_type text default 'GENERAL',
  p_description text default null,
  p_weight_kg numeric default null,
  p_container_number text default null,
  p_consignee_name text default null,
  p_consignee_contact text default null,
  p_pickup_lat double precision default null,
  p_pickup_lng double precision default null,
  p_destination_lat double precision default null,
  p_destination_lng double precision default null,
  p_notes text default null,
  p_truck_id uuid default null,
  p_clearing_agent_id uuid default null,
  p_payer text default null,
  p_payment_method text default null,
  p_owner_email text default null
)
returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := pb_require_role(array['CARGO_OWNER', 'CLEARING_AGENT']);
  v_role text;
  v_shipment cargo_shipments;
  v_assignment uuid;
  v_driver uuid;
  v_data jsonb;
begin
  if coalesce(trim(p_origin), '') = '' or coalesce(trim(p_destination), '') = '' then
    raise exception 'ROUTE_REQUIRED';
  end if;

  select role into v_role from profiles where id = v_uid;

  -- Only a clearing agent requests a truck. A cargo owner may register goods,
  -- but only to send them to their clearing agent.
  if v_role = 'CARGO_OWNER' and (p_shipment_id is not null or p_clearing_agent_id is null) then
    raise exception 'AGENT_REQUESTS_TRUCK';
  end if;

  if p_shipment_id is null then
    if coalesce(trim(p_description), '') = '' then raise exception 'DESCRIPTION_REQUIRED'; end if;

    if v_role = 'CLEARING_AGENT' then
      p_clearing_agent_id := v_uid;
    elsif p_clearing_agent_id is not null and not exists (
      select 1 from profiles where id = p_clearing_agent_id and role = 'CLEARING_AGENT' and account_status = 'APPROVED'
    ) then
      raise exception 'RESOURCE_NOT_AUTHORIZED';
    end if;

    insert into cargo_shipments (
      owner_id, clearing_agent_id, description, cargo_type, weight_kg, container_number,
      consignee_name, consignee_contact, pickup_location_text, destination_city,
      pickup_lat, pickup_lng, destination_lat, destination_lng,
      expected_pickup_date, special_instructions, status)
    values (
      v_uid, p_clearing_agent_id, trim(p_description), p_cargo_type, p_weight_kg, nullif(trim(p_container_number), ''),
      nullif(trim(p_consignee_name), ''), nullif(trim(p_consignee_contact), ''), trim(p_origin), trim(p_destination),
      p_pickup_lat, p_pickup_lng, p_destination_lat, p_destination_lng,
      p_pickup_at::date, nullif(trim(p_notes), ''), 'SUBMITTED')
    returning * into v_shipment;
    perform pb_audit('SHIPMENT_CREATED', 'cargo_shipment', v_shipment.id, null, '{}'::jsonb);

    -- The owner asked an agent to clear the goods first: the agent requests
    -- the truck once clearance is done.
    if v_role = 'CARGO_OWNER' and p_clearing_agent_id is not null then
      perform pb_notify(p_clearing_agent_id, 'CARGO_SUBMITTED', 'New cargo to clear',
        format('%s: %s to %s', v_shipment.cargo_ref, trim(p_origin), trim(p_destination)),
        jsonb_build_object('shipment_id', v_shipment.id));
      return jsonb_build_object('shipment_id', v_shipment.id, 'assignment_id', null);
    end if;
  else
    select * into v_shipment from cargo_shipments where id = p_shipment_id for update;
    if v_shipment.id is null or not coalesce(v_uid in (v_shipment.owner_id, v_shipment.clearing_agent_id), false) then
      raise exception 'RESOURCE_NOT_AUTHORIZED';
    end if;
    if v_shipment.status not in ('DRAFT', 'SUBMITTED', 'CLEARANCE_IN_PROGRESS', 'READY_FOR_TRANSPORT', 'TRUCK_REQUESTED') then
      raise exception 'INVALID_STATUS_TRANSITION';
    end if;
  end if;

  if coalesce(p_capacity, 0) <= 0 then raise exception 'CAPACITY_REQUIRED'; end if;
  if exists (
    select 1 from shipment_assignments
    where shipment_id = v_shipment.id and status in ('REQUESTED', 'OFFERED', 'PENDING', 'OPEN')
  ) then
    raise exception 'REQUEST_ALREADY_OPEN';
  end if;

  if p_truck_id is not null then
    select d.id into v_driver
    from drivers d join trucks t on t.id = d.assigned_truck_id
    where t.id = p_truck_id and t.verification_status = 'VERIFIED' and d.verification_status = 'VERIFIED'
    limit 1;
    if v_driver is null or pb_driver_is_busy(v_driver) then raise exception 'TRUCK_UNAVAILABLE'; end if;
  end if;

  insert into shipment_assignments (
    shipment_id, requested_by, truck_type, required_capacity_tons, pickup_at, route_origin, route_destination,
    requirements_notes, truck_id, driver_id, status, pickup_lat, pickup_lng, destination_lat, destination_lng)
  values (
    v_shipment.id, v_uid, p_truck_type, p_capacity, p_pickup_at, trim(p_origin), trim(p_destination),
    nullif(trim(p_notes), ''), p_truck_id, v_driver,
    case when v_driver is null then 'REQUESTED' else 'OFFERED' end,
    coalesce(p_pickup_lat, v_shipment.pickup_lat), coalesce(p_pickup_lng, v_shipment.pickup_lng),
    coalesce(p_destination_lat, v_shipment.destination_lat), coalesce(p_destination_lng, v_shipment.destination_lng))
  returning id into v_assignment;

  update cargo_shipments set status = 'TRUCK_REQUESTED', updated_at = now() where id = v_shipment.id;
  if p_payer is not null or p_payment_method is not null then
    perform set_payment_terms(v_shipment.id, p_payer, p_payment_method);
  end if;
  if nullif(trim(p_owner_email), '') is not null then
    perform share_tracking(v_shipment.id, p_owner_email);
  end if;
  perform pb_audit('TRUCK_REQUESTED', 'shipment_assignment', v_assignment, null, '{}'::jsonb);

  v_data := jsonb_build_object('assignment_id', v_assignment);
  perform pb_notify(x.profile_id, 'TRUCK_REQUEST', 'New job: send your price',
    format('%s to %s', trim(p_origin), trim(p_destination)), v_data)
  from (
    select d.profile_id
    from drivers d join trucks t on t.id = d.assigned_truck_id
    where d.verification_status = 'VERIFIED' and t.verification_status = 'VERIFIED'
      and (d.id = v_driver
           or (v_driver is null and d.is_available and t.truck_type = p_truck_type and t.capacity_tons >= p_capacity))
    limit 200
  ) x;

  return jsonb_build_object('shipment_id', v_shipment.id, 'assignment_id', v_assignment);
end;
$$;

create or replace function public.cancel_transport_request(p_assignment_id uuid)
returns void
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := pb_require_role(array['CARGO_OWNER', 'CLEARING_AGENT']);
  a shipment_assignments;
  s cargo_shipments;
begin
  select * into a from shipment_assignments where id = p_assignment_id for update;
  select * into s from cargo_shipments where id = a.shipment_id;
  -- The clearing agent cancels. An owner can only cancel an old request of
  -- their own that never had an agent.
  if a.id is null
     or not (coalesce(v_uid = s.clearing_agent_id, false)
             or (v_uid = a.requested_by and (s.clearing_agent_id is null or s.clearing_agent_id = v_uid))) then
    raise exception 'RESOURCE_NOT_AUTHORIZED';
  end if;
  if a.status not in ('REQUESTED', 'OFFERED', 'PENDING', 'OPEN') then raise exception 'INVALID_STATUS_TRANSITION'; end if;

  update shipment_assignments set status = 'CANCELLED', updated_at = now() where id = a.id;
  update cargo_shipments set status = 'READY_FOR_TRANSPORT', updated_at = now()
    where id = a.shipment_id and status = 'TRUCK_REQUESTED';
  perform pb_notify(d.profile_id, 'REQUEST_CANCELLED', 'Job cancelled',
    format('%s to %s was cancelled by the customer.', a.route_origin, a.route_destination), '{}'::jsonb)
    from transport_quotes q join drivers d on d.id = q.driver_id
    where q.assignment_id = a.id and q.status = 'PENDING';
  update transport_quotes set status = 'REJECTED', updated_at = now() where assignment_id = a.id and status = 'PENDING';
  perform pb_audit('TRUCK_REQUEST_CANCELLED', 'shipment_assignment', a.id, null, '{}'::jsonb);
end;
$$;

-- Drivers see who pays and how before they send a price.
drop function if exists public.driver_open_jobs();
create or replace function public.driver_open_jobs()
returns table (
  assignment_id uuid, is_direct boolean, cargo_ref text, cargo_description text, cargo_type text, weight_kg numeric,
  truck_type text, required_capacity_tons numeric, pickup_at timestamptz, route_origin text, route_destination text,
  pickup_lat double precision, pickup_lng double precision, destination_lat double precision, destination_lng double precision,
  notes text, created_at timestamptz, quote_id uuid, quote_amount_ghs numeric, quote_note text, quote_status text,
  payer text, payment_method text)
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := pb_require_role(array['DRIVER']);
begin
  return query
    select a.id, a.driver_id is not null, s.cargo_ref::text, s.description::text, s.cargo_type::text, s.weight_kg::numeric,
           a.truck_type::text, a.required_capacity_tons::numeric, a.pickup_at::timestamptz,
           a.route_origin::text, a.route_destination::text,
           a.pickup_lat, a.pickup_lng, a.destination_lat, a.destination_lng,
           a.requirements_notes::text, a.created_at::timestamptz,
           q.id, q.amount_ghs, q.note, q.status,
           ct.payer, ct.payment_method
    from drivers d
    join trucks t on t.id = d.assigned_truck_id
    join shipment_assignments a
      on a.status in ('REQUESTED', 'OFFERED', 'PENDING', 'OPEN')
     and (a.driver_id = d.id
          or (a.driver_id is null and d.is_available and a.truck_type = t.truck_type
              and t.capacity_tons >= a.required_capacity_tons))
    join cargo_shipments s on s.id = a.shipment_id
    left join cargo_terms ct on ct.shipment_id = s.id
    left join transport_quotes q on q.assignment_id = a.id and q.driver_id = d.id
    where d.profile_id = v_uid
      and d.verification_status = 'VERIFIED' and t.verification_status = 'VERIFIED'
      and not pb_driver_is_busy(d.id)
      and coalesce(q.status, '') <> 'DECLINED'
    order by a.driver_id is not null desc, a.created_at desc
    limit 100;
end;
$$;

create or replace function public.submit_transport_quote(p_assignment_id uuid, p_amount_ghs numeric, p_note text default null)
returns uuid
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := pb_require_role(array['DRIVER']);
  d drivers;
  t trucks;
  a shipment_assignments;
  v_quote uuid;
begin
  if p_amount_ghs is null or p_amount_ghs <= 0 or p_amount_ghs > 1000000 then raise exception 'INVALID_AMOUNT'; end if;

  select * into d from drivers where profile_id = v_uid;
  if d.id is null or d.verification_status <> 'VERIFIED' then raise exception 'DRIVER_NOT_VERIFIED'; end if;
  select * into t from trucks where id = d.assigned_truck_id;
  if t.id is null then raise exception 'NO_TRUCK_LINKED'; end if;
  if t.verification_status <> 'VERIFIED' then raise exception 'TRUCK_NOT_VERIFIED'; end if;
  if pb_driver_is_busy(d.id) then raise exception 'DRIVER_BUSY'; end if;

  select * into a from shipment_assignments where id = p_assignment_id for update;
  if a.id is null or a.status not in ('REQUESTED', 'OFFERED', 'PENDING', 'OPEN')
     or (a.driver_id is not null and a.driver_id <> d.id) then
    raise exception 'REQUEST_NO_LONGER_AVAILABLE';
  end if;
  if a.driver_id is null and (a.truck_type <> t.truck_type or t.capacity_tons < a.required_capacity_tons) then
    raise exception 'TRUCK_DOES_NOT_MATCH_REQUEST';
  end if;

  insert into transport_quotes (assignment_id, driver_id, truck_id, amount_ghs, note, status)
  values (a.id, d.id, t.id, round(p_amount_ghs, 2), nullif(trim(p_note), ''), 'PENDING')
  on conflict (assignment_id, driver_id) do update
    set amount_ghs = excluded.amount_ghs, note = excluded.note, truck_id = excluded.truck_id,
        status = 'PENDING', updated_at = now()
  returning id into v_quote;

  perform pb_notify(u.id, 'QUOTE_RECEIVED', 'A driver sent a price',
    format('GHS %s for %s to %s', to_char(p_amount_ghs, 'FM999,999,990.00'), a.route_origin, a.route_destination),
    jsonb_build_object('assignment_id', a.id, 'shipment_id', a.shipment_id))
  from (
    select a.requested_by as id
    union
    select s.clearing_agent_id from cargo_shipments s where s.id = a.shipment_id
  ) u;
  return v_quote;
end;
$$;

create or replace function public.transport_quotes_for_me()
returns table (
  quote_id uuid, assignment_id uuid, amount_ghs numeric, note text, status text, created_at timestamptz,
  driver_name text, driver_phone text, completed_trips integer, rating numeric,
  registration_no text, truck_type text, capacity_tons numeric)
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := pb_require_role(array['CARGO_OWNER', 'CLEARING_AGENT']);
begin
  return query
    select q.id, q.assignment_id, q.amount_ghs, q.note, q.status, q.created_at,
           p.full_name::text,
           -- The phone number is shared once the job is agreed.
           case when q.status = 'ACCEPTED' then p.phone::text end,
           d.completed_trips::integer, d.rating::numeric,
           t.registration_no::text, t.truck_type::text, t.capacity_tons::numeric
    from transport_quotes q
    join shipment_assignments a on a.id = q.assignment_id
    join cargo_shipments s on s.id = a.shipment_id
    join drivers d on d.id = q.driver_id
    join profiles p on p.id = d.profile_id
    left join trucks t on t.id = q.truck_id
    where s.clearing_agent_id = v_uid
      and q.status in ('PENDING', 'ACCEPTED')
    order by q.amount_ghs;
end;
$$;

create or replace function public.reject_transport_quote(p_quote_id uuid)
returns void
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := pb_require_role(array['CLEARING_AGENT']);
  q transport_quotes;
  a shipment_assignments;
  s cargo_shipments;
begin
  select * into q from transport_quotes where id = p_quote_id for update;
  select * into a from shipment_assignments where id = q.assignment_id;
  select * into s from cargo_shipments where id = a.shipment_id;
  if q.id is null or s.clearing_agent_id is distinct from v_uid then
    raise exception 'RESOURCE_NOT_AUTHORIZED';
  end if;
  if q.status <> 'PENDING' then raise exception 'REQUEST_NO_LONGER_AVAILABLE'; end if;
  update transport_quotes set status = 'REJECTED', updated_at = now() where id = q.id;
  perform pb_notify(d.profile_id, 'QUOTE_REJECTED', 'Price not accepted',
    format('%s to %s. You can send a new price while the job is open.', a.route_origin, a.route_destination),
    jsonb_build_object('assignment_id', a.id))
  from drivers d where d.id = q.driver_id;
end;
$$;

-- Accepting a driver's price creates the trip, the payment to make and the QR code.
create or replace function public.accept_transport_quote(p_quote_id uuid)
returns uuid
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := pb_require_role(array['CLEARING_AGENT']);
  q transport_quotes;
  a shipment_assignments;
  s cargo_shipments;
  d drivers;
  t trucks;
  v_trip uuid;
  v_payment uuid;
  v_terms cargo_terms;
  v_owner uuid;
  v_payer uuid;
begin
  select * into q from transport_quotes where id = p_quote_id;
  -- Lock the request first so two people cannot accept at the same moment.
  select * into a from shipment_assignments where id = q.assignment_id for update;
  select * into s from cargo_shipments where id = a.shipment_id for update;
  if q.id is null or s.clearing_agent_id is distinct from v_uid then
    raise exception 'RESOURCE_NOT_AUTHORIZED';
  end if;
  select * into q from transport_quotes where id = p_quote_id for update;
  if q.status <> 'PENDING' or a.status not in ('REQUESTED', 'OFFERED', 'PENDING', 'OPEN') then
    raise exception 'REQUEST_NO_LONGER_AVAILABLE';
  end if;

  -- One payer per job, named before the price is accepted.
  select * into v_terms from cargo_terms where shipment_id = s.id;
  if v_terms.payer is null or v_terms.payment_method is null then raise exception 'PAYER_REQUIRED'; end if;
  v_owner := nullif(s.owner_id, s.clearing_agent_id);
  if v_terms.payer = 'OWNER' and v_terms.payment_method = 'MOMO' and v_owner is null then
    raise exception 'OWNER_NOT_LINKED';
  end if;
  v_payer := case when v_terms.payer = 'OWNER' then v_owner else s.clearing_agent_id end;

  select * into d from drivers where id = q.driver_id for update;
  select * into t from trucks where id = q.truck_id;
  if d.verification_status <> 'VERIFIED' or t.id is null or t.verification_status <> 'VERIFIED'
     or d.assigned_truck_id is distinct from t.id
     or not exists (select 1 from profiles where id = d.profile_id and account_status = 'APPROVED')
     or pb_driver_is_busy(d.id) then
    raise exception 'TRUCK_UNAVAILABLE';
  end if;

  insert into trip_assignments (
    assignment_id, shipment_id, driver_id, truck_id, clearing_agent_id, cargo_owner_id,
    pickup_location_text, pickup_lat, pickup_lng, destination_text, destination_lat, destination_lng,
    transport_fee_ghs, status, assigned_at)
  values (
    a.id, s.id, d.id, t.id, s.clearing_agent_id, s.owner_id,
    a.route_origin, a.pickup_lat, a.pickup_lng, a.route_destination, a.destination_lat, a.destination_lng,
    q.amount_ghs, 'DRIVER_ACCEPTED', now())
  returning id into v_trip;
  perform pb_trip_history(v_trip, null, 'DRIVER_ACCEPTED', format('Price agreed: GHS %s', to_char(q.amount_ghs, 'FM999,999,990.00')));

  update transport_quotes set status = 'ACCEPTED', updated_at = now() where id = q.id;
  update transport_quotes set status = 'REJECTED', updated_at = now()
    where assignment_id = a.id and id <> q.id and status = 'PENDING';
  update transport_quotes set status = 'WITHDRAWN', updated_at = now()
    where driver_id = d.id and id <> q.id and status = 'PENDING';
  update shipment_assignments
    set status = 'ACCEPTED', driver_id = d.id, truck_id = t.id, offered_fee_ghs = q.amount_ghs,
        responded_at = now(), updated_at = now()
    where id = a.id;
  update cargo_shipments set status = 'TRUCK_ASSIGNED', transport_fee_ghs = q.amount_ghs, updated_at = now() where id = s.id;

  select id into v_payment from payments where trip_id = v_trip limit 1;
  if v_payment is null then
    insert into payments (trip_id, shipment_id, payer_id, amount_ghs, status, payer_party, payment_method)
    values (v_trip, s.id, v_payer, q.amount_ghs, 'PENDING', v_terms.payer, v_terms.payment_method);
  else
    update payments set payer_id = v_payer, amount_ghs = q.amount_ghs, shipment_id = s.id,
      payer_party = v_terms.payer, payment_method = v_terms.payment_method
    where id = v_payment;
  end if;

  if not exists (select 1 from qr_tokens where trip_id = v_trip) then
    insert into qr_tokens (trip_id, token, expires_at, issued_by)
    values (v_trip, replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), now() + interval '30 days', v_uid);
  end if;

  perform pb_notify(d.profile_id, 'QUOTE_ACCEPTED', 'Your price was accepted',
    format('%s to %s for GHS %s. Open the trip to begin.', a.route_origin, a.route_destination,
           to_char(q.amount_ghs, 'FM999,999,990.00')),
    jsonb_build_object('trip_id', v_trip));
  if v_owner is not null then
    perform pb_notify(v_owner, 'TRIP_UPDATE', 'Driver and truck assigned to your cargo',
      format('%s with truck %s will carry %s from %s to %s.',
             (select coalesce(full_name, 'The driver') from profiles where id = d.profile_id), t.registration_no,
             s.cargo_ref, a.route_origin, a.route_destination),
      jsonb_build_object('trip_id', v_trip, 'shipment_id', s.id));
    if v_terms.payer = 'OWNER' then perform pb_notify_payment_due(v_trip); end if;
  end if;
  perform pb_audit('QUOTE_ACCEPTED', 'trip_assignment', v_trip, v_trip, jsonb_build_object('amount_ghs', q.amount_ghs));
  return v_trip;
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. During the trip
-- ---------------------------------------------------------------------------

-- Names and numbers of the people on a trip, for those people only. The
-- "customer" is the cargo owner, and is empty until tracking is shared.
create or replace function public.trip_people(p_trip_id uuid)
returns jsonb
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
begin
  if not pb_can_view_trip(p_trip_id) then raise exception 'RESOURCE_NOT_AUTHORIZED'; end if;
  return (
    select jsonb_build_object(
      'driver_name', dp.full_name, 'driver_phone', dp.phone,
      'truck_registration', tr.registration_no, 'truck_type', tr.truck_type, 'truck_capacity_tons', tr.capacity_tons,
      'customer_name', coalesce(op.company_name, op.full_name), 'customer_phone', op.phone,
      'agent_name', coalesce(ap.company_name, ap.full_name), 'agent_phone', ap.phone)
    from trip_assignments t
    join drivers d on d.id = t.driver_id
    join profiles dp on dp.id = d.profile_id
    join trucks tr on tr.id = t.truck_id
    left join profiles op on op.id = t.cargo_owner_id and op.id is distinct from t.clearing_agent_id
    left join profiles ap on ap.id = t.clearing_agent_id
    where t.id = p_trip_id
  );
end;
$$;

create or replace function public.confirm_trip_loading(p_trip_id uuid, p_complete boolean)
returns void
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := pb_require_role(array['CARGO_OWNER', 'CLEARING_AGENT']);
  t trip_assignments;
  v_new text := case when p_complete then 'LOADED' else 'LOADING' end;
begin
  select * into t from trip_assignments where id = p_trip_id for update;
  if t.id is null or not pb_is_trip_customer(p_trip_id) then raise exception 'RESOURCE_NOT_AUTHORIZED'; end if;
  -- The clearing agent hands the goods over at the port. An owner confirms only
  -- on an old trip that has no agent.
  if t.clearing_agent_id is not null and t.clearing_agent_id <> v_uid then raise exception 'AGENT_CONFIRMS_LOADING'; end if;
  if not ((p_complete and t.status in ('DRIVER_ARRIVED', 'LOADING')) or (not p_complete and t.status = 'DRIVER_ARRIVED')) then
    raise exception 'INVALID_STATUS_TRANSITION';
  end if;

  update trip_assignments set status = v_new, updated_at = now() where id = t.id;
  perform pb_trip_history(t.id, t.status, v_new, case when p_complete then 'Loading complete' else 'Loading started' end);
  update cargo_shipments set status = 'LOADING', updated_at = now() where id = t.shipment_id;
  perform pb_notify(d.profile_id, 'LOADING_CONFIRMED',
    case when p_complete then 'Loading complete: you can start the trip' else 'Loading has started' end,
    t.trip_ref, jsonb_build_object('trip_id', t.id))
  from drivers d where d.id = t.driver_id;
  perform pb_audit('TRIP_' || v_new, 'trip_assignment', t.id, t.id, '{}'::jsonb);
end;
$$;

-- Tells the owner and the agent each time the truck reaches a new stage. It runs
-- at the end of the change, and stays quiet if that change already told them.
create or replace function public.pb_trip_stage_notice()
returns trigger
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_title text;
begin
  v_title := case new.status
    when 'DRIVER_ARRIVED' then 'The truck is at the pickup point'
    when 'LOADED' then 'Your cargo is loaded'
    when 'IN_TRANSIT' then 'Your cargo is on the road'
    when 'ARRIVED_DESTINATION' then 'The truck has reached the destination'
  end;
  perform pb_notify(u.id, 'TRIP_UPDATE', v_title,
    format('%s: %s to %s', new.trip_ref, new.pickup_location_text, new.destination_text),
    jsonb_build_object('trip_id', new.id, 'stage', new.status))
  from (select new.cargo_owner_id as id union select new.clearing_agent_id) u
  where u.id is not null and u.id is distinct from auth.uid()
    and not exists (
      select 1 from notifications n
      where n.user_id = u.id and n.created_at >= now()
        and n.data ->> 'trip_id' = new.id::text
        and coalesce(n.data ->> 'stage', new.status) = new.status);
  return null;
end;
$$;

drop trigger if exists zz_pb_trip_stage_notice on public.trip_assignments;
create constraint trigger zz_pb_trip_stage_notice
  after update on public.trip_assignments
  deferrable initially deferred
  for each row
  when (new.status is distinct from old.status
        and new.status in ('DRIVER_ARRIVED', 'LOADED', 'IN_TRANSIT', 'ARRIVED_DESTINATION'))
  execute function public.pb_trip_stage_notice();

-- ---------------------------------------------------------------------------
-- 6. Permissions: signed-in users may call only the functions the app uses
-- ---------------------------------------------------------------------------

update public.roles set description = 'Consignee or importer who tracks their goods from origin to destination'
  where key = 'CARGO_OWNER';

do $$
declare
  f record;
begin
  for f in
    select p.oid::regprocedure as sig, p.proname
    from pg_proc p
    where p.pronamespace = 'public'::regnamespace
      and (p.proname like 'pb\_%' or p.proname in (
        'book_transport', 'driver_open_jobs', 'set_payment_terms', 'confirm_cash_received', 'share_tracking',
        'shipment_terms', 'send_cargo_to_agent'))
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    if f.proname not like 'pb\_%' or f.proname in ('pb_can_view_trip', 'pb_can_view_shipment') then
      execute format('grant execute on function %s to authenticated', f.sig);
    end if;
  end loop;
end;
$$;

notify pgrst, 'reload schema';

commit;
