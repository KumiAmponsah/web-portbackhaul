-- ============================================================================
-- PortBackhaul: pay the driver automatically after delivery
--
-- When a paid mobile money job is delivered, the server sends the driver's
-- share by Paystack transfer. Commission the driver owes from cash jobs is
-- taken out first. The same way is used for a call-out fee.
-- The database decides who is paid, how much, and that it happens once.
--
-- Run it once in the Supabase SQL Editor. It is safe to run again.
-- ============================================================================

begin;

select public.pb_widen_check('public.notifications', 'event_type', array['DRIVER_PAID']);

-- One row per attempt to send money to a driver.
create table if not exists public.driver_transfers (
  reference text primary key,
  trip_id uuid not null references public.trip_assignments (id) on delete cascade,
  driver_profile_id uuid not null references public.profiles (id) on delete cascade,
  kind text not null check (kind in ('FARE', 'CALLOUT')),
  payout_record_id uuid,
  recipient_code text,
  gross_ghs numeric not null check (gross_ghs > 0),
  deducted_ghs numeric not null default 0 check (deducted_ghs >= 0),
  amount_ghs numeric not null check (amount_ghs > 0),
  status text not null default 'PROCESSING' check (status in ('PROCESSING', 'SUCCESS', 'FAILED')),
  note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (amount_ghs = gross_ghs - deducted_ghs)
);
-- Never two live or finished transfers for the same job.
create unique index if not exists driver_transfers_once on public.driver_transfers (trip_id) where status in ('PROCESSING', 'SUCCESS');

alter table public.driver_transfers enable row level security;
revoke all on public.driver_transfers from anon, authenticated;
grant select on public.driver_transfers to authenticated;
drop policy if exists pb_driver_transfers_read on public.driver_transfers;
create policy pb_driver_transfers_read on public.driver_transfers for select to authenticated
  using (driver_profile_id = auth.uid() or public.has_admin_permission('ADMIN_VIEW'));

-- ---------------------------------------------------------------------------
-- 1. Taking a payment to send, and finishing it (called only by the server)
-- ---------------------------------------------------------------------------

create or replace function public.pb_claim_driver_transfer(p_trip_id uuid, p_by_admin boolean)
returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  c_minimum constant numeric := 10;  -- Paystack's smallest transfer in Ghana
  t trip_assignments;
  c trip_cancellations;
  r payout_records;
  x driver_transfers;
  v_last driver_transfers;
  v_driver uuid;
  v_try integer;
  v_due record;
