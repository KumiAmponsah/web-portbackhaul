-- ============================================================================
-- PortBackhaul: cash commission, cancellations and refunds
--
-- 1. On a cash job the driver holds all the money, so the driver owes
--    PortBackhaul its commission. It is recorded here and is due a set number
--    of days after delivery. A driver who is late cannot send new prices.
-- 2. A job can be cancelled before loading. The refund goes to whoever paid.
--    After loading, only an administrator can cancel and decide the refund.
--
-- Run it once in the Supabase SQL Editor. It is safe to run again.
-- ============================================================================

begin;

-- ---------------------------------------------------------------------------
-- 1. Settings, tables and allowed values
-- ---------------------------------------------------------------------------

insert into public.platform_settings (key, value, description) values
  ('callout_fee_ghs', '0', 'Paid to the driver, out of the refund, when the agent cancels after the truck has reached the pickup point'),
  ('commission_due_days', '2', 'Days after delivery a driver has to pay the commission on a cash job')
on conflict (key) do nothing;

select public.pb_widen_check('public.trip_assignments', 'status', array['CANCELLED']);
select public.pb_widen_check('public.shipment_assignments', 'status', array['CANCELLED']);
select public.pb_widen_check('public.notifications', 'event_type', array[
  'TRIP_CANCELLED', 'REFUND_UPDATE', 'COMMISSION_DUE', 'COMMISSION_PAID']);

-- One row per cash job: what the driver owes PortBackhaul.
create table if not exists public.commission_dues (
  id uuid primary key default gen_random_uuid(),
  trip_id uuid not null unique references public.trip_assignments (id) on delete cascade,
  driver_profile_id uuid not null references public.profiles (id) on delete cascade,
  trip_amount_ghs numeric not null,
  rate_percent numeric not null,
  amount_ghs numeric not null check (amount_ghs >= 0),
  status text not null default 'OWED' check (status in ('OWED', 'PAID', 'WAIVED', 'VOID')),
  due_at timestamptz,               -- empty until the cargo is delivered
  settled_at timestamptz,
  settled_by uuid,
  reference text,
  note text,
  created_at timestamptz not null default now()
);
create index if not exists commission_dues_driver on public.commission_dues (driver_profile_id, status);

-- One row per attempt by a driver to pay what they owe through Paystack.
create table if not exists public.commission_payments (
  reference text primary key,
  driver_profile_id uuid not null references public.profiles (id) on delete cascade,
  due_ids uuid[] not null,
  amount_ghs numeric not null check (amount_ghs > 0),
  status text not null default 'PENDING' check (status in ('PENDING', 'SUCCESS', 'FAILED')),
  created_at timestamptz not null default now(),
  settled_at timestamptz
);
create index if not exists commission_payments_driver on public.commission_payments (driver_profile_id, created_at desc);

