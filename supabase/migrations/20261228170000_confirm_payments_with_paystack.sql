-- ============================================================================
-- PortBackhaul: every mobile money payment is confirmed
--
-- 1. A payment that stays "waiting" can be checked with Paystack, so a customer
--    who paid is never left as unpaid, and one whose prompt expired can retry.
-- 2. A payment to a driver is finished as soon as Paystack's message arrives.
-- 3. The second part of a refund still works after Paystack confirms the first.
-- 4. Administrators are told if a job is ever paid twice.
--
-- Run it once in the Supabase SQL Editor. It is safe to run again.
-- ============================================================================

begin;

select public.pb_widen_check('public.notifications', 'event_type', array['PAID_TWICE']);

-- ---------------------------------------------------------------------------
-- 1. Settling a payment that the server has checked with Paystack
-- ---------------------------------------------------------------------------

-- Does what the webhook does, in one step, and only once per payment.
create or replace function public.pb_settle_charge(p_reference text, p_paid boolean, p_amount_pesewas bigint, p_note text default null)
returns text
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  x payment_transactions;
  r payment_recipients;
  v_old text;
  v_commission bigint;
  v_paid boolean := p_paid;
  v_note text := left(p_note, 300);
begin
  select * into x from payment_transactions where reference = p_reference for update;
  if x.id is null then raise exception 'RESOURCE_NOT_AUTHORIZED'; end if;
  if x.status not in ('PENDING', 'PROCESSING') then return x.status; end if;
  v_old := x.status;
  if v_paid and coalesce(p_amount_pesewas, 0) < x.amount_pesewas then
    v_paid := false;
    v_note := 'Paystack received a different amount. Check this payment in the Paystack dashboard.';
    perform pb_notify_admins('PAID_TWICE', 'A payment needs attention', v_note, jsonb_build_object('trip_id', x.trip_id));
  end if;

  if not v_paid then
    update payment_transactions set status = 'FAILED', failure_reason = coalesce(v_note, 'Payment not completed'), updated_at = now() where id = x.id;
  else
    update payment_transactions set status = 'SUCCESS', payout_status = 'PENDING', paid_at = now(), provider_status = 'success',
      failure_reason = null, metadata = coalesce(metadata, '{}'::jsonb) || '{"confirmed_by": "check"}'::jsonb, updated_at = now() where id = x.id;
    v_commission := floor(x.amount_pesewas * least(pb_setting_number('commission_percent', 10), 100) / 100);
    insert into platform_commissions (transaction_id, commission_pesewas, net_amount_pesewas, rate_bp)
      select x.id, v_commission, x.amount_pesewas - v_commission, round(least(pb_setting_number('commission_percent', 10), 100) * 100)
      where not exists (select 1 from platform_commissions where transaction_id = x.id);
    select * into r from payment_recipients where user_id = x.recipient_user_id and recipient_code is not null limit 1;
    if r.id is not null and x.amount_pesewas > v_commission then
      insert into payout_records (transaction_id, recipient_user_id, recipient_record_id, amount_pesewas, currency, status, attempts,
        recipient_name, recipient_phone, recipient_network, recipient_code_snapshot)
      select x.id, r.user_id, r.id, x.amount_pesewas - v_commission, x.currency, 'PENDING', 0, r.full_name, r.phone, r.momo_provider, r.recipient_code
      where not exists (select 1 from payout_records where transaction_id = x.id);
    end if;
    -- A payment for a cancelled job goes to the refund instead.
    if not exists (select 1 from trip_assignments where id = x.trip_id and status = 'CANCELLED') then
      update payments set status = 'HELD', paid_at = now(), failure_reason = null, updated_at = now()
        where trip_id = x.trip_id and status in ('PENDING', 'AUTHORIZED', 'FAILED');
    end if;
  end if;
  insert into payment_status_history (transaction_id, entity, old_status, new_status, note, source)
    values (x.id, 'TRANSACTION', v_old, case when v_paid then 'SUCCESS' else 'FAILED' end, coalesce(v_note, 'Checked with Paystack'), 'VERIFY');
  return case when v_paid then 'SUCCESS' else 'FAILED' end;
end;
$$;