begin
  select * into t from trip_assignments where id = p_trip_id for update;
  if t.id is null then raise exception 'RESOURCE_NOT_AUTHORIZED'; end if;
  select profile_id into v_driver from drivers where id = t.driver_id;

  if exists (select 1 from driver_transfers where trip_id = t.id and status = 'SUCCESS') then raise exception 'PAYOUT_DONE'; end if;
  if exists (select 1 from driver_transfers where trip_id = t.id and status = 'PROCESSING') then raise exception 'PAYOUT_IN_PROGRESS'; end if;
  select * into v_last from driver_transfers where trip_id = t.id order by created_at desc limit 1;
  if not p_by_admin and v_last.updated_at > now() - interval '1 hour' then raise exception 'PAYOUT_WAITING'; end if;
  select count(*) + 1 into v_try from driver_transfers where trip_id = t.id;

  x.trip_id := t.id;
  x.deducted_ghs := 0;
  if t.status = 'CANCELLED' then
    select * into c from trip_cancellations where trip_id = t.id for update;
    if c.trip_id is null or c.method <> 'MOMO' or c.driver_pay_status <> 'DUE' then raise exception 'NOTHING_TO_PAY'; end if;
    x.kind := 'CALLOUT';
    x.driver_profile_id := v_driver;
    x.gross_ghs := c.driver_ghs;
    x.reference := 'pbcall-' || t.id || '-' || v_try;
    select recipient_code into x.recipient_code from payment_recipients
      where user_id = v_driver and is_active and verification_status = 'VERIFIED';
  elsif t.status in ('DELIVERY_CONFIRMED', 'COMPLETED') then
    select pr.* into r from payout_records pr
      join payment_transactions tx on tx.id = pr.transaction_id and tx.status = 'SUCCESS'
      where tx.trip_id = t.id and pr.status in ('PENDING', 'FAILED') and pr.provider_transfer_code is null
      order by pr.created_at desc limit 1 for update of pr;
    if r.id is null then raise exception 'NOTHING_TO_PAY'; end if;
    x.kind := 'FARE';
    x.payout_record_id := r.id;
    x.driver_profile_id := r.recipient_user_id;
    x.gross_ghs := round(r.amount_pesewas / 100.0, 2);
    x.recipient_code := r.recipient_code_snapshot;
    x.reference := 'pbpay-' || t.id || '-' || v_try;
    -- The customer's complaint is settled before the money leaves.
    if exists (select 1 from disputes where (trip_id = t.id or shipment_id = t.shipment_id)
               and status in ('OPEN', 'UNDER_REVIEW', 'ESCALATED')) then
      raise exception 'PAYOUT_ON_HOLD';
    end if;
  else
    raise exception 'NOTHING_TO_PAY';
  end if;
  if x.recipient_code is null then raise exception 'RECIPIENT_REQUIRED'; end if;
  if x.gross_ghs < c_minimum then raise exception 'PAYOUT_TOO_SMALL'; end if;

  -- Take owed commission, oldest first, whole jobs only. Skipped while the
  -- driver is paying it themselves, so it is not collected twice.
  perform pg_advisory_xact_lock(hashtextextended('pb_commission:' || x.driver_profile_id::text, 0));
  if not exists (select 1 from commission_payments where driver_profile_id = x.driver_profile_id
                 and status = 'PENDING' and created_at > now() - interval '1 hour') then
    for v_due in
      select id, amount_ghs from commission_dues
      where driver_profile_id = x.driver_profile_id and status = 'OWED' and due_at is not null and amount_ghs > 0
      order by due_at for update
    loop
      if x.gross_ghs - x.deducted_ghs - v_due.amount_ghs >= c_minimum then
        update commission_dues set status = 'PAID', settled_at = now(), reference = x.reference, note = 'Taken from ' || t.trip_ref
          where id = v_due.id;
        x.deducted_ghs := x.deducted_ghs + v_due.amount_ghs;
      end if;
    end loop;
  end if;
  x.amount_ghs := x.gross_ghs - x.deducted_ghs;

  insert into driver_transfers (reference, trip_id, driver_profile_id, kind, payout_record_id, recipient_code, gross_ghs, deducted_ghs, amount_ghs)
  values (x.reference, x.trip_id, x.driver_profile_id, x.kind, x.payout_record_id, x.recipient_code, x.gross_ghs, x.deducted_ghs, x.amount_ghs);
  if x.kind = 'FARE' then
    update payout_records set status = 'PROCESSING', provider_reference = x.reference, attempts = attempts + 1,
      failure_reason = null, updated_at = now() where id = r.id;
    update payment_transactions set payout_status = 'PROCESSING', updated_at = now() where id = r.transaction_id;
    update payouts set status = 'PROCESSING', updated_at = now() where trip_id = t.id and status in ('PENDING', 'REQUESTED', 'APPROVED');
  end if;
  return jsonb_build_object('reference', x.reference, 'recipient', x.recipient_code,
    'amount_pesewas', round(x.amount_ghs * 100)::bigint, 'reason', 'PortBackhaul ' || t.trip_ref);
end;
$$;

create or replace function public.pb_finish_driver_transfer(p_reference text, p_success boolean, p_note text default null)
returns void
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  x driver_transfers;
  v_txn uuid;
  v_ref text;