-- One row per cancelled job: who gets what back.
create table if not exists public.trip_cancellations (
  trip_id uuid primary key references public.trip_assignments (id) on delete cascade,
  cancelled_by uuid,
  cancelled_by_role text not null check (cancelled_by_role in ('AGENT', 'DRIVER', 'ADMIN')),
  stage text not null,
  reason text not null,
  payer_id uuid,
  payer_party text,
  method text not null check (method in ('MOMO', 'CASH')),
  paid_ghs numeric not null default 0,
  refund_ghs numeric not null default 0 check (refund_ghs >= 0),
  refunded_ghs numeric not null default 0 check (refunded_ghs >= 0),
  refund_status text not null default 'NONE'
    check (refund_status in ('NONE', 'PENDING', 'PROCESSING', 'FAILED', 'AWAITING_CASH', 'DONE')),
  refund_try integer not null default 0,
  refund_reference text,
  refund_note text,
  refunded_at timestamptz,
  driver_ghs numeric not null default 0 check (driver_ghs >= 0),
  driver_pay_status text not null default 'NONE' check (driver_pay_status in ('NONE', 'IN_REVIEW', 'DUE', 'PAID')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (refund_ghs + driver_ghs <= paid_ghs)
);

alter table public.commission_dues enable row level security;
alter table public.commission_payments enable row level security;
alter table public.trip_cancellations enable row level security;
revoke all on public.commission_dues, public.commission_payments, public.trip_cancellations from anon, authenticated;
grant select on public.commission_dues, public.trip_cancellations to authenticated;

drop policy if exists pb_commission_dues_read on public.commission_dues;
create policy pb_commission_dues_read on public.commission_dues for select to authenticated
  using (driver_profile_id = auth.uid() or public.has_admin_permission('ADMIN_VIEW'));
drop policy if exists pb_trip_cancellations_read on public.trip_cancellations;
create policy pb_trip_cancellations_read on public.trip_cancellations for select to authenticated
  using (public.pb_can_view_trip(trip_id));

create or replace function public.pb_setting_number(p_key text, p_default numeric)
returns numeric
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
declare
  v text;
begin
  select value #>> '{}' into v from platform_settings where key = p_key;
  if v ~ '^\s*\d+(\.\d+)?\s*$' then return v::numeric; end if;
  return p_default;
end;
$$;

create or replace function public.pb_money(p_amount numeric)
returns text language sql immutable
set search_path = public, pg_temp
as $$ select 'GHS ' || to_char(p_amount, 'FM999,999,990.00') $$;

create or replace function public.pb_require_admin(p_permission text)
returns uuid
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null or not coalesce(has_admin_permission(p_permission), false) then
    raise exception 'ADMIN_PERMISSION_REQUIRED';
  end if;
  return auth.uid();
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. What the driver owes on cash jobs
-- ---------------------------------------------------------------------------

-- Keeps the amount owed in step with the job. The driver owes once they confirm
-- the cash. A delivered cash job counts even if the driver never confirmed it,
-- so not confirming is not a way around the commission.
create or replace function public.pb_sync_commission_due(p_trip_id uuid)
returns void
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  t trip_assignments;
  p payments;
  v_driver uuid;
  v_rate numeric;
  v_amount numeric;
  v_done boolean;
  v_due timestamptz;
  v_row commission_dues;
begin
  select * into t from trip_assignments where id = p_trip_id;
  if t.id is null or t.status = 'CANCELLED' then return; end if;
  select * into p from payments where trip_id = t.id order by created_at desc limit 1;
  v_done := t.status in ('DELIVERY_CONFIRMED', 'COMPLETED');

  if p.payment_method is distinct from 'CASH' then
    update commission_dues set status = 'VOID', settled_at = now(), note = 'The job changed to mobile money'
      where trip_id = t.id and status = 'OWED';
    return;
  end if;
  if p.cash_received_at is null and not v_done then return; end if;

  select profile_id into v_driver from drivers where id = t.driver_id;
  v_rate := least(pb_setting_number('commission_percent', 10), 100);
  v_amount := round(p.amount_ghs * v_rate / 100, 2);
  if v_done then
    v_due := now() + make_interval(days => pb_setting_number('commission_due_days', 2)::integer);
  end if;

  insert into commission_dues (trip_id, driver_profile_id, trip_amount_ghs, rate_percent, amount_ghs, due_at)
  values (t.id, v_driver, p.amount_ghs, v_rate, v_amount, v_due)
  on conflict (trip_id) do update set
    status = 'OWED', settled_at = null, note = null, due_at = coalesce(commission_dues.due_at, excluded.due_at)
    where commission_dues.status = 'OWED' or commission_dues.note = 'The job changed to mobile money'
  returning * into v_row;

  if v_done and v_row.status = 'OWED' and v_row.amount_ghs > 0 and v_row.due_at = v_due then
    perform pb_notify(v_driver, 'COMMISSION_DUE', 'Commission to pay',
      format('%s was paid in cash. Pay PortBackhaul %s by %s to keep getting jobs.',
             t.trip_ref, pb_money(v_row.amount_ghs), to_char(v_due, 'DD Mon YYYY')),
      jsonb_build_object('trip_id', t.id));
  end if;
end;
$$;

create or replace function public.pb_commission_from_payment()
returns trigger
language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  perform pb_sync_commission_due(new.trip_id);
  return null;
end;
$$;

create or replace function public.pb_commission_from_trip()
returns trigger
language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  perform pb_sync_commission_due(new.id);
  return null;
end;
$$;

drop trigger if exists zz_pb_commission_payment on public.payments;
create trigger zz_pb_commission_payment
  after update on public.payments
  for each row
  when (new.trip_id is not null
        and (new.cash_received_at is distinct from old.cash_received_at
             or new.payment_method is distinct from old.payment_method))
  execute function public.pb_commission_from_payment();

drop trigger if exists zz_pb_commission_trip on public.trip_assignments;
create trigger zz_pb_commission_trip
  after update on public.trip_assignments
  for each row
  when (new.status is distinct from old.status and new.status in ('DELIVERY_CONFIRMED', 'COMPLETED'))
  execute function public.pb_commission_from_trip();

-- Cash jobs the driver confirmed before this update.
select public.pb_sync_commission_due(p.trip_id)
from public.payments p
where p.cash_received_at is not null and p.trip_id is not null
  and not exists (select 1 from public.commission_dues c where c.trip_id = p.trip_id);

-- A driver is stopped from pricing new jobs when commission is late, or when
-- cash for a cancelled job was not given back in the same number of days.
create or replace function public.pb_driver_owes_late(p_profile_id uuid)
returns boolean
language sql stable security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from commission_dues
    where driver_profile_id = p_profile_id and status = 'OWED' and amount_ghs > 0 and due_at < now()
  ) or exists (
    select 1
    from trip_cancellations c
    join trip_assignments t on t.id = c.trip_id
    join drivers d on d.id = t.driver_id
    where d.profile_id = p_profile_id and c.refund_status = 'AWAITING_CASH'
      and c.updated_at < now() - make_interval(days => pb_setting_number('commission_due_days', 2)::integer)
  );
