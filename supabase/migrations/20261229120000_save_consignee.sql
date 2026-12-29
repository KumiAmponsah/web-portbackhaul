-- The clearing agent can add the consignee's name and phone to cargo that was
-- saved without them. Needed when the consignee is asked to pay in cash.
-- Safe to run more than once. Changes no existing data.

begin;

create or replace function public.save_consignee(p_shipment_id uuid, p_name text, p_phone text)
returns void
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := pb_require_role(array['CLEARING_AGENT']);
  s cargo_shipments;
begin
  if coalesce(trim(p_name), '') = '' or length(regexp_replace(coalesce(p_phone, ''), '\D', '', 'g')) not between 9 and 15 then
    raise exception 'CONSIGNEE_REQUIRED';
  end if;
  select * into s from cargo_shipments where id = p_shipment_id for update;
  if s.id is null or s.clearing_agent_id is distinct from v_uid then raise exception 'RESOURCE_NOT_AUTHORIZED'; end if;

  update cargo_shipments
    set consignee_name = trim(p_name), consignee_contact = trim(p_phone), updated_at = now()
    where id = s.id;
  perform pb_audit('CONSIGNEE_SAVED', 'cargo_shipment', s.id, null, '{}'::jsonb);
end;
$$;

revoke all on function public.save_consignee(uuid, text, text) from public, anon, authenticated;
grant execute on function public.save_consignee(uuid, text, text) to authenticated;

notify pgrst, 'reload schema';

commit;

select 'Consignee details are ready' as result;
