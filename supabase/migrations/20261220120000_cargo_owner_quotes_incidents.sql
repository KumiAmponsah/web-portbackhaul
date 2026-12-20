-- ============================================================================
-- PortBackhaul: cargo owner accounts, driver-set transport prices,
-- truck problem reports, truck registration and loading confirmation.
--
-- HOW TO RUN: Supabase dashboard > SQL Editor > paste this whole file > Run.
--
-- It runs in one transaction: if any statement fails, nothing is changed.
-- It only ADDS things (tables, nullable columns, functions, policies). It does
-- not delete data, and does not replace any of your existing functions, so the
-- currently deployed site and other apps in this project keep working.
-- It is safe to run more than once.
-- ============================================================================

begin;

-- ---------------------------------------------------------------------------
-- 1. Allow the new role and statuses wherever a CHECK constraint lists values
-- ---------------------------------------------------------------------------

create or replace function public.pb_widen_check(p_table regclass, p_column text, p_values text[])
returns void
language plpgsql
set search_path = public, pg_temp
as $$
declare
  c record;
  v_expr text;
  v_missing boolean;
begin
  for c in
    select con.conname, pg_get_expr(con.conbin, con.conrelid) as expr
    from pg_constraint con
    join pg_attribute att
      on att.attrelid = con.conrelid and att.attname = p_column
    where con.conrelid = p_table
      and con.contype = 'c'
      and con.conkey = array[att.attnum]
  loop
    v_expr := c.expr;
    -- A value counts as allowed when it appears as a whole word in the rule.
    select bool_or(v_expr !~ ('(^|[^A-Z_])' || v || '([^A-Z_]|$)')) into v_missing from unnest(p_values) v;
    if v_missing then
      execute format('alter table %s drop constraint %I', p_table, c.conname);
      execute format(
        'alter table %s add constraint %I check ((%s) or %I = any (%L::text[]))',
        p_table, c.conname, v_expr, p_column, p_values
      );
    end if;
  end loop;
end;
$$;

select public.pb_widen_check('public.roles', 'key', array['CARGO_OWNER']);
select public.pb_widen_check('public.profiles', 'role', array['CARGO_OWNER']);
select public.pb_widen_check('public.verification_requirements', 'role', array['CARGO_OWNER']);
select public.pb_widen_check('public.user_verification_requests', 'role', array['CARGO_OWNER']);
select public.pb_widen_check('public.shipment_assignments', 'status',
  array['REQUESTED', 'OFFERED', 'ACCEPTED', 'DECLINED', 'CANCELLED']);
select public.pb_widen_check('public.trucks', 'verification_status', array['SUBMITTED', 'VERIFIED', 'REJECTED']);
select public.pb_widen_check('public.notifications', 'event_type', array[
  'CARGO_SUBMITTED', 'TRUCK_REQUEST', 'QUOTE_RECEIVED', 'QUOTE_ACCEPTED', 'QUOTE_REJECTED',
  'REQUEST_CANCELLED', 'REQUEST_DECLINED', 'LOADING_CONFIRMED', 'DELIVERY_CONFIRMED',
  'TRUCK_PROBLEM', 'TRUCK_PROBLEM_UPDATE', 'TRUCK_SUBMITTED', 'TRUCK_REVIEWED']);

insert into public.roles (key, label, description, requires_verification)
select 'CARGO_OWNER', 'Cargo Owner', 'Consignee or importer who books trucks for their own goods', true
where not exists (select 1 from public.roles where key = 'CARGO_OWNER');

insert into public.verification_requirements
  (role, document_type, label, is_required, requires_number, requires_expiry, sort_order)
select v.role, v.document_type, v.label, v.is_required, v.requires_number, v.requires_expiry, v.sort_order
from (values
  ('CARGO_OWNER', 'NATIONAL_ID', 'Ghana Card / National ID', true, true, true, 1),
  ('CARGO_OWNER', 'BUSINESS_REGISTRATION', 'Business Registration Certificate (if a company)', false, true, false, 2)
) as v(role, document_type, label, is_required, requires_number, requires_expiry, sort_order)
where not exists (
  select 1 from public.verification_requirements r
  where r.role = v.role and r.document_type = v.document_type
);

-- ---------------------------------------------------------------------------
-- 2. New columns and tables
-- ---------------------------------------------------------------------------

alter table public.cargo_shipments
  add column if not exists pickup_lat double precision,
  add column if not exists pickup_lng double precision,
  add column if not exists destination_lat double precision,
  add column if not exists destination_lng double precision;

alter table public.shipment_assignments
  add column if not exists pickup_lat double precision,
  add column if not exists pickup_lng double precision,
  add column if not exists destination_lat double precision,
  add column if not exists destination_lng double precision;

