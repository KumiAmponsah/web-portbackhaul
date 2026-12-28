-- ============================================================================
-- PortBackhaul: the driver's share is recorded when a mobile money job is delivered
--
-- Since the delivery code moved to its own table, confirming delivery no longer
-- went through confirm_delivery(), which used to record the platform fee and the
-- driver's payout. This puts that back, for paid mobile money jobs only: on a
-- cash job the driver already has the money.
--
-- It records what is owed. It does not send any money.
-- Run it once in the Supabase SQL Editor. It is safe to run again.
-- ============================================================================

begin;

create or replace function public.pb_record_driver_payout(p_trip_id uuid)
returns void
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  t trip_assignments;
  p payments;
  v_paid record;
  v_driver uuid;
  v_rate numeric;
  v_fee numeric;
begin
  -- Locked, so a payment and a delivery at the same moment give one payout.
  select * into t from trip_assignments where id = p_trip_id for update;
  if t.id is null or t.status not in ('DELIVERY_CONFIRMED', 'COMPLETED') then return; end if;
  if exists (select 1 from payouts where trip_id = t.id) or pb_payout_started(t.id) then return; end if;
  select * into v_paid from pb_trip_paid(t.id);
  if v_paid.method <> 'MOMO' or v_paid.paid_ghs <= 0 then return; end if;

  select * into p from payments where trip_id = t.id order by created_at desc limit 1;
  if p.id is null or p.status = 'REFUNDED' then return; end if;
  select profile_id into v_driver from drivers where id = t.driver_id;
  v_rate := least(pb_setting_number('commission_percent', 10), 100);
  v_fee := round(p.amount_ghs * v_rate / 100, 2);

  insert into payouts (payment_id, trip_id, recipient_id, amount_ghs, status)
  values (p.id, t.id, v_driver, p.amount_ghs - v_fee, 'PENDING');
  insert into platform_fees (payment_id, trip_id, commission_percent, fee_amount_ghs, driver_earnings_ghs)
  values (p.id, t.id, v_rate, v_fee, p.amount_ghs - v_fee);
  update payments set status = 'RELEASE_REQUESTED', updated_at = now() where id = p.id and status in ('PAID', 'HELD');
end;
$$;

-- Used on trips, and on payments in case the money arrives after delivery.
create or replace function public.pb_driver_payout_trigger()
returns trigger
language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  if tg_table_name = 'trip_assignments' then
    perform pb_record_driver_payout(new.id);
  else
    perform pb_record_driver_payout(new.trip_id);
  end if;
  return null;
end;
$$;

drop trigger if exists zz_pb_driver_payout on public.trip_assignments;
create trigger zz_pb_driver_payout
  after update on public.trip_assignments
  for each row
  when (new.status is distinct from old.status and new.status in ('DELIVERY_CONFIRMED', 'COMPLETED'))
  execute function public.pb_driver_payout_trigger();
drop trigger if exists zz_pb_driver_payout on public.payments;
create trigger zz_pb_driver_payout
  after update on public.payments
  for each row
  when (new.trip_id is not null and new.status is distinct from old.status and new.status in ('PAID', 'HELD'))
  execute function public.pb_driver_payout_trigger();

-- One payout and one fee per job, and never a payout for a cash job. The old
-- confirm_delivery() adds its own rows, so extra ones are left out quietly.
create or replace function public.pb_one_payout_per_trip()
returns trigger
language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  if exists (select 1 from payments where trip_id = new.trip_id and payment_method = 'CASH') then return null; end if;
  if tg_table_name = 'payouts' then
    if exists (select 1 from payouts where trip_id = new.trip_id and status not in ('FAILED', 'CANCELLED')) then return null; end if;
  elsif exists (select 1 from platform_fees where trip_id = new.trip_id) then
    return null;
  end if;
  return new;
end;
$$;

drop trigger if exists aa_pb_one_payout_per_trip on public.payouts;
create trigger aa_pb_one_payout_per_trip
  before insert on public.payouts
  for each row when (new.trip_id is not null) execute function public.pb_one_payout_per_trip();
drop trigger if exists aa_pb_one_payout_per_trip on public.platform_fees;
create trigger aa_pb_one_payout_per_trip
  before insert on public.platform_fees
  for each row when (new.trip_id is not null) execute function public.pb_one_payout_per_trip();

-- An approved payout also counts as started, so the job can't be refunded too.
create or replace function public.pb_payout_started(p_trip_id uuid)
returns boolean
language sql stable security definer
set search_path = public, pg_temp
as $$
  select exists (select 1 from payouts where trip_id = p_trip_id and status in ('APPROVED', 'PROCESSING', 'PAID'))
    or exists (select 1 from payout_records r join payment_transactions x on x.id = r.transaction_id
               where x.trip_id = p_trip_id and (r.status in ('PROCESSING', 'PAID') or r.provider_transfer_code is not null));
$$;
drop trigger if exists zz_pb_no_payout_when_cancelled on public.payouts;
create trigger zz_pb_no_payout_when_cancelled
  before insert or update on public.payouts
  for each row when (new.status in ('REQUESTED', 'APPROVED', 'PROCESSING', 'PAID'))
  execute function public.pb_no_payout_when_cancelled();

-- Mobile money jobs already delivered without a payout.
select public.pb_record_driver_payout(t.id)
from public.trip_assignments t
where t.status in ('DELIVERY_CONFIRMED', 'COMPLETED')
  and not exists (select 1 from public.payouts o where o.trip_id = t.id);

do $$
declare
  f record;
begin
  for f in
    select p.oid::regprocedure as sig from pg_proc p
    where p.pronamespace = 'public'::regnamespace
      and p.proname in ('pb_record_driver_payout', 'pb_driver_payout_trigger', 'pb_one_payout_per_trip', 'pb_payout_started')
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
  end loop;
end;
$$;

commit;

-- What to expect: payouts waiting to be sent, and how many administrators can manage payments.
select
  (select count(*) from public.payouts where status in ('PENDING', 'REQUESTED')) as payouts_waiting,
  (select count(*) from public.admin_permissions ap join public.profiles p on p.id = ap.admin_user_id
   where ap.permission = 'PAYMENT_MANAGE' and p.role = 'ADMIN' and p.account_status = 'APPROVED') as admins_who_can_manage_payments;