begin
  select * into x from driver_transfers where reference = p_reference for update;
  if x.reference is null or x.status <> 'PROCESSING' then return; end if;
  update driver_transfers set status = case when p_success then 'SUCCESS' else 'FAILED' end, note = left(p_note, 300), updated_at = now()
    where reference = x.reference;
  select trip_ref into v_ref from trip_assignments where id = x.trip_id;

  if x.kind = 'FARE' then
    update payout_records set status = case when p_success then 'PAID' else 'FAILED' end,
      processed_at = case when p_success then now() end, failure_reason = case when not p_success then left(p_note, 300) end, updated_at = now()
      where id = x.payout_record_id returning transaction_id into v_txn;
    update payment_transactions set payout_status = case when p_success then 'PAID' else 'FAILED' end, updated_at = now() where id = v_txn;
    update payouts set status = case when p_success then 'PAID' else 'PENDING' end,
      processed_at = case when p_success then now() end, updated_at = now() where trip_id = x.trip_id and status = 'PROCESSING';
    if p_success then
      update payments set status = 'RELEASED', released_at = now(), updated_at = now()
        where trip_id = x.trip_id and status in ('PAID', 'HELD', 'RELEASE_REQUESTED');
    end if;
  elsif p_success then
    update trip_cancellations set driver_pay_status = 'PAID', updated_at = now() where trip_id = x.trip_id and driver_pay_status = 'DUE';
  end if;

  if p_success then
    perform pb_notify(x.driver_profile_id, 'DRIVER_PAID', 'Money sent to you',
      format('%s: %s sent to your mobile money%s.', v_ref, pb_money(x.amount_ghs),
             case when x.deducted_ghs > 0 then format(', after %s commission you owed from cash jobs', pb_money(x.deducted_ghs)) else '' end),
      jsonb_build_object('trip_id', x.trip_id));
  else
    -- The money did not go, so the commission is owed again.
    update commission_dues set status = 'OWED', settled_at = null, reference = null, note = null
      where reference = x.reference and status = 'PAID';
    perform pb_notify_admins('DRIVER_PAID', 'A driver payment needs attention', format('%s: %s', v_ref, coalesce(left(p_note, 200), 'it did not go through')),
      jsonb_build_object('trip_id', x.trip_id));
  end if;
  perform pb_audit(case when p_success then 'DRIVER_PAID' else 'DRIVER_PAYMENT_FAILED' end, 'trip_assignment', x.trip_id, x.trip_id,
    jsonb_build_object('reference', x.reference, 'amount_ghs', x.amount_ghs, 'deducted_ghs', x.deducted_ghs, 'note', p_note));
end;
$$;

-- The administrator already paid the driver outside the app.
create or replace function public.admin_mark_driver_paid(p_trip_id uuid, p_note text)
returns void
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := pb_require_admin('PAYMENT_MANAGE');
  v jsonb;
begin
  if coalesce(trim(p_note), '') = '' then raise exception 'REASON_REQUIRED'; end if;
  v := pb_claim_driver_transfer(p_trip_id, true);
  perform pb_finish_driver_transfer(v ->> 'reference', true, 'Paid outside the app: ' || trim(p_note));
end;
$$;

-- Payments to drivers, for the administrator.
create or replace function public.admin_driver_payments()
returns jsonb
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := pb_require_admin('ADMIN_VIEW');
begin
  return (
    select coalesce(jsonb_agg(to_jsonb(y) order by y.created_at desc), '[]'::jsonb) from (
      select o.trip_id, t.trip_ref, p.full_name as driver_name, p.phone as driver_phone, o.amount_ghs, o.status, o.created_at,
             x.deducted_ghs, x.amount_ghs as sent_ghs, x.reference, x.note, x.status as transfer_status, x.updated_at as transfer_at,
             exists (select 1 from disputes q where (q.trip_id = t.id or q.shipment_id = t.shipment_id)
                     and q.status in ('OPEN', 'UNDER_REVIEW', 'ESCALATED')) as on_hold
      from payouts o
      join trip_assignments t on t.id = o.trip_id
      left join profiles p on p.id = o.recipient_id
      left join lateral (select * from driver_transfers d where d.trip_id = o.trip_id order by d.created_at desc limit 1) x on true
      order by o.created_at desc limit 300) y);
end;
$$;

-- A call-out fee can't be marked as sent by hand while Paystack is sending it.
create or replace function public.pb_cancellation_money_guard()
returns trigger
language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  if new.driver_pay_status is distinct from old.driver_pay_status
     and exists (select 1 from driver_transfers where trip_id = new.trip_id and status = 'PROCESSING') then
    raise exception 'PAYOUT_IN_PROGRESS';
  end if;
  if new.refund_status = 'DONE' and old.refund_status <> 'DONE' and new.method = 'MOMO' and new.refund_ghs = new.paid_ghs then
    update payments set status = 'REFUNDED', updated_at = now() where trip_id = new.trip_id and status in ('PAID', 'HELD', 'RELEASE_REQUESTED');
  end if;
  return new;
end;
$$;
drop trigger if exists zz_pb_cancellation_money on public.trip_cancellations;
create trigger zz_pb_cancellation_money before update on public.trip_cancellations
  for each row execute function public.pb_cancellation_money_guard();

-- ---------------------------------------------------------------------------
-- 2. Fitting in with the existing payment function (payments-api)
-- ---------------------------------------------------------------------------