-- The price a driver charges for a job.
create table if not exists public.transport_quotes (
  id uuid primary key default gen_random_uuid(),
  assignment_id uuid not null references public.shipment_assignments(id) on delete cascade,
  driver_id uuid not null references public.drivers(id) on delete cascade,
  truck_id uuid references public.trucks(id) on delete set null,
  amount_ghs numeric(12,2),
  note text,
  status text not null default 'PENDING'
    check (status in ('PENDING', 'ACCEPTED', 'REJECTED', 'WITHDRAWN', 'DECLINED')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (assignment_id, driver_id),
  check (status = 'DECLINED' or (amount_ghs is not null and amount_ghs > 0 and amount_ghs <= 1000000))
);
create index if not exists transport_quotes_driver_idx on public.transport_quotes (driver_id, status);

-- Problems the driver reports during a trip (breakdown, detour, accident...).
create table if not exists public.trip_incidents (
  id uuid primary key default gen_random_uuid(),
  trip_id uuid not null references public.trip_assignments(id) on delete cascade,
  reported_by uuid not null references public.profiles(id),
  category text not null check (category in (
    'BREAKDOWN', 'TYRE', 'ACCIDENT', 'FUEL', 'ROAD_BLOCKED', 'CHECKPOINT',
    'ROUTE_CHANGE', 'CARGO_ISSUE', 'SECURITY', 'DRIVER_UNWELL', 'OTHER')),
  description text not null,
  can_continue boolean not null default false,
  location_text text,
  latitude double precision,
  longitude double precision,
  status text not null default 'OPEN' check (status in ('OPEN', 'ACKNOWLEDGED', 'RESOLVED')),
  update_note text,
  updated_by uuid references public.profiles(id),
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists trip_incidents_trip_idx on public.trip_incidents (trip_id, created_at desc);

-- Delivery codes for trips the existing issue_delivery_otp() does not cover.
-- No policies on purpose: only the functions below can read it.
create table if not exists public.trip_delivery_codes (
  trip_id uuid primary key references public.trip_assignments(id) on delete cascade,
  code text not null,
  attempts integer not null default 0,
  issued_by uuid not null,
  issued_at timestamptz not null default now()
);

alter table public.transport_quotes enable row level security;
alter table public.trip_incidents enable row level security;
alter table public.trip_delivery_codes enable row level security;
revoke all on public.transport_quotes, public.trip_incidents, public.trip_delivery_codes from anon, authenticated;
grant select on public.trip_incidents to authenticated;

-- ---------------------------------------------------------------------------
-- 3. Internal helpers (not callable from the browser)
-- ---------------------------------------------------------------------------

create or replace function public.pb_require_role(p_roles text[])
returns uuid
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
declare
  v_role text;
  v_status text;
begin
  select role, account_status into v_role, v_status from profiles where id = auth.uid();
  if v_role is null then raise exception 'ROLE_NOT_AUTHORIZED'; end if;
  if v_status <> 'APPROVED' then raise exception 'ACCOUNT_%', v_status; end if;
  if not (v_role = any (p_roles)) then raise exception 'ROLE_NOT_AUTHORIZED'; end if;
  return auth.uid();
end;
$$;

create or replace function public.pb_notify(
  p_user uuid, p_event text, p_title text, p_body text, p_data jsonb default '{}'::jsonb)
returns void
language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  if p_user is null then return; end if;
  insert into notifications (user_id, event_type, title, body, data)
  values (p_user, p_event, p_title, p_body, coalesce(p_data, '{}'::jsonb));
end;
$$;

create or replace function public.pb_notify_admins(p_event text, p_title text, p_body text, p_data jsonb)
returns void
language sql security definer
set search_path = public, pg_temp
as $$
  select public.pb_notify(p.id, p_event, p_title, p_body, p_data)
  from public.profiles p
  where p.role = 'ADMIN' and p.account_status = 'APPROVED';
$$;

create or replace function public.pb_audit(
  p_action text, p_entity_type text, p_entity_id uuid, p_trip_id uuid, p_metadata jsonb)
returns void
language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  insert into audit_logs (actor_id, actor_role, action, entity_type, entity_id, trip_id, metadata)
  select auth.uid(), (select role from profiles where id = auth.uid()),
         p_action, p_entity_type, p_entity_id, p_trip_id, coalesce(p_metadata, '{}'::jsonb);
end;
$$;

-- Adds a timeline row unless a trigger in this database already added it.
create or replace function public.pb_trip_history(p_trip_id uuid, p_old text, p_new text, p_note text)
returns void
language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  if exists (select 1 from trip_status_history where trip_id = p_trip_id and new_status = p_new) then return; end if;
  insert into trip_status_history (trip_id, previous_status, new_status, note, changed_by)
  values (p_trip_id, p_old, p_new, p_note, auth.uid());
end;
$$;

-- True when the caller is the paying side of a trip (cargo owner, clearing
-- agent, or whoever requested the truck).
create or replace function public.pb_is_trip_customer(p_trip_id uuid)
returns boolean
language sql stable security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from trip_assignments t
    left join shipment_assignments a on a.id = t.assignment_id
    where t.id = p_trip_id
      and auth.uid() in (t.cargo_owner_id, t.clearing_agent_id, a.requested_by)
  );
$$;

create or replace function public.pb_driver_is_busy(p_driver_id uuid)
returns boolean
language sql stable security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from trip_assignments
    where driver_id = p_driver_id
      and status in ('ASSIGNED', 'DRIVER_ACCEPTED', 'DRIVER_ARRIVED', 'LOADING', 'LOADED', 'IN_TRANSIT', 'ARRIVED_DESTINATION')
  );
