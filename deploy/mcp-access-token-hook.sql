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
  -- First-party sign-in and refresh carry no OAuth client or grant.
  if client is null and not (claims ?| array['scope', 'mcp_access'])
     and event->>'authentication_method' is distinct from 'oauth_provider/authorization_code'
  then
    return jsonb_build_object('claims', claims);
  end if;

  -- This project has a single OAuth client. Never fall back to first-party
  -- claims for a rejected grant, including during refresh.
  if client = 'REPLACE_REGISTERED_CLIENT_UUID'
     and (event->>'client_id' is null or event->>'client_id' = client)
     and claims->>'scope' in ('email', 'openid email', 'email openid')
     and claims->'is_anonymous' = 'false'::jsonb
     and event->>'user_id' = claims->>'sub'
     and exists (
       select 1 from auth.users u
       where u.id = (claims->>'sub')::uuid
         and u.email_confirmed_at is not null
         and u.email = claims->>'email'
         and u.deleted_at is null
         and (u.banned_until is null or u.banned_until <= now())
     )
  then
    -- Supabase requires a phone string. Never forward the number or copy
    -- optional profile fields into a client-readable access token.
    return jsonb_build_object('claims', jsonb_build_object(
      'iss', claims->'iss',
      'aud', 'https://REPLACE_API_HOST/mcp',
      'exp', claims->'exp',
      'iat', claims->'iat',
      'sub', claims->'sub',
      'role', claims->'role',
      'aal', claims->'aal',
      'session_id', claims->'session_id',
      'email', claims->'email',
      'phone', '',
      'is_anonymous', claims->'is_anonymous',
      'client_id', client,
      'scope', claims->'scope',
      'mcp_access', 'balances:read'
    ));
  end if;
  return jsonb_build_object('error', jsonb_build_object(
    'http_code', 403, 'message', 'Delegation denied'
  ));
end;
$$;
revoke execute on function public.betweenus_access_token(jsonb) from public, anon, authenticated;
grant usage on schema public to supabase_auth_admin;
grant execute on function public.betweenus_access_token(jsonb) to supabase_auth_admin;