$$;

create or replace function public.pb_block_late_driver()
returns trigger
language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  if pb_driver_owes_late((select profile_id from drivers where id = new.driver_id)) then
    raise exception 'COMMISSION_OVERDUE';
  end if;
  return new;
end;
$$;

drop trigger if exists zz_pb_block_late_driver on public.transport_quotes;
create trigger zz_pb_block_late_driver
  before insert or update on public.transport_quotes
  for each row when (new.status = 'PENDING')
  execute function public.pb_block_late_driver();

-- Everything the driver's screen needs.
create or replace function public.my_commission()
returns jsonb
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := pb_require_role(array['DRIVER']);
begin
  return jsonb_build_object(
    'blocked', pb_driver_owes_late(v_uid),
    'to_pay_ghs', (select coalesce(sum(amount_ghs), 0) from commission_dues
                   where driver_profile_id = v_uid and status = 'OWED' and due_at is not null),
    'later_ghs', (select coalesce(sum(amount_ghs), 0) from commission_dues
                  where driver_profile_id = v_uid and status = 'OWED' and due_at is null),
    'pay_by', (select min(due_at) from commission_dues
               where driver_profile_id = v_uid and status = 'OWED' and amount_ghs > 0),
    'pending_reference', (select reference from commission_payments
                          where driver_profile_id = v_uid and status = 'PENDING' and created_at > now() - interval '1 day'
                          order by created_at desc limit 1),
    'items', (select coalesce(jsonb_agg(jsonb_build_object(
                'trip_id', x.trip_id, 'trip_ref', x.trip_ref, 'trip_amount_ghs', x.trip_amount_ghs,
                'rate_percent', x.rate_percent, 'amount_ghs', x.amount_ghs, 'status', x.status,
                'due_at', x.due_at, 'settled_at', x.settled_at) order by x.created_at desc), '[]'::jsonb)
              from (select c.*, t.trip_ref from commission_dues c join trip_assignments t on t.id = c.trip_id
                    where c.driver_profile_id = v_uid order by c.created_at desc limit 100) x),
    'cash_to_return', (select coalesce(jsonb_agg(jsonb_build_object(
                'trip_id', t.id, 'trip_ref', t.trip_ref, 'amount_ghs', c.refund_ghs - c.refunded_ghs)), '[]'::jsonb)
              from trip_cancellations c join trip_assignments t on t.id = c.trip_id join drivers d on d.id = t.driver_id
              where d.profile_id = v_uid and c.refund_status = 'AWAITING_CASH'));
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Paying the commission through Paystack (called only by the server)
-- ---------------------------------------------------------------------------

create or replace function public.pb_start_commission_payment(p_driver uuid, p_reference text)
returns numeric
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_ids uuid[];
  v_amount numeric;
begin
  -- One attempt at a time, so the same commission is not paid twice.
  perform pg_advisory_xact_lock(hashtextextended('pb_commission:' || p_driver::text, 0));
  if exists (select 1 from commission_payments where driver_profile_id = p_driver and status = 'PENDING'
             and created_at > now() - interval '10 minutes') then
    raise exception 'PAYMENT_IN_PROGRESS';
  end if;
  select array_agg(id), sum(amount_ghs) into v_ids, v_amount from commission_dues
    where driver_profile_id = p_driver and status = 'OWED' and due_at is not null and amount_ghs > 0;
  if coalesce(v_amount, 0) <= 0 then raise exception 'NOTHING_TO_PAY'; end if;
  insert into commission_payments (reference, driver_profile_id, due_ids, amount_ghs)
  values (p_reference, p_driver, v_ids, v_amount);
  return v_amount;
end;
$$;

create or replace function public.pb_finish_commission_payment(p_reference text, p_success boolean, p_amount_pesewas bigint default null)
returns text
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  c commission_payments;
  v_n integer;
begin
  select * into c from commission_payments where reference = p_reference for update;
  if c.reference is null then raise exception 'RESOURCE_NOT_AUTHORIZED'; end if;
  if c.status = 'SUCCESS' then return 'SUCCESS'; end if;
  if not p_success then
    update commission_payments set status = 'FAILED', settled_at = now() where reference = c.reference;
    return 'FAILED';
  end if;
  if p_amount_pesewas is distinct from round(c.amount_ghs * 100)::bigint then raise exception 'INVALID_AMOUNT'; end if;

  update commission_payments set status = 'SUCCESS', settled_at = now() where reference = c.reference;
  update commission_dues set status = 'PAID', settled_at = now(), settled_by = c.driver_profile_id, reference = c.reference
    where id = any (c.due_ids) and status = 'OWED';
  get diagnostics v_n = row_count;
  perform pb_notify(c.driver_profile_id, 'COMMISSION_PAID', 'Commission paid',
    format('PortBackhaul received %s. Thank you.', pb_money(c.amount_ghs)), '{}'::jsonb);
  if v_n < cardinality(c.due_ids) then
    -- Some of it had already been settled another way: a person must look at it.
    perform pb_notify_admins('COMMISSION_PAID', 'Check a commission payment',
      format('%s: the driver may have paid part of this twice.', c.reference), '{}'::jsonb);
  end if;
  insert into audit_logs (actor_id, actor_role, action, entity_type, metadata)
  values (c.driver_profile_id, 'DRIVER', 'COMMISSION_PAID', 'commission_payment',
          jsonb_build_object('reference', c.reference, 'amount_ghs', c.amount_ghs, 'jobs', v_n));
  return 'SUCCESS';
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Cancelling a job
-- ---------------------------------------------------------------------------