$$;

-- Everyone on the customer side of a trip, without duplicates.
create or replace function public.pb_notify_customers(p_trip_id uuid, p_event text, p_title text, p_body text, p_data jsonb)
returns void
language sql security definer
set search_path = public, pg_temp
as $$
  select public.pb_notify(u.id, p_event, p_title, p_body, p_data)
  from (
    select distinct x.id
    from public.trip_assignments t
    left join public.shipment_assignments a on a.id = t.assignment_id
    cross join lateral (values (t.cargo_owner_id), (t.clearing_agent_id), (a.requested_by)) as x(id)
    where t.id = p_trip_id and x.id is not null
  ) u;
$$;

-- ---------------------------------------------------------------------------
-- 4. Who can see what (used by row level security)
-- ---------------------------------------------------------------------------

create or replace function public.pb_can_view_trip(p_trip_id uuid)
returns boolean
language sql stable security definer
set search_path = public, pg_temp
as $$
  select exists (select 1 from profiles where id = auth.uid() and account_status = 'APPROVED')
     and (
       public.is_admin()
       or public.pb_is_trip_customer(p_trip_id)
       or exists (
         select 1 from trip_assignments t join drivers d on d.id = t.driver_id
         where t.id = p_trip_id and d.profile_id = auth.uid()
       )
     );
$$;

create or replace function public.pb_can_view_shipment(p_shipment_id uuid)
returns boolean
language sql stable security definer
set search_path = public, pg_temp
as $$
  select exists (select 1 from profiles where id = auth.uid() and account_status = 'APPROVED')
     and (
       public.is_admin()
       or exists (
         select 1 from cargo_shipments s
         where s.id = p_shipment_id and auth.uid() in (s.owner_id, s.clearing_agent_id)
       )
       or exists (
         select 1 from trip_assignments t join drivers d on d.id = t.driver_id
         where t.shipment_id = p_shipment_id and d.profile_id = auth.uid()
       )
     );
$$;

drop policy if exists pb_view_shipments on public.cargo_shipments;
create policy pb_view_shipments on public.cargo_shipments
  for select to authenticated using (public.pb_can_view_shipment(id));

drop policy if exists pb_view_assignments on public.shipment_assignments;
create policy pb_view_assignments on public.shipment_assignments
  for select to authenticated using (requested_by = auth.uid() or public.pb_can_view_shipment(shipment_id));

drop policy if exists pb_view_trips on public.trip_assignments;
create policy pb_view_trips on public.trip_assignments
  for select to authenticated using (public.pb_can_view_trip(id));

drop policy if exists pb_view_trip_history on public.trip_status_history;
create policy pb_view_trip_history on public.trip_status_history
  for select to authenticated using (public.pb_can_view_trip(trip_id));

drop policy if exists pb_view_trip_locations on public.trip_locations;
create policy pb_view_trip_locations on public.trip_locations
  for select to authenticated using (public.pb_can_view_trip(trip_id));

drop policy if exists pb_view_payments on public.payments;
create policy pb_view_payments on public.payments
  for select to authenticated using (payer_id = auth.uid() or (trip_id is not null and public.pb_can_view_trip(trip_id)));

drop policy if exists pb_view_incidents on public.trip_incidents;
create policy pb_view_incidents on public.trip_incidents
  for select to authenticated using (public.pb_can_view_trip(trip_id));

drop policy if exists pb_raise_dispute on public.disputes;
create policy pb_raise_dispute on public.disputes
  for insert to authenticated with check (
    raised_by = auth.uid()
    and (trip_id is not null or shipment_id is not null)
    and (trip_id is null or public.pb_can_view_trip(trip_id))
    and (shipment_id is null or public.pb_can_view_shipment(shipment_id))
  );

drop policy if exists pb_view_own_disputes on public.disputes;
create policy pb_view_own_disputes on public.disputes
  for select to authenticated using (raised_by = auth.uid());

