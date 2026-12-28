-- ============================================================================
-- Fix cargo owner sign-up.
--
-- pb_cargo_owner_signup() wrote the account status 'PENDING', which
-- profiles_account_status_check does not allow, so every cargo owner sign-up
-- was refused. handle_new_user() already creates cargo owners correctly, with
-- the status 'PENDING_APPROVAL', so the extra trigger is removed.
--
-- It changes no accounts. Safe to run more than once.
-- ============================================================================

begin;

-- Stop if handle_new_user() is not there to do the job.
do $$
begin
  if not exists (
    select 1 from pg_trigger t join pg_proc p on p.oid = t.tgfoid
    where t.tgrelid = 'auth.users'::regclass and not t.tgisinternal and t.tgenabled <> 'D'
      and p.proname = 'handle_new_user' and p.prosrc like '%CARGO_OWNER%' and p.prosrc like '%PENDING_APPROVAL%'
  ) then
    raise exception 'handle_new_user does not create cargo owners here. Nothing was changed.';
  end if;
end;
$$;

drop trigger if exists zz_pb_cargo_owner_signup on auth.users;
drop function if exists public.pb_cargo_owner_signup();

commit;

select 'Cargo owner sign-up fixed' as result;