-- What was really paid for a trip, and how.
create or replace function public.pb_trip_paid(p_trip_id uuid, out method text, out paid_ghs numeric)
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
declare
  p payments;
  v_txn numeric;
begin
  select * into p from payments where trip_id = p_trip_id order by created_at desc limit 1;
  method := coalesce(p.payment_method, 'MOMO');
  if method = 'CASH' then
    paid_ghs := case when p.cash_received_at is not null then p.amount_ghs else 0 end;
    return;
  end if;
  select amount_pesewas / 100.0 into v_txn from payment_transactions
    where trip_id = p_trip_id and status = 'SUCCESS' order by created_at desc limit 1;
  paid_ghs := round(coalesce(v_txn,
    case when p.status not in ('PENDING', 'FAILED', 'CANCELLED', 'REFUNDED') then p.amount_ghs end, 0), 2);
end;
$$;

-- The rules, in one place. Used for the preview and for the real thing.
create or replace function public.pb_cancel_terms(p_trip_id uuid, p_uid uuid, p_driver_absent boolean)
returns jsonb
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
declare
  t trip_assignments;
  v_side text;
  v_paid record;
  v_driver numeric := 0;
begin
  select * into t from trip_assignments where id = p_trip_id;
  if t.id is null then raise exception 'RESOURCE_NOT_AUTHORIZED'; end if;
  if p_uid = coalesce(t.clearing_agent_id, t.cargo_owner_id) then v_side := 'AGENT';
  elsif exists (select 1 from drivers where id = t.driver_id and profile_id = p_uid) then v_side := 'DRIVER';
  else raise exception 'RESOURCE_NOT_AUTHORIZED';
  end if;
  if t.status in ('LOADING', 'LOADED', 'IN_TRANSIT', 'ARRIVED_DESTINATION') then raise exception 'CANCEL_AFTER_LOADING'; end if;
  if t.status not in ('ASSIGNED', 'DRIVER_ACCEPTED', 'DRIVER_ARRIVED') then raise exception 'INVALID_STATUS_TRANSITION'; end if;

  select * into v_paid from pb_trip_paid(t.id);
  if v_side = 'AGENT' and t.status = 'DRIVER_ARRIVED' then
    v_driver := least(round(pb_setting_number('callout_fee_ghs', 0), 2), v_paid.paid_ghs);
  end if;
  return jsonb_build_object('side', v_side, 'stage', t.status, 'method', v_paid.method, 'paid_ghs', v_paid.paid_ghs,
    'driver_ghs', v_driver, 'refund_ghs', v_paid.paid_ghs - v_driver,
    -- The agent says the truck never came: hold the fee until an administrator checks.
    'in_review', v_driver > 0 and coalesce(p_driver_absent, false));
end;
$$;

create or replace function public.cancel_trip_preview(p_trip_id uuid)
returns jsonb
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
begin
  return pb_cancel_terms(p_trip_id, pb_require_role(array['CARGO_OWNER', 'CLEARING_AGENT', 'DRIVER']), false);
end;
$$;

-- Ends the trip and records who gets what. The callers check who may do it.
create or replace function public.pb_cancel_trip(
  p_trip_id uuid, p_side text, p_reason text, p_refund numeric, p_driver numeric, p_in_review boolean)
returns void
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  t trip_assignments;
  p payments;
  s cargo_shipments;
  v_paid record;
  v_text text;