-- payments-api always keeps 10%. Use the commission from Settings instead, and
-- never leave a payout waiting for a job that was cancelled.
create or replace function public.pb_payment_split()
returns trigger
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_txn payment_transactions;
  v_rate numeric := least(pb_setting_number('commission_percent', 10), 100);
  v_commission bigint;
begin
  select * into v_txn from payment_transactions where id = new.transaction_id;
  if v_txn.id is null or v_txn.trip_id is null then return new; end if;
  v_commission := floor(v_txn.amount_pesewas * v_rate / 100);
  if tg_table_name = 'platform_commissions' then
    new.commission_pesewas := v_commission;
    new.net_amount_pesewas := v_txn.amount_pesewas - v_commission;
    new.rate_bp := round(v_rate * 100);
  else
    if v_txn.amount_pesewas > v_commission then new.amount_pesewas := v_txn.amount_pesewas - v_commission; end if;
    if exists (select 1 from trip_assignments where id = v_txn.trip_id and status = 'CANCELLED') then new.status := 'REVERSED'; end if;
  end if;
  return new;
end;
$$;
drop trigger if exists aa_pb_payment_split on public.platform_commissions;
create trigger aa_pb_payment_split before insert on public.platform_commissions
  for each row execute function public.pb_payment_split();
drop trigger if exists aa_pb_payment_split on public.payout_records;
create trigger aa_pb_payment_split before insert on public.payout_records
  for each row execute function public.pb_payment_split();

create or replace function public.pb_stop_payout_on_cancel()
returns trigger
language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  update payout_records r set status = 'REVERSED', failure_reason = 'Job cancelled', updated_at = now()
    from payment_transactions x where x.id = r.transaction_id and x.trip_id = new.id and r.status in ('PENDING', 'FAILED');
  update payment_transactions set payout_status = 'REVERSED', updated_at = now()
    where trip_id = new.id and payout_status in ('PENDING', 'FAILED');
  return null;
end;
$$;
drop trigger if exists zz_pb_stop_payout on public.trip_assignments;
create trigger zz_pb_stop_payout after update on public.trip_assignments
  for each row when (new.status = 'CANCELLED' and old.status is distinct from 'CANCELLED')
  execute function public.pb_stop_payout_on_cancel();

-- The amount shown to the driver is exactly the amount that will be sent.
create or replace function public.pb_payout_amount()
returns trigger
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v numeric;
begin
  select r.amount_pesewas / 100.0 into v from payout_records r join payment_transactions x on x.id = r.transaction_id
    where x.trip_id = new.trip_id and x.status = 'SUCCESS' order by r.created_at desc limit 1;
  if v is not null then new.amount_ghs := round(v, 2); end if;
  return new;
end;
$$;
drop trigger if exists bb_pb_payout_amount on public.payouts;
create trigger bb_pb_payout_amount before insert on public.payouts
  for each row when (new.trip_id is not null) execute function public.pb_payout_amount();

-- ---------------------------------------------------------------------------
-- 3. Permissions
-- ---------------------------------------------------------------------------

do $$
declare
  f record;
begin
  for f in
    select p.oid::regprocedure as sig, p.proname from pg_proc p
    where p.pronamespace = 'public'::regnamespace
      and p.proname in ('pb_claim_driver_transfer', 'pb_finish_driver_transfer', 'admin_mark_driver_paid', 'admin_driver_payments',
        'pb_cancellation_money_guard', 'pb_payment_split', 'pb_stop_payout_on_cancel', 'pb_payout_amount')
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    if f.proname like 'admin\_%' then execute format('grant execute on function %s to authenticated', f.sig); end if;
    if f.proname in ('pb_claim_driver_transfer', 'pb_finish_driver_transfer') and exists (select 1 from pg_roles where rolname = 'service_role') then
      execute format('grant execute on function %s to service_role', f.sig);
    end if;
  end loop;
  if exists (select 1 from pg_roles where rolname = 'service_role') then grant select on public.driver_transfers to service_role; end if;
end;
$$;

notify pgrst, 'reload schema';

commit;

-- What to expect: counts only, no personal details.
select 'payment' as what, status, count(*) from public.payment_transactions group by status
union all select 'driver payment', status, count(*) from public.payout_records group by status
union all select 'message from Paystack', event_type, count(*) from public.payment_webhook_events group by event_type
order by 1, 2;