-- ---------------------------------------------------------------------------
-- 5. Cargo owner sign-up
--    Runs after your existing sign-up trigger (triggers fire alphabetically)
--    and only touches people who registered as CARGO_OWNER.
-- ---------------------------------------------------------------------------

create or replace function public.pb_cargo_owner_signup()
returns trigger
language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  insert into profiles (id, email, full_name, phone, company_name, role, account_status)
  values (
    new.id, new.email,
    new.raw_user_meta_data ->> 'full_name',
    new.raw_user_meta_data ->> 'phone',
    new.raw_user_meta_data ->> 'company_name',
    'CARGO_OWNER', 'PENDING')
  on conflict (id) do update
    set role = 'CARGO_OWNER', account_status = 'PENDING'
    where profiles.role is distinct from 'CARGO_OWNER';
  return new;
end;
$$;

drop trigger if exists zz_pb_cargo_owner_signup on auth.users;
create trigger zz_pb_cargo_owner_signup
  after insert on auth.users
  for each row
  when (new.raw_user_meta_data ->> 'role' = 'CARGO_OWNER')
  execute function public.pb_cargo_owner_signup();

-- ---------------------------------------------------------------------------
-- 6. Booking transport (cargo owner or clearing agent). No price is set here:
--    drivers send their own price.
-- ---------------------------------------------------------------------------

create or replace function public.list_clearing_agents()
returns table (profile_id uuid, company_name text, office_location text)
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
begin
  perform pb_require_role(array['CARGO_OWNER']);
  return query
    select c.profile_id, c.company_name::text, c.office_location::text
    from clearing_agents c
    join profiles p on p.id = c.profile_id
    where c.is_accepting_work and p.role = 'CLEARING_AGENT' and p.account_status = 'APPROVED'
    order by c.company_name;
end;
$$;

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
  p_clearing_agent_id uuid default null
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
  if a.id is null or not coalesce(v_uid in (a.requested_by, s.owner_id, s.clearing_agent_id), false) then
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

-- ---------------------------------------------------------------------------
-- 7. Driver side: truck, jobs, price
-- ---------------------------------------------------------------------------

create or replace function public.register_my_truck(
  p_registration_no text, p_truck_type text, p_capacity_tons numeric,
  p_make_model text default null, p_trailer_info text default null)
returns uuid
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := pb_require_role(array['DRIVER']);
  v_reg text := upper(regexp_replace(trim(coalesce(p_registration_no, '')), '\s+', ' ', 'g'));
  d drivers;
  t trucks;
  v_truck uuid;
begin
  if length(v_reg) < 4 then raise exception 'REGISTRATION_REQUIRED'; end if;
  if coalesce(p_capacity_tons, 0) <= 0 or p_capacity_tons > 200 then raise exception 'CAPACITY_REQUIRED'; end if;

  select * into d from drivers where profile_id = v_uid for update;
  if d.id is null then
    insert into drivers (profile_id) values (v_uid) returning * into d;
    -- An approved, verified account means the driver has already been checked.
    if (select verification_status from profiles where id = v_uid) = 'VERIFIED' then
      update drivers set verification_status = 'VERIFIED' where id = d.id returning * into d;
    end if;
  end if;
  if pb_driver_is_busy(d.id) then raise exception 'DRIVER_BUSY'; end if;
  if exists (select 1 from trucks x where upper(x.registration_no) = v_reg and x.id is distinct from d.assigned_truck_id) then
    raise exception 'TRUCK_ALREADY_REGISTERED';
  end if;

  select * into t from trucks where id = d.assigned_truck_id for update;
  if t.id is not null and t.owner_id <> v_uid then raise exception 'TRUCK_MANAGED_BY_OWNER'; end if;

  if t.id is null then
    insert into trucks (owner_id, registration_no, truck_type, capacity_tons, make_model, trailer_info, verification_status, is_available)
    values (v_uid, v_reg, p_truck_type, p_capacity_tons, nullif(trim(p_make_model), ''), nullif(trim(p_trailer_info), ''), 'SUBMITTED', true)
    returning id into v_truck;
    update drivers set assigned_truck_id = v_truck, updated_at = now() where id = d.id;
  else
    v_truck := t.id;
    update trucks set
      registration_no = v_reg, truck_type = p_truck_type, capacity_tons = p_capacity_tons,
      make_model = nullif(trim(p_make_model), ''), trailer_info = nullif(trim(p_trailer_info), ''),
      -- Changing what was checked means it has to be checked again.
      verification_status = case
        when t.verification_status = 'VERIFIED' and upper(t.registration_no) = v_reg
             and t.truck_type = p_truck_type and t.capacity_tons = p_capacity_tons then 'VERIFIED'
        else 'SUBMITTED' end,
      updated_at = now()
    where id = t.id;
  end if;

  if (select verification_status from trucks where id = v_truck) = 'SUBMITTED' then
    perform pb_notify_admins('TRUCK_SUBMITTED', 'Truck waiting for approval', v_reg, jsonb_build_object('truck_id', v_truck));
  end if;
  perform pb_audit('TRUCK_REGISTERED', 'truck', v_truck, null, jsonb_build_object('registration_no', v_reg));
  return v_truck;