begin
  if coalesce(trim(p_reason), '') = '' then raise exception 'REASON_REQUIRED'; end if;
  select * into t from trip_assignments where id = p_trip_id for update;
  select * into s from cargo_shipments where id = t.shipment_id for update;
  select * into p from payments where trip_id = t.id order by created_at desc limit 1 for update;

  if exists (select 1 from payment_transactions x where x.trip_id = t.id
             and x.status not in ('SUCCESS', 'FAILED', 'CANCELLED', 'REFUNDED') and x.created_at > now() - interval '30 minutes') then
    raise exception 'PAYMENT_IN_PROGRESS';
  end if;
  if pb_payout_started(t.id) then raise exception 'PAYOUT_STARTED'; end if;

  select * into v_paid from pb_trip_paid(t.id);
  if p_refund < 0 or p_driver < 0 or p_refund + p_driver > v_paid.paid_ghs then raise exception 'INVALID_AMOUNT'; end if;

  insert into trip_cancellations (trip_id, cancelled_by, cancelled_by_role, stage, reason, payer_id, payer_party, method,
    paid_ghs, refund_ghs, refund_status, driver_ghs, driver_pay_status)
  values (t.id, auth.uid(), p_side, t.status, left(trim(p_reason), 500), p.payer_id, p.payer_party, v_paid.method,
    v_paid.paid_ghs, p_refund,
    case when p_refund = 0 then 'NONE' when v_paid.method = 'CASH' then 'AWAITING_CASH' else 'PENDING' end,
    p_driver,
    -- In cash the driver simply keeps the fee.
    case when p_driver = 0 then 'NONE' when p_in_review then 'IN_REVIEW' when v_paid.method = 'CASH' then 'PAID' else 'DUE' end);

  update trip_assignments set status = 'CANCELLED', updated_at = now() where id = t.id;
  perform pb_trip_history(t.id, t.status, 'CANCELLED',
    format('Cancelled by the %s: %s', case p_side when 'AGENT' then 'clearing agent' when 'DRIVER' then 'driver' else 'administrator' end,
           left(trim(p_reason), 200)));
  update shipment_assignments set status = 'CANCELLED', updated_at = now() where id = t.assignment_id;
  update cargo_shipments set status = 'READY_FOR_TRANSPORT', updated_at = now() where id = s.id;
  update qr_tokens set revoked_at = now() where trip_id = t.id and revoked_at is null;
  delete from trip_delivery_codes where trip_id = t.id;
  -- If nothing is to be given back, no commission is owed on a job that did not happen.
  if p_refund = 0 then
    update commission_dues set status = 'VOID', settled_at = now(), note = 'Job cancelled' where trip_id = t.id and status = 'OWED';
  end if;

  v_text := format('%s: %s to %s. %s', t.trip_ref, t.pickup_location_text, t.destination_text, left(trim(p_reason), 200));
  perform pb_notify_customers(t.id, 'TRIP_CANCELLED', 'Job cancelled', v_text, jsonb_build_object('trip_id', t.id));
  perform pb_notify(d.profile_id, 'TRIP_CANCELLED', 'Job cancelled',
    v_text || case when p_refund > 0 and v_paid.method = 'CASH'
      then format(' Give %s back to the customer.', pb_money(p_refund)) else '' end,
    jsonb_build_object('trip_id', t.id))
  from drivers d where d.id = t.driver_id;
  if p_refund > 0 then
    perform pb_notify(coalesce(p.payer_id, t.clearing_agent_id), 'REFUND_UPDATE', 'Your refund',
      case when v_paid.method = 'CASH'
        then format('%s: the driver must give you back %s in cash. Confirm in the app when you have it.', t.trip_ref, pb_money(p_refund))
        else format('%s: %s will be refunded to you.', t.trip_ref, pb_money(p_refund)) end,
      jsonb_build_object('trip_id', t.id));
  end if;
  perform pb_notify_admins('TRIP_CANCELLED', 'Job cancelled', v_text, jsonb_build_object('trip_id', t.id));
  perform pb_audit('TRIP_CANCELLED', 'trip_assignment', t.id, t.id, jsonb_build_object(
    'by', p_side, 'stage', t.status, 'paid_ghs', v_paid.paid_ghs, 'refund_ghs', p_refund, 'driver_ghs', p_driver));
end;
$$;

-- Has any of this job's money been sent to the driver, or is it on the way?
create or replace function public.pb_payout_started(p_trip_id uuid)
returns boolean
language sql stable security definer
set search_path = public, pg_temp
as $$
  select exists (select 1 from payouts where trip_id = p_trip_id and status in ('PROCESSING', 'PAID', 'SUCCESS'))
    or exists (select 1 from payout_records r join payment_transactions x on x.id = r.transaction_id
               where x.trip_id = p_trip_id and (r.status in ('PROCESSING', 'PAID', 'SUCCESS') or r.provider_transfer_code is not null));
$$;

create or replace function public.cancel_trip(p_trip_id uuid, p_reason text, p_driver_absent boolean default false)
returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := pb_require_role(array['CARGO_OWNER', 'CLEARING_AGENT', 'DRIVER']);
  v jsonb;
begin
  perform 1 from trip_assignments where id = p_trip_id for update;
  v := pb_cancel_terms(p_trip_id, v_uid, p_driver_absent);
  perform pb_cancel_trip(p_trip_id, v ->> 'side', p_reason, (v ->> 'refund_ghs')::numeric,
    (v ->> 'driver_ghs')::numeric, (v ->> 'in_review')::boolean);
  return v;
end;
$$;

-- After loading there is no automatic refund: an administrator decides the amounts.
create or replace function public.admin_cancel_trip(p_trip_id uuid, p_refund_ghs numeric, p_driver_ghs numeric, p_reason text)
returns void
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := pb_require_admin('PAYMENT_MANAGE');
  v_status text;