create or replace function public.pb_paid_twice()
returns trigger
language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  if exists (select 1 from payment_transactions where trip_id = new.trip_id and id <> new.id and status = 'SUCCESS') then
    perform pb_notify_admins('PAID_TWICE', 'A job was paid twice',
      (select trip_ref from trip_assignments where id = new.trip_id) || ' has two successful payments. Refund one in the Paystack dashboard.',
      jsonb_build_object('trip_id', new.trip_id));
  end if;
  return null;
end;
$$;
drop trigger if exists zz_pb_paid_twice on public.payment_transactions;
create trigger zz_pb_paid_twice after update on public.payment_transactions
  for each row when (new.trip_id is not null and new.status = 'SUCCESS' and old.status is distinct from 'SUCCESS')
  execute function public.pb_paid_twice();

-- ---------------------------------------------------------------------------
-- 2. Paystack's messages about payments to drivers
-- ---------------------------------------------------------------------------

-- The webhook writes a message here only after checking Paystack's signature.
create or replace function public.pb_transfer_message()
returns trigger
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  x driver_transfers;
  v_txn uuid;
begin
  select * into x from driver_transfers where reference = new.reference for update;
  if x.reference is null then return null; end if;
  if new.event_type = 'transfer.reversed' and x.status = 'SUCCESS' then
    -- The money came back after it was marked as sent: open it again.
    if x.kind = 'FARE' then
      update payout_records set status = 'PROCESSING', updated_at = now() where id = x.payout_record_id returning transaction_id into v_txn;
      update payment_transactions set payout_status = 'PROCESSING', updated_at = now() where id = v_txn;
      update payouts set status = 'PROCESSING', updated_at = now() where trip_id = x.trip_id and status = 'PAID';
      update payments set status = 'RELEASE_REQUESTED', updated_at = now() where trip_id = x.trip_id and status = 'RELEASED';
    else
      update trip_cancellations set driver_pay_status = 'DUE', updated_at = now() where trip_id = x.trip_id and driver_pay_status = 'PAID';
    end if;
    update driver_transfers set status = 'PROCESSING', updated_at = now() where reference = x.reference;
  end if;
  perform pb_finish_driver_transfer(x.reference, new.event_type = 'transfer.success',
    case when new.event_type <> 'transfer.success' then 'Paystack says the transfer ' || case when new.event_type = 'transfer.reversed' then 'was reversed.' else 'failed.' end end);
  return null;
exception when others then
  -- Never stop the webhook. The payment can still be checked from the app.
  raise warning 'transfer message not applied: %', sqlerrm;
  return null;
end;
$$;
drop trigger if exists zz_pb_transfer_message on public.payment_webhook_events;
create trigger zz_pb_transfer_message after insert on public.payment_webhook_events
  for each row when (new.event_type in ('transfer.success', 'transfer.failed', 'transfer.reversed'))
  execute function public.pb_transfer_message();

-- ---------------------------------------------------------------------------
-- 3. Refunds in two parts
-- ---------------------------------------------------------------------------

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
  select reference into v_txn from payment_transactions where trip_id = c.trip_id and status in ('SUCCESS', 'REFUNDED') order by created_at desc limit 1;
  v_txn := coalesce(v_txn, (select provider_reference from payments where trip_id = c.trip_id order by created_at desc limit 1));
  if v_txn is null then raise exception 'REFUND_NO_REFERENCE'; end if;

  update trip_cancellations set refund_status = 'PROCESSING', refund_try = refund_try + 1, refund_note = null, updated_at = now(),
    refund_reference = 'pbrefund-' || c.trip_id || '-' || (refund_try + 1)
    where trip_id = c.trip_id returning * into c;
  return jsonb_build_object('transaction', v_txn, 'reference', c.refund_reference,
    'amount_pesewas', round((c.refund_ghs - c.refunded_ghs) * 100)::bigint);
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Permissions
-- ---------------------------------------------------------------------------

do $$
declare
  f record;
begin
  for f in
    select p.oid::regprocedure as sig, p.proname from pg_proc p
    where p.pronamespace = 'public'::regnamespace
      and p.proname in ('pb_settle_charge', 'pb_paid_twice', 'pb_transfer_message', 'pb_claim_refund')
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    if f.proname in ('pb_settle_charge', 'pb_claim_refund') and exists (select 1 from pg_roles where rolname = 'service_role') then
      execute format('grant execute on function %s to service_role', f.sig);
    end if;
  end loop;
end;
$$;

notify pgrst, 'reload schema';

commit;

select 'Payment checks are ready' as result;
