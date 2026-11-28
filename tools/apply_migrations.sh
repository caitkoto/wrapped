#!/usr/bin/env bash
# Runs any database update in supabase/migrations/ that hasn't been run yet, in order.
# Used by .github/workflows/deploy.yml with the SUPABASE_DB_URL secret.
# Keeps a record in wrapped_meta.migrations (a private schema the app's API can't see),
# so each update runs exactly once.
set -euo pipefail
cd "$(dirname "$0")/.."

DB="${SUPABASE_DB_URL:-}"
if [ -z "$DB" ]; then
  echo "::error::The SUPABASE_DB_URL secret isn't set. See README → 'Automatic releases'."
  exit 1
fi
q() { psql "$DB" -v ON_ERROR_STOP=1 -qtAX "$@"; }

q <<'SQL'
create schema if not exists wrapped_meta;
revoke all on schema wrapped_meta from public;
create table if not exists wrapped_meta.migrations (name text primary key, applied_at timestamptz not null default now(), note text);
SQL

# First run only: record the updates that were already applied by hand, by checking what they created.
if [ "$(q -c 'select count(*) from wrapped_meta.migrations')" = "0" ]; then
  echo "First run: checking which updates are already in the database…"
  q <<'SQL'
insert into wrapped_meta.migrations (name, note)
select m.name, 'already applied before automatic releases' from (values
  ('002_versions.sql',               exists (select 1 from information_schema.columns where table_schema='public' and table_name='items' and column_name='versions')),
  ('003_received_and_renames.sql',   exists (select 1 from information_schema.columns where table_schema='public' and table_name='items' and column_name='received_seen')),
  ('004_people_managed_new.sql',     to_regclass('public.list_managers') is not null),
  ('005_hide_and_no_thanks.sql',     to_regclass('public.list_prefs') is not null)
) as m(name, present) where m.present
on conflict do nothing;
SQL
fi

ran=0
for f in supabase/migrations/[0-9]*.sql; do
  name="$(basename "$f")"
  if [ -n "$(q -c "select 1 from wrapped_meta.migrations where name = '$name'")" ]; then
    echo "  already applied: $name"
    continue
  fi
  echo "  applying: $name"
  q -f "$f"
  q -c "insert into wrapped_meta.migrations (name) values ('$name')"
  ran=$((ran + 1))
done
echo "Done. $ran new update(s) applied."