begin
  select status into v_status from trip_assignments where id = p_trip_id for update;
  if v_status is null then raise exception 'RESOURCE_NOT_AUTHORIZED'; end if;
  if v_status in ('DELIVERY_CONFIRMED', 'COMPLETED', 'CANCELLED') then raise exception 'INVALID_STATUS_TRANSITION'; end if;
  perform pb_cancel_trip(p_trip_id, 'ADMIN', p_reason, round(coalesce(p_refund_ghs, 0), 2), round(coalesce(p_driver_ghs, 0), 2), false);
end;
$$;

-- Marks the refund finished and tells the payer. Commission goes with the refund.
create or replace function public.pb_refund_done(p_trip_id uuid, p_note text)
returns void
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  c trip_cancellations;
  t trip_assignments;
begin
  update trip_cancellations set refund_status = 'DONE', refunded_ghs = refund_ghs, refunded_at = now(),
    refund_note = p_note, updated_at = now() where trip_id = p_trip_id returning * into c;
  update commission_dues set status = 'VOID', settled_at = now(), note = 'Job cancelled'
    where trip_id = p_trip_id and status = 'OWED';
  select * into t from trip_assignments where id = p_trip_id;
  perform pb_notify(coalesce(c.payer_id, t.clearing_agent_id), 'REFUND_UPDATE', 'Refund complete',
    format('%s: %s was refunded to you%s.', t.trip_ref, pb_money(c.refund_ghs),
           case when c.method = 'CASH' then ' in cash' else '. Your network may take a few days to show it' end),
    jsonb_build_object('trip_id', t.id));
end;
$$;

-- The person who paid cash says they have it back.
create or replace function public.confirm_cash_refunded(p_trip_id uuid)
returns void
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := pb_require_role(array['CARGO_OWNER', 'CLEARING_AGENT']);
  c trip_cancellations;
  t trip_assignments;
begin
  select * into c from trip_cancellations where trip_id = p_trip_id for update;
  select * into t from trip_assignments where id = p_trip_id;
  if c.trip_id is null or v_uid is distinct from coalesce(c.payer_id, t.clearing_agent_id) then
    raise exception 'RESOURCE_NOT_AUTHORIZED';
  end if;
  if c.refund_status <> 'AWAITING_CASH' then raise exception 'INVALID_STATUS_TRANSITION'; end if;
  perform pb_refund_done(c.trip_id, 'Payer confirmed the cash');
  perform pb_notify(d.profile_id, 'REFUND_UPDATE', 'Cash returned', t.trip_ref || ': the customer confirmed they have the cash back.',
    jsonb_build_object('trip_id', t.id)) from drivers d where d.id = t.driver_id;
  perform pb_audit('CASH_REFUND_CONFIRMED', 'trip_assignment', t.id, t.id, jsonb_build_object('refund_ghs', c.refund_ghs));
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Mobile money refunds (called only by the server)
-- ---------------------------------------------------------------------------

-- Takes the refund so that only one sender can work on it. The reference is
-- fixed before Paystack is called, so asking twice can never refund twice.
create or replace function public.pb_claim_refund(p_trip_id uuid)
returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  c trip_cancellations;
  v_txn text;
begin
  select * into c from trip_cancellations where trip_id = p_trip_id for update;
  if c.trip_id is null or c.method <> 'MOMO' or c.refund_status not in ('PENDING', 'FAILED') then
    raise exception 'INVALID_STATUS_TRANSITION';
  end if;
  if pb_payout_started(c.trip_id) then raise exception 'PAYOUT_STARTED'; end if;
  select reference into v_txn from payment_transactions where trip_id = c.trip_id and status = 'SUCCESS' order by created_at desc limit 1;
  v_txn := coalesce(v_txn, (select provider_reference from payments where trip_id = c.trip_id order by created_at desc limit 1));
  if v_txn is null then raise exception 'REFUND_NO_REFERENCE'; end if;

  update trip_cancellations set refund_status = 'PROCESSING', refund_try = refund_try + 1, refund_note = null, updated_at = now(),
    refund_reference = 'pbrefund-' || c.trip_id || '-' || (refund_try + 1)
    where trip_id = c.trip_id returning * into c;
  return jsonb_build_object('transaction', v_txn, 'reference', c.refund_reference,
    'amount_pesewas', round((c.refund_ghs - c.refunded_ghs) * 100)::bigint);
end;
$$;

create or replace function public.pb_finish_refund(p_trip_id uuid, p_reference text, p_success boolean, p_note text)
returns void
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  c trip_cancellations;
begin
  select * into c from trip_cancellations where trip_id = p_trip_id for update;
  if c.refund_status <> 'PROCESSING' or c.refund_reference is distinct from p_reference then return; end if;
  if p_success then
    perform pb_refund_done(c.trip_id, 'Refunded by Paystack');
  else
    update trip_cancellations set refund_status = 'FAILED', refund_note = left(p_note, 300), updated_at = now() where trip_id = c.trip_id;
    perform pb_notify_admins('REFUND_UPDATE', 'A refund needs attention', left(coalesce(p_note, ''), 300), jsonb_build_object('trip_id', c.trip_id));
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Administrator screen
-- ---------------------------------------------------------------------------