end;
$$;

create or replace function public.my_truck()
returns table (
  id uuid, registration_no text, truck_type text, capacity_tons numeric,
  make_model text, trailer_info text, verification_status text, is_mine boolean)
language sql stable security definer
set search_path = public, pg_temp
as $$
  select t.id, t.registration_no::text, t.truck_type::text, t.capacity_tons::numeric,
         t.make_model::text, t.trailer_info::text, t.verification_status::text, t.owner_id = auth.uid()
  from drivers d join trucks t on t.id = d.assigned_truck_id
  where d.profile_id = auth.uid();
$$;

create or replace function public.admin_review_truck(p_truck_id uuid, p_decision text, p_reason text default null)
returns void
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  t trucks;
begin
  perform pb_require_role(array['ADMIN']);
  if not has_admin_permission('DOCUMENT_REVIEW') then raise exception 'ADMIN_PERMISSION_REQUIRED'; end if;
  if p_decision not in ('VERIFIED', 'REJECTED') then raise exception 'INVALID_ACTION'; end if;
  if p_decision = 'REJECTED' and coalesce(trim(p_reason), '') = '' then raise exception 'REASON_REQUIRED'; end if;

  update trucks set verification_status = p_decision, updated_at = now() where id = p_truck_id returning * into t;
  if t.id is null then raise exception 'RESOURCE_NOT_AUTHORIZED'; end if;

  perform pb_notify(u.id, 'TRUCK_REVIEWED',
    case when p_decision = 'VERIFIED' then 'Truck approved' else 'Truck not approved' end,
    t.registration_no || coalesce(': ' || nullif(trim(p_reason), ''), ''), jsonb_build_object('truck_id', t.id))
  from (
    select t.owner_id as id
    union
    select d.profile_id from drivers d where d.assigned_truck_id = t.id
  ) u;
  perform pb_audit('TRUCK_' || p_decision, 'truck', t.id, null, jsonb_build_object('reason', p_reason));
end;
$$;

create or replace function public.driver_open_jobs()
returns table (
  assignment_id uuid, is_direct boolean, cargo_ref text, cargo_description text, cargo_type text, weight_kg numeric,
  truck_type text, required_capacity_tons numeric, pickup_at timestamptz, route_origin text, route_destination text,
  pickup_lat double precision, pickup_lng double precision, destination_lat double precision, destination_lng double precision,
  notes text, created_at timestamptz, quote_id uuid, quote_amount_ghs numeric, quote_note text, quote_status text)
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
           q.id, q.amount_ghs, q.note, q.status
    from drivers d
    join trucks t on t.id = d.assigned_truck_id
    join shipment_assignments a
      on a.status in ('REQUESTED', 'OFFERED', 'PENDING', 'OPEN')
     and (a.driver_id = d.id
          or (a.driver_id is null and d.is_available and a.truck_type = t.truck_type
              and t.capacity_tons >= a.required_capacity_tons))
    join cargo_shipments s on s.id = a.shipment_id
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
    select s.owner_id from cargo_shipments s where s.id = a.shipment_id
  ) u;
  return v_quote;
end;
$$;

create or replace function public.withdraw_transport_quote(p_quote_id uuid)
returns void
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := pb_require_role(array['DRIVER']);
begin
  update transport_quotes q set status = 'WITHDRAWN', updated_at = now()
  from drivers d
  where q.id = p_quote_id and d.id = q.driver_id and d.profile_id = v_uid and q.status = 'PENDING';
  if not found then raise exception 'REQUEST_NO_LONGER_AVAILABLE'; end if;
end;
$$;

create or replace function public.decline_transport_job(p_assignment_id uuid, p_reason text default null)
returns void
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := pb_require_role(array['DRIVER']);
  d drivers;
  a shipment_assignments;
