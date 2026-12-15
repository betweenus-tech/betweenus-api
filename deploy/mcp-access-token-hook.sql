-- Supabase Auth project only. Replace BOTH placeholders before installing.
-- Use a dedicated, pre-registered OAuth client for this one resource.
create or replace function public.betweenus_access_token(event jsonb)
returns jsonb language plpgsql stable security invoker
set search_path = ''
as $$
declare
  claims jsonb := event->'claims';
  client text := coalesce(claims->>'client_id', event->>'client_id');
begin
  if client is null then
    return jsonb_build_object('claims', claims);
  end if;
  -- Preserve the delegation marker even when a grant is out of policy.
  claims := (claims - 'mcp_access') || jsonb_build_object('client_id',client);
  if client = 'REPLACE_REGISTERED_CLIENT_UUID'
     and exists (
       select 1 from auth.users u
       where u.id = (claims->>'sub')::uuid
         and u.email_confirmed_at is not null
         and u.email = claims->>'email'
         and u.deleted_at is null
         and (u.banned_until is null or u.banned_until <= now())
     )
  then
    claims := claims || jsonb_build_object(
      'aud','https://REPLACE_API_HOST/mcp',
      'mcp_access','balances:read'
    );
  end if;
  return jsonb_build_object('claims',claims);
end;
$$;
revoke execute on function public.betweenus_access_token(jsonb) from public, anon, authenticated;
grant usage on schema public to supabase_auth_admin;
grant execute on function public.betweenus_access_token(jsonb) to supabase_auth_admin;