create or replace function public.admin_commissions_and_refunds()
returns jsonb
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := pb_require_admin('ADMIN_VIEW');
begin
  return jsonb_build_object(
    'dues', (select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc), '[]'::jsonb) from (
      select c.id, c.trip_id, t.trip_ref, p.full_name as driver_name, p.phone as driver_phone, c.trip_amount_ghs, c.rate_percent,
             c.amount_ghs, c.status, c.due_at, c.settled_at, c.reference, c.note, c.created_at,
             c.status = 'OWED' and c.due_at < now() as overdue
      from commission_dues c join trip_assignments t on t.id = c.trip_id join profiles p on p.id = c.driver_profile_id
      order by c.created_at desc limit 500) x),
    'cancellations', (select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc), '[]'::jsonb) from (
      select c.trip_id, t.trip_ref, c.cancelled_by_role, c.stage, c.reason, c.payer_party, c.method, c.paid_ghs, c.refund_ghs,
             c.refund_status, c.refund_reference, c.refund_note, c.refunded_at, c.driver_ghs, c.driver_pay_status, c.created_at,
             coalesce(pp.company_name, pp.full_name) as payer_name, pp.phone as payer_phone,
             dp.full_name as driver_name, dp.phone as driver_phone
      from trip_cancellations c join trip_assignments t on t.id = c.trip_id
      left join profiles pp on pp.id = coalesce(c.payer_id, t.clearing_agent_id)
      left join drivers d on d.id = t.driver_id left join profiles dp on dp.id = d.profile_id
      order by c.created_at desc limit 500) x));
end;
$$;

create or replace function public.admin_settle_commission(p_due_id uuid, p_action text, p_note text)
returns void
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := pb_require_admin('PAYMENT_MANAGE');
  c commission_dues;
begin
  if p_action not in ('PAID', 'WAIVED') then raise exception 'INVALID_ACTION'; end if;
  if coalesce(trim(p_note), '') = '' then raise exception 'REASON_REQUIRED'; end if;
  update commission_dues set status = p_action, settled_at = now(), settled_by = v_uid, note = left(trim(p_note), 300)
    where id = p_due_id and status = 'OWED' returning * into c;
  if c.id is null then raise exception 'INVALID_STATUS_TRANSITION'; end if;
  perform pb_notify(c.driver_profile_id, 'COMMISSION_PAID',
    case p_action when 'PAID' then 'Commission received' else 'Commission cancelled' end,
    format('%s for %s is settled.', pb_money(c.amount_ghs), (select trip_ref from trip_assignments where id = c.trip_id)),
    jsonb_build_object('trip_id', c.trip_id));
  perform pb_audit('COMMISSION_' || p_action, 'commission_due', c.id, c.trip_id, jsonb_build_object('note', p_note, 'amount_ghs', c.amount_ghs));
end;
$$;

-- REFUND_DONE: the refund was made another way (Paystack dashboard, or cash).
-- DRIVER_PAID: the driver has been sent the call-out fee.
-- DRIVER_CAME / DRIVER_ABSENT: decides a call-out fee the agent disputed.
create or replace function public.admin_settle_cancellation(p_trip_id uuid, p_action text, p_note text)
returns void
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := pb_require_admin('PAYMENT_MANAGE');
  c trip_cancellations;
begin
  if coalesce(trim(p_note), '') = '' then raise exception 'REASON_REQUIRED'; end if;
  select * into c from trip_cancellations where trip_id = p_trip_id for update;
  if c.trip_id is null then raise exception 'RESOURCE_NOT_AUTHORIZED'; end if;

  if p_action = 'REFUND_DONE' and c.refund_status in ('PENDING', 'FAILED', 'AWAITING_CASH') then
    perform pb_refund_done(c.trip_id, left(trim(p_note), 300));
  elsif p_action = 'DRIVER_PAID' and c.driver_pay_status = 'DUE' then
    update trip_cancellations set driver_pay_status = 'PAID', updated_at = now() where trip_id = c.trip_id;
  elsif p_action = 'DRIVER_CAME' and c.driver_pay_status = 'IN_REVIEW' then
    update trip_cancellations set driver_pay_status = case when c.method = 'CASH' then 'PAID' else 'DUE' end, updated_at = now()
      where trip_id = c.trip_id;
  elsif p_action = 'DRIVER_ABSENT' and c.driver_pay_status = 'IN_REVIEW' then
    if c.refund_status = 'PROCESSING' then raise exception 'REFUND_IN_PROGRESS'; end if;
    update trip_cancellations set driver_pay_status = 'NONE', driver_ghs = 0, refund_ghs = refund_ghs + c.driver_ghs,
      refund_status = case when c.method = 'CASH' then 'AWAITING_CASH' else 'PENDING' end, updated_at = now()
      where trip_id = c.trip_id;
  else
    raise exception 'INVALID_STATUS_TRANSITION';
  end if;
  perform pb_audit('CANCELLATION_' || p_action, 'trip_assignment', c.trip_id, c.trip_id, jsonb_build_object('note', p_note));
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. Keeping money and cancelled jobs apart
-- ---------------------------------------------------------------------------