begin
  select * into d from drivers where profile_id = v_uid;
  select * into a from shipment_assignments where id = p_assignment_id for update;
  if d.id is null or a.id is null or a.status not in ('REQUESTED', 'OFFERED', 'PENDING', 'OPEN')
     or (a.driver_id is not null and a.driver_id <> d.id) then
    raise exception 'REQUEST_NO_LONGER_AVAILABLE';
  end if;

  insert into transport_quotes (assignment_id, driver_id, truck_id, status, note)
  values (a.id, d.id, d.assigned_truck_id, 'DECLINED', nullif(trim(p_reason), ''))
  on conflict (assignment_id, driver_id) do update set status = 'DECLINED', note = excluded.note, updated_at = now();

  -- The customer picked this truck and the driver said no: offer it to everyone.
  if a.driver_id = d.id then
    update shipment_assignments
      set status = 'REQUESTED', driver_id = null, truck_id = null, decline_reason = nullif(trim(p_reason), ''), updated_at = now()
      where id = a.id;
    perform pb_notify(a.requested_by, 'REQUEST_DECLINED', 'Driver declined your request',
      'Your request is now open to other drivers with a matching truck.',
      jsonb_build_object('assignment_id', a.id, 'shipment_id', a.shipment_id));
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 8. Customer side: compare prices and accept one
-- ---------------------------------------------------------------------------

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
    where v_uid in (a.requested_by, s.owner_id, s.clearing_agent_id)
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
  v_uid uuid := pb_require_role(array['CARGO_OWNER', 'CLEARING_AGENT']);
  q transport_quotes;
  a shipment_assignments;
  s cargo_shipments;
begin
  select * into q from transport_quotes where id = p_quote_id for update;
  select * into a from shipment_assignments where id = q.assignment_id;
  select * into s from cargo_shipments where id = a.shipment_id;
  if q.id is null or not coalesce(v_uid in (a.requested_by, s.owner_id, s.clearing_agent_id), false) then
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
  v_uid uuid := pb_require_role(array['CARGO_OWNER', 'CLEARING_AGENT']);
  q transport_quotes;
  a shipment_assignments;
  s cargo_shipments;
  d drivers;
  t trucks;
  v_trip uuid;
  v_payment uuid;
begin
  select * into q from transport_quotes where id = p_quote_id;
  -- Lock the request first so two people cannot accept at the same moment.
  select * into a from shipment_assignments where id = q.assignment_id for update;
  select * into s from cargo_shipments where id = a.shipment_id for update;
  if q.id is null or not coalesce(v_uid in (a.requested_by, s.owner_id, s.clearing_agent_id), false) then
    raise exception 'RESOURCE_NOT_AUTHORIZED';
  end if;
  select * into q from transport_quotes where id = p_quote_id for update;
  if q.status <> 'PENDING' or a.status not in ('REQUESTED', 'OFFERED', 'PENDING', 'OPEN') then
    raise exception 'REQUEST_NO_LONGER_AVAILABLE';
  end if;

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

  -- Whoever accepts the price is the one who pays it.
  select id into v_payment from payments where trip_id = v_trip limit 1;
  if v_payment is null then
    insert into payments (trip_id, shipment_id, payer_id, amount_ghs, status)
    values (v_trip, s.id, v_uid, q.amount_ghs, 'PENDING');
  else
    update payments set payer_id = v_uid, amount_ghs = q.amount_ghs, shipment_id = s.id where id = v_payment;
  end if;

  if not exists (select 1 from qr_tokens where trip_id = v_trip) then
    insert into qr_tokens (trip_id, token, expires_at, issued_by)
    values (v_trip, replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), now() + interval '30 days', v_uid);
  end if;

  perform pb_notify(d.profile_id, 'QUOTE_ACCEPTED', 'Your price was accepted',
    format('%s to %s for GHS %s. Open the trip to begin.', a.route_origin, a.route_destination,
           to_char(q.amount_ghs, 'FM999,999,990.00')),
    jsonb_build_object('trip_id', v_trip));
  perform pb_audit('QUOTE_ACCEPTED', 'trip_assignment', v_trip, v_trip, jsonb_build_object('amount_ghs', q.amount_ghs));
  return v_trip;
end;
$$;

-- ---------------------------------------------------------------------------
-- 9. During the trip
-- ---------------------------------------------------------------------------

-- Names and numbers of the people on a trip, for those people only.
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
    left join profiles op on op.id = t.cargo_owner_id
    left join profiles ap on ap.id = t.clearing_agent_id and ap.id <> t.cargo_owner_id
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

create or replace function public.report_trip_incident(
  p_trip_id uuid, p_category text, p_description text, p_can_continue boolean default false,
  p_location_text text default null, p_lat double precision default null, p_lng double precision default null)
returns uuid
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := pb_require_role(array['DRIVER']);
  t trip_assignments;
  v_id uuid;
  v_body text;
