-- Minimal stand-in for Supabase's auth schema and roles, for local testing only.
create schema auth;
create table auth.users (id uuid primary key default gen_random_uuid(), email text not null);
-- Same definition Supabase uses: works with per-claim settings or the JSON claims PostgREST sets.
create function auth.uid() returns uuid language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
                  (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'))::uuid
$$;
do $$ begin
  if not exists (select from pg_roles where rolname='anon') then create role anon nologin; end if;
  if not exists (select from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
end $$;
grant usage on schema auth to anon, authenticated;
grant execute on function auth.uid() to anon, authenticated;
-- Supabase grants table privileges broadly by default; mimic that so the
-- schema's explicit revokes are what's being tested.
alter default privileges in schema public grant all on tables to anon, authenticated;
alter default privileges in schema public grant all on functions to anon, authenticated;