-- Cancelled jobs no longer count, so the same cargo can be booked and paid again.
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
      and not exists (select 1 from trip_assignments t where t.id = p.trip_id and t.status = 'CANCELLED')
  ) then
    raise exception 'ALREADY_PAID';
  end if;
  if exists (
    select 1 from payment_transactions x
    where (x.shipment_id = p_shipment_id
           or x.trip_id in (select id from trip_assignments where shipment_id = p_shipment_id))
      and not exists (select 1 from trip_assignments t where t.id = x.trip_id and t.status = 'CANCELLED')
      and (x.status = 'SUCCESS'
           or (x.status not in ('FAILED', 'CANCELLED', 'REFUNDED') and x.created_at > now() - interval '30 minutes'))
  ) then
    raise exception 'PAYMENT_IN_PROGRESS';
  end if;
end;
$$;

-- Nobody can start paying for a cancelled job. If a payment that was already
-- on its way still arrives, it is added to what must be refunded.
create or replace function public.pb_guard_cancelled_payment()
returns trigger
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_ghs numeric;
begin
  if tg_op = 'INSERT' then
    if exists (select 1 from trip_assignments where id = new.trip_id and status = 'CANCELLED') then
      raise exception 'TRIP_CANCELLED';
    end if;
    return new;
  end if;
  v_ghs := round(new.amount_pesewas / 100.0, 2);
  update trip_cancellations set method = 'MOMO', paid_ghs = v_ghs, refund_ghs = v_ghs, refund_status = 'PENDING',
    payer_id = coalesce(payer_id, new.payer_id), updated_at = now()
    where trip_id = new.trip_id and paid_ghs = 0;
  if found then
    perform pb_notify_admins('REFUND_UPDATE', 'A cancelled job was paid late',
      format('%s arrived after the job was cancelled and must be refunded.', pb_money(v_ghs)), jsonb_build_object('trip_id', new.trip_id));
  end if;
  return new;
end;
$$;

drop trigger if exists zz_pb_no_payment_when_cancelled on public.payment_transactions;
create trigger zz_pb_no_payment_when_cancelled
  before insert on public.payment_transactions
  for each row when (new.trip_id is not null)
  execute function public.pb_guard_cancelled_payment();
drop trigger if exists zz_pb_late_payment on public.payment_transactions;
create trigger zz_pb_late_payment
  after update on public.payment_transactions
  for each row when (new.trip_id is not null and new.status = 'SUCCESS' and old.status is distinct from 'SUCCESS')
  execute function public.pb_guard_cancelled_payment();

-- The driver's full share can never be sent for a cancelled job.
create or replace function public.pb_no_payout_when_cancelled()
returns trigger
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_trip uuid;
begin
  if tg_table_name = 'payouts' then v_trip := new.trip_id;
  else select trip_id into v_trip from payment_transactions where id = new.transaction_id;
  end if;
  if exists (select 1 from trip_assignments where id = v_trip and status = 'CANCELLED') then
    raise exception 'TRIP_CANCELLED';
  end if;
  return new;
end;
$$;

do $$
declare
  v_table text;
begin
  foreach v_table in array array['payouts', 'payout_records'] loop
    execute format('drop trigger if exists zz_pb_no_payout_when_cancelled on public.%I', v_table);
    execute format('create trigger zz_pb_no_payout_when_cancelled before insert or update on public.%I
      for each row when (new.status in (''REQUESTED'', ''PROCESSING'', ''PAID'', ''SUCCESS''))
      execute function public.pb_no_payout_when_cancelled()', v_table);
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- 8. Permissions: signed-in users may call only the functions the app uses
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
        'my_commission', 'cancel_trip_preview', 'cancel_trip', 'confirm_cash_refunded', 'admin_cancel_trip',
        'admin_commissions_and_refunds', 'admin_settle_commission', 'admin_settle_cancellation'))
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    if f.proname not like 'pb\_%' or f.proname in ('pb_can_view_trip', 'pb_can_view_shipment') then
      execute format('grant execute on function %s to authenticated', f.sig);
    end if;
    if f.proname in ('pb_start_commission_payment', 'pb_finish_commission_payment', 'pb_claim_refund', 'pb_finish_refund')
       and exists (select 1 from pg_roles where rolname = 'service_role') then
      execute format('grant execute on function %s to service_role', f.sig);
    end if;
  end loop;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant select on public.commission_payments, public.commission_dues, public.trip_cancellations to service_role;
  end if;
end;
$$;

notify pgrst, 'reload schema';

commit;