begin
  select ta.* into t from trip_assignments ta join drivers d on d.id = ta.driver_id
    where ta.id = p_trip_id and d.profile_id = v_uid;
  if t.id is null then raise exception 'RESOURCE_NOT_AUTHORIZED'; end if;
  if t.status in ('DELIVERY_CONFIRMED', 'COMPLETED', 'CANCELLED') then raise exception 'TRIP_NOT_ACTIVE'; end if;
  if coalesce(trim(p_description), '') = '' then raise exception 'DESCRIPTION_REQUIRED'; end if;

  -- Use the last tracked position when the phone did not supply one.
  if p_lat is null or p_lng is null then
    select l.latitude, l.longitude into p_lat, p_lng
    from trip_locations l where l.trip_id = t.id order by l.recorded_at desc limit 1;
  end if;

  insert into trip_incidents (trip_id, reported_by, category, description, can_continue, location_text, latitude, longitude)
  values (t.id, v_uid, p_category, left(trim(p_description), 2000), coalesce(p_can_continue, false),
          nullif(trim(p_location_text), ''), p_lat, p_lng)
  returning id into v_id;

  v_body := format('%s: %s. %s', t.trip_ref, left(trim(p_description), 200),
    case when coalesce(p_can_continue, false) then 'The truck can continue.' else 'The truck has stopped.' end);
  perform pb_notify_customers(t.id, 'TRUCK_PROBLEM', 'Truck problem reported', v_body, jsonb_build_object('trip_id', t.id, 'incident_id', v_id));
  perform pb_notify_admins('TRUCK_PROBLEM', 'Truck problem reported', v_body, jsonb_build_object('trip_id', t.id, 'incident_id', v_id));
  perform pb_audit('TRIP_INCIDENT_REPORTED', 'trip_incident', v_id, t.id, jsonb_build_object('category', p_category));
  return v_id;
end;
$$;

create or replace function public.update_trip_incident(p_incident_id uuid, p_status text, p_note text default null)
returns void
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := pb_require_role(array['DRIVER', 'CARGO_OWNER', 'CLEARING_AGENT', 'ADMIN']);
  i trip_incidents;
  v_role text;
  v_driver uuid;
  v_title text;
begin
  select * into i from trip_incidents where id = p_incident_id for update;
  if i.id is null or not pb_can_view_trip(i.trip_id) then raise exception 'RESOURCE_NOT_AUTHORIZED'; end if;
  select role into v_role from profiles where id = v_uid;
  if i.status = 'RESOLVED' or p_status not in ('ACKNOWLEDGED', 'RESOLVED')
     or (p_status = 'ACKNOWLEDGED' and (v_role = 'DRIVER' or i.status <> 'OPEN')) then
    raise exception 'INVALID_STATUS_TRANSITION';
  end if;

  update trip_incidents set
    status = p_status, update_note = coalesce(nullif(trim(p_note), ''), update_note), updated_by = v_uid,
    resolved_at = case when p_status = 'RESOLVED' then now() end, updated_at = now()
  where id = i.id;

  v_title := case when p_status = 'RESOLVED' then 'Truck problem resolved' else 'Your report has been seen' end;
  if v_role = 'DRIVER' then
    perform pb_notify_customers(i.trip_id, 'TRUCK_PROBLEM_UPDATE', v_title,
      coalesce(nullif(trim(p_note), ''), 'The driver has continued the trip.'), jsonb_build_object('trip_id', i.trip_id));
  else
    select d.profile_id into v_driver from trip_assignments t join drivers d on d.id = t.driver_id where t.id = i.trip_id;
    perform pb_notify(v_driver, 'TRUCK_PROBLEM_UPDATE', v_title, nullif(trim(p_note), ''), jsonb_build_object('trip_id', i.trip_id));
  end if;
  perform pb_audit('TRIP_INCIDENT_' || p_status, 'trip_incident', i.id, i.trip_id, '{}'::jsonb);
end;
$$;

-- ---------------------------------------------------------------------------
-- 10. Delivery code. Uses your existing functions when they allow the caller,
--     and a separate code when they refuse because of the new role.
-- ---------------------------------------------------------------------------

create or replace function public.issue_trip_delivery_code(p_trip_id uuid)
returns text
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := pb_require_role(array['CARGO_OWNER', 'CLEARING_AGENT']);
  t trip_assignments;
  v_code text;
begin
  select * into t from trip_assignments where id = p_trip_id for update;
  if t.id is null or not pb_is_trip_customer(p_trip_id) then raise exception 'RESOURCE_NOT_AUTHORIZED'; end if;
  if t.status <> 'ARRIVED_DESTINATION' then raise exception 'INVALID_STATUS_TRANSITION'; end if;

  begin
    v_code := issue_delivery_otp(p_trip_id);
    delete from trip_delivery_codes where trip_id = p_trip_id;
    return v_code;
  exception when others then
    if sqlerrm not like '%NOT_AUTHORIZED%' then raise; end if;
  end;

  v_code := lpad(((('x' || substr(md5(gen_random_uuid()::text), 1, 8))::bit(32)::bigint) % 1000000)::text, 6, '0');
  insert into trip_delivery_codes (trip_id, code, issued_by) values (p_trip_id, v_code, v_uid)
  on conflict (trip_id) do update set code = excluded.code, attempts = 0, issued_by = excluded.issued_by, issued_at = now();
  perform pb_audit('DELIVERY_CODE_ISSUED', 'trip_assignment', t.id, t.id, '{}'::jsonb);
  return v_code;
end;
$$;

-- Returns {"ok": true} or {"ok": false, "error": CODE}. A wrong code is returned,
-- not raised, so that the attempt counter is saved.
create or replace function public.confirm_trip_delivery(
  p_trip_id uuid, p_code text, p_receiver_name text, p_evidence text[] default '{}', p_notes text default null)
returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := pb_require_role(array['DRIVER']);
  t trip_assignments;
  c trip_delivery_codes;
  v_before integer;
begin
  select ta.* into t from trip_assignments ta join drivers d on d.id = ta.driver_id
    where ta.id = p_trip_id and d.profile_id = v_uid for update of ta;
  if t.id is null then raise exception 'RESOURCE_NOT_AUTHORIZED'; end if;
  if t.status <> 'ARRIVED_DESTINATION' then raise exception 'INVALID_STATUS_TRANSITION'; end if;
  if coalesce(trim(p_receiver_name), '') = '' then raise exception 'RECEIVER_NAME_REQUIRED'; end if;

  select * into c from trip_delivery_codes where trip_id = t.id for update;
  if c.trip_id is null then
    perform confirm_delivery(
      p_trip_id => p_trip_id, p_otp => p_code, p_receiver_name => p_receiver_name,
      p_evidence => coalesce(p_evidence, '{}'), p_notes => p_notes);
    return jsonb_build_object('ok', true);
  end if;

  if c.attempts >= 5 then return jsonb_build_object('ok', false, 'error', 'OTP_LOCKED'); end if;
  if c.code <> trim(coalesce(p_code, '')) then
    update trip_delivery_codes set attempts = attempts + 1 where trip_id = t.id;
    return jsonb_build_object('ok', false, 'error', 'OTP_INVALID');
  end if;

  select completed_trips into v_before from drivers where id = t.driver_id;
  insert into delivery_confirmations (trip_id, confirmed_by, receiver_name, evidence_paths, notes, otp_verified)
  values (t.id, v_uid, trim(p_receiver_name), coalesce(p_evidence, '{}'), nullif(trim(p_notes), ''), true);
  update trip_assignments set status = 'DELIVERY_CONFIRMED', completed_at = now(), updated_at = now() where id = t.id;
  perform pb_trip_history(t.id, t.status, 'DELIVERY_CONFIRMED', 'Received by ' || trim(p_receiver_name));
  update cargo_shipments set status = 'DELIVERED', updated_at = now() where id = t.shipment_id;
  update drivers set completed_trips = coalesce(completed_trips, 0) + 1
    where id = t.driver_id and completed_trips is not distinct from v_before;
  update qr_tokens set revoked_at = now() where trip_id = t.id and revoked_at is null;
  delete from trip_delivery_codes where trip_id = t.id;

  perform pb_notify_customers(t.id, 'DELIVERY_CONFIRMED', 'Cargo delivered',
    format('%s was received by %s.', t.trip_ref, trim(p_receiver_name)), jsonb_build_object('trip_id', t.id));
  perform pb_notify_admins('DELIVERY_CONFIRMED', 'Cargo delivered', t.trip_ref, jsonb_build_object('trip_id', t.id));
  perform pb_audit('DELIVERY_CONFIRMED', 'trip_assignment', t.id, t.id, '{}'::jsonb);
  return jsonb_build_object('ok', true);
end;
$$;

-- ---------------------------------------------------------------------------
-- 11. Permissions: signed-in users may call only the functions the app uses
-- ---------------------------------------------------------------------------

do $$
declare
  f record;
begin
  for f in
    select p.oid::regprocedure as sig, p.proname
    from pg_proc p
    where p.pronamespace = 'public'::regnamespace
      and (p.proname like 'pb\_%' or p.proname in (
        'list_clearing_agents', 'book_transport', 'cancel_transport_request', 'register_my_truck', 'my_truck',
        'admin_review_truck', 'driver_open_jobs', 'submit_transport_quote', 'withdraw_transport_quote',
        'decline_transport_job', 'transport_quotes_for_me', 'reject_transport_quote', 'accept_transport_quote',
        'trip_people', 'confirm_trip_loading', 'report_trip_incident', 'update_trip_incident',
        'issue_trip_delivery_code', 'confirm_trip_delivery'))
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
