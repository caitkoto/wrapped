-- =====================================================================
-- Wrapped — Supabase database schema
-- Paste this whole file into Supabase > SQL Editor > New query > Run.
-- Safe to run once on a fresh project.
--
-- Secrecy model (enforced by the database, not just the app):
--   * A wishlist holder NEVER receives purchase data for their own items
--     until the buyer's reveal date has passed — and even then only a
--     count ("1 of 2 received"), never who bought it.
--   * Other viewers see how many have been purchased, never by whom.
--   * Buyers see their own purchases.
--   * Sharing is one-directional and per person: you choose exactly
--     which people (by email) can see your list.
-- =====================================================================

-- ---------- Tables ---------------------------------------------------

create table public.profiles (
  id             uuid primary key references auth.users(id) on delete cascade,
  email          text not null unique check (email = lower(email)),
  display_name   text check (char_length(display_name) <= 60),
  birthday_month int  check (birthday_month between 1 and 12),
  birthday_day   int  check (birthday_day between 1 and 31),
  created_at     timestamptz not null default now()
);

-- "owner_id shares their list with viewer_email"
create table public.shares (
  owner_id     uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  viewer_email text not null check (viewer_email = lower(viewer_email) and viewer_email like '%@%'),
  created_at   timestamptz not null default now(),
  primary key (owner_id, viewer_email)
);

create table public.items (
  id         uuid primary key default gen_random_uuid(),
  owner_id   uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  kind       text not null default 'item' check (kind in ('item', 'gift_card')),
  name       text not null check (char_length(name) between 1 and 200),
  size       text check (char_length(size) <= 40),
  variant    text check (char_length(variant) <= 160),   -- colour or version (single)
  versions   text[] check (versions is null or cardinality(versions) between 2 and 10),  -- several colours/versions
  versions_mode text not null default 'any' check (versions_mode in ('all', 'any')),    -- want all of them, or any one
  url        text check (url is null or url ~* '^https?://'),
  price      numeric(10,2) check (price is null or price >= 0),
  price_max  numeric(10,2) check (price_max is null or (price is not null and price_max > price)),
  notes      text check (char_length(notes) <= 500),
  favourite  boolean not null default false,          -- "I really want this"
  quantity   int  not null default 1 check (quantity between 1 and 99),
  created_at timestamptz not null default now(),
  removed_at timestamptz,   -- holder took it off their list (kept so buyers' records survive)
  cleared_at timestamptz,   -- holder confirmed "received" after the reveal date
  received_seen int not null default 0,  -- how many revealed gifts the holder has already cleared from Received
  -- Off-list gifts: recorded by a buyer on someone's list. The holder never sees these.
  added_by   uuid references public.profiles(id) on delete cascade,
  off_list_visible boolean not null default true, -- other viewers can see it (to avoid duplicates)
  constraint versions_single_qty check (versions is null or quantity = 1)
);
create index items_owner_idx on public.items(owner_id);

create table public.purchases (
  id              uuid primary key default gen_random_uuid(),
  item_id         uuid not null references public.items(id) on delete cascade,
  buyer_id        uuid not null references public.profiles(id) on delete cascade,
  qty             int  not null check (qty >= 1),
  amount          numeric(10,2) check (amount is null or amount >= 0),  -- what the buyer paid / gave (total)
  versions        text[],       -- which of the item's versions this buyer got
  reveal_at       timestamptz not null,
  created_at      timestamptz not null default now(),
  removal_seen_at timestamptz,  -- buyer dismissed the "holder removed this item" flag
  unique (item_id, buyer_id)
);
create index purchases_item_idx  on public.purchases(item_id);
create index purchases_buyer_idx on public.purchases(buyer_id);

-- ---------- New sign-ups get a profile automatically -----------------

create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, email) values (new.id, lower(new.email))
  on conflict (id) do nothing;
  return new;
end $$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------- Helpers --------------------------------------------------

create or replace function public.my_email()
returns text language sql stable security definer set search_path = public as $$
  select email from public.profiles where id = auth.uid()
$$;

create or replace function public.can_view(p_owner uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.shares s
    where s.owner_id = p_owner and s.viewer_email = public.my_email()
  )
$$;

-- How many can be bought in total: quantity, or one per version when "all", or one when "any one".
create or replace function public.item_capacity(p_quantity int, p_versions text[], p_mode text)
returns int language sql immutable as $$
  select case when p_versions is null then p_quantity
              when p_mode = 'all' then cardinality(p_versions)
              else 1 end
$$;

-- ---------- Row level security --------------------------------------

alter table public.profiles  enable row level security;
alter table public.shares    enable row level security;
alter table public.items     enable row level security;
alter table public.purchases enable row level security;

-- Profiles: see yourself, people who share with you, people you share with.
create policy profiles_select on public.profiles for select to authenticated using (
  id = auth.uid()
  or public.can_view(id)
  or exists (select 1 from public.shares s where s.owner_id = auth.uid() and s.viewer_email = profiles.email)
);
create policy profiles_update on public.profiles for update to authenticated
  using (id = auth.uid()) with check (id = auth.uid());

-- Shares: owners manage their own; viewers can see shares made to them.
create policy shares_select on public.shares for select to authenticated
  using (owner_id = auth.uid() or viewer_email = public.my_email());
create policy shares_insert on public.shares for insert to authenticated
  with check (owner_id = auth.uid() and viewer_email <> public.my_email());
create policy shares_delete on public.shares for delete to authenticated
  using (owner_id = auth.uid());

-- Items: owners only, directly, and never off-list gifts. Viewers read lists through viewer_list().
create policy items_owner_select on public.items for select to authenticated
  using (owner_id = auth.uid() and added_by is null);
create policy items_owner_insert on public.items for insert to authenticated
  with check (owner_id = auth.uid() and added_by is null);
create policy items_owner_update on public.items for update to authenticated
  using (owner_id = auth.uid() and added_by is null) with check (owner_id = auth.uid() and added_by is null);

-- Purchases: buyers see their own rows only. All writes go through functions.
create policy purchases_buyer_select on public.purchases for select to authenticated using (buyer_id = auth.uid());

-- Table privileges (explicit, column-limited).
revoke all on public.profiles, public.shares, public.items, public.purchases from anon, authenticated;
grant select on public.profiles to authenticated;
grant update (display_name, birthday_month, birthday_day) on public.profiles to authenticated; -- email is NOT editable
grant select, delete on public.shares to authenticated;
grant insert (viewer_email) on public.shares to authenticated;
grant select on public.items to authenticated;
grant insert (kind, name, size, variant, versions, versions_mode, url, price, price_max, notes, quantity, favourite) on public.items to authenticated;
grant update (kind, name, size, variant, versions, versions_mode, url, price, price_max, notes, quantity, favourite) on public.items to authenticated;
grant select on public.purchases to authenticated;

-- ---------- App functions -------------------------------------------

-- The holder's own list. received_qty only counts purchases past their reveal date.
create or replace function public.owner_list()
returns table (id uuid, kind text, name text, size text, variant text, versions text[], versions_mode text,
               url text, price numeric, price_max numeric, notes text, quantity int, favourite boolean,
               created_at timestamptz, total_qty int, received_qty int, received_versions text[], received_seen int)
language sql stable security definer set search_path = public as $$
  select i.id, i.kind, i.name, i.size, i.variant, i.versions, i.versions_mode,
         i.url, i.price, i.price_max, i.notes, i.quantity, i.favourite, i.created_at,
         public.item_capacity(i.quantity, i.versions, i.versions_mode),
         coalesce((select sum(p.qty) from public.purchases p
                   where p.item_id = i.id and p.reveal_at <= now()), 0)::int,
         (select array_agg(distinct v) from public.purchases p, unnest(p.versions) v
          where p.item_id = i.id and p.reveal_at <= now()),
         i.received_seen
  from public.items i
  where i.owner_id = auth.uid() and i.added_by is null and i.removed_at is null and i.cleared_at is null
  order by i.created_at desc
$$;

-- Someone else's list, as a viewer. Shows totals purchased, never who.
create or replace function public.viewer_list(p_owner uuid)
returns table (id uuid, kind text, name text, size text, variant text, versions text[], versions_mode text,
               url text, price numeric, price_max numeric, notes text, quantity int, favourite boolean,
               created_at timestamptz, total_qty int, purchased_qty int, taken_versions text[],
               my_qty int, my_reveal_at timestamptz, my_amount numeric, my_versions text[], off_list boolean)
language plpgsql stable security definer set search_path = public as $$
#variable_conflict use_column
begin
  if auth.uid() is null or p_owner = auth.uid() or not public.can_view(p_owner) then
    raise exception 'You don''t have access to this list';
  end if;
  return query
    select i.id, i.kind, i.name, i.size, i.variant, i.versions, i.versions_mode,
           i.url, i.price, i.price_max, i.notes, i.quantity, i.favourite, i.created_at,
           public.item_capacity(i.quantity, i.versions, i.versions_mode),
           coalesce((select sum(p.qty) from public.purchases p where p.item_id = i.id), 0)::int,
           (select array_agg(distinct v) from public.purchases p, unnest(p.versions) v where p.item_id = i.id),
           coalesce((select p.qty from public.purchases p where p.item_id = i.id and p.buyer_id = auth.uid()), 0)::int,
           (select p.reveal_at from public.purchases p where p.item_id = i.id and p.buyer_id = auth.uid()),
           (select p.amount from public.purchases p where p.item_id = i.id and p.buyer_id = auth.uid()),
           (select p.versions from public.purchases p where p.item_id = i.id and p.buyer_id = auth.uid()),
           i.added_by is not null
    from public.items i
    where i.owner_id = p_owner and i.removed_at is null and i.cleared_at is null
      and (i.added_by is null or i.added_by = auth.uid() or i.off_list_visible)
    order by i.created_at desc;
end $$;

-- Lists shared with me.
create or replace function public.shared_with_me()
returns table (owner_id uuid, display_name text, email text, birthday_month int, birthday_day int, item_count int)
language sql stable security definer set search_path = public as $$
  select p.id, p.display_name, p.email, p.birthday_month, p.birthday_day,
         (select count(*) from public.items i
          where i.owner_id = p.id and i.added_by is null and i.removed_at is null and i.cleared_at is null)::int
  from public.shares s join public.profiles p on p.id = s.owner_id
  where s.viewer_email = public.my_email()
  order by coalesce(p.display_name, p.email)
$$;

-- Who I share my list with (and whether they've joined yet).
create or replace function public.my_shares()
returns table (viewer_email text, display_name text, joined boolean)
language sql stable security definer set search_path = public as $$
  select s.viewer_email, p.display_name, p.id is not null
  from public.shares s left join public.profiles p on p.email = s.viewer_email
  where s.owner_id = auth.uid()
  order by s.created_at
$$;

-- Mark (or change) my purchase of an item.
create or replace function public.buy_item(p_item uuid, p_qty int, p_reveal timestamptz,
                                           p_amount numeric default null, p_versions text[] default null)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_item     public.items%rowtype;
  v_others   int;
  v_qty      int := p_qty;
  v_versions text[] := null;
  v_taken    text[];
begin
  if auth.uid() is null then raise exception 'Please sign in again'; end if;
  select * into v_item from public.items where id = p_item for update;
  if not found or v_item.removed_at is not null or v_item.cleared_at is not null then
    raise exception 'This item is no longer on the list';
  end if;
  if v_item.owner_id = auth.uid() then raise exception 'You can''t buy from your own list'; end if;
  if v_item.added_by is not null and v_item.added_by <> auth.uid() then
    raise exception 'Someone already got this as an off-list gift';
  end if;
  if not public.can_view(v_item.owner_id) then raise exception 'You don''t have access to this list'; end if;
  if p_reveal is null then raise exception 'Pick a reveal date'; end if;
  if p_amount is not null and p_amount < 0 then raise exception 'Amount can''t be negative'; end if;

  if v_item.kind = 'gift_card' then
    v_qty := 1;  -- any number of people can give a gift card
  elsif v_item.versions is not null then
    -- Several colours/versions: the buyer says which one(s) they got.
    select array_agg(distinct v) into v_versions from unnest(p_versions) v where v is not null;
    if v_versions is null then raise exception 'Pick which one you got'; end if;
    if not (v_versions <@ v_item.versions) then raise exception 'That version isn''t on the list'; end if;
    select coalesce(array_agg(distinct v), '{}') into v_taken
    from public.purchases p, unnest(p.versions) v where p.item_id = p_item and p.buyer_id <> auth.uid();
    if v_item.versions_mode = 'any' then
      if cardinality(v_versions) <> 1 then raise exception 'Pick just one'; end if;
      if cardinality(v_taken) > 0 then raise exception 'Someone already got this'; end if;
    elsif v_versions && v_taken then
      raise exception 'Someone already got %', array_to_string(array(select unnest(v_versions) intersect select unnest(v_taken)), ', ');
    end if;
    v_qty := cardinality(v_versions);
  else
    if v_qty is null or v_qty < 1 then raise exception 'Quantity must be at least 1'; end if;
    select coalesce(sum(qty), 0) into v_others
    from public.purchases where item_id = p_item and buyer_id <> auth.uid();
    if v_others + v_qty > v_item.quantity then
      raise exception 'Only % left to buy', greatest(v_item.quantity - v_others, 0);
    end if;
  end if;

  insert into public.purchases (item_id, buyer_id, qty, amount, versions, reveal_at)
  values (p_item, auth.uid(), v_qty, p_amount, v_versions, p_reveal)
  on conflict (item_id, buyer_id) do update
    set qty = excluded.qty, amount = excluded.amount, versions = excluded.versions, reveal_at = excluded.reveal_at;
end $$;

-- Undo my purchase. For an off-list gift I recorded, this deletes the gift entirely.
create or replace function public.unbuy_item(p_item uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  delete from public.items where id = p_item and added_by = auth.uid();
  delete from public.purchases where item_id = p_item and buyer_id = auth.uid();
end $$;

-- Record a gift bought for someone that isn't on their list.
create or replace function public.add_off_list_gift(p_owner uuid, p_name text, p_url text, p_price numeric,
                                                    p_qty int, p_reveal timestamptz, p_visible boolean)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  if auth.uid() is null then raise exception 'Please sign in again'; end if;
  if p_owner = auth.uid() then raise exception 'That''s your own list'; end if;
  if not public.can_view(p_owner) then raise exception 'You don''t have access to this list'; end if;
  if p_qty is null or p_qty < 1 then raise exception 'Quantity must be at least 1'; end if;
  if p_reveal is null then raise exception 'Pick a reveal date'; end if;
  insert into public.items (owner_id, name, url, price, quantity, added_by, off_list_visible)
  values (p_owner, p_name, nullif(p_url, ''), p_price, p_qty, auth.uid(), coalesce(p_visible, true))
  returning id into v_id;
  insert into public.purchases (item_id, buyer_id, qty, reveal_at) values (v_id, auth.uid(), p_qty, p_reveal);
  return v_id;
end $$;

-- Everything I've bought, across everyone, incl. flags for items the holder removed.
create or replace function public.my_purchases()
returns table (item_id uuid, item_name text, item_url text, price numeric, owner_id uuid, owner_name text,
               qty int, amount numeric, kind text, versions text[], reveal_at timestamptz, item_removed boolean,
               removal_seen boolean, item_cleared boolean, off_list boolean)
language sql stable security definer set search_path = public as $$
  select i.id, i.name, i.url, i.price, o.id, coalesce(o.display_name, o.email),
         p.qty, p.amount, i.kind, p.versions, p.reveal_at, i.removed_at is not null, p.removal_seen_at is not null, i.cleared_at is not null,
         i.added_by is not null
  from public.purchases p
  join public.items i    on i.id = p.item_id
  join public.profiles o on o.id = i.owner_id
  where p.buyer_id = auth.uid()
  order by p.reveal_at, o.display_name
$$;

-- Dismiss the "they removed this item" flag.
create or replace function public.ack_removed(p_item uuid)
returns void language sql security definer set search_path = public as $$
  update public.purchases set removal_seen_at = now()
  where item_id = p_item and buyer_id = auth.uid()
$$;

-- Holder removes an item (soft delete, so buyers keep their record).
create or replace function public.remove_item(p_item uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  update public.items set removed_at = now()
  where id = p_item and owner_id = auth.uid() and added_by is null and removed_at is null;
  if not found then raise exception 'Item not found'; end if;
end $$;

-- Holder confirms a fully-revealed item as received, taking it off their list.
create or replace function public.clear_received(p_item uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v_qty int; v_received int;
begin
  select public.item_capacity(quantity, versions, versions_mode) into v_qty from public.items
  where id = p_item and owner_id = auth.uid() and added_by is null and kind = 'item' and removed_at is null and cleared_at is null;
  if not found then raise exception 'Item not found'; end if;
  select coalesce(sum(qty), 0) into v_received from public.purchases
  where item_id = p_item and reveal_at <= now();
  if v_received < v_qty then raise exception 'This item hasn''t been fully received yet'; end if;
  update public.items set cleared_at = now() where id = p_item;
end $$;

-- Holder clears a partly-received wish from the Received box (the rest stays on their list).
create or replace function public.ack_received(p_item uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v_received int;
begin
  if not exists (select 1 from public.items where id = p_item and owner_id = auth.uid() and added_by is null) then
    raise exception 'Item not found';
  end if;
  select coalesce(sum(qty), 0) into v_received from public.purchases where item_id = p_item and reveal_at <= now();
  update public.items set received_seen = v_received where id = p_item;
end $$;

-- When the holder renames colours/versions in place (same number of them), purchases follow the new names,
-- so a renamed colour that was already bought isn't shown as available again.
create or replace function public.remap_purchase_versions()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if old.versions is not null and new.versions is not null and old.versions is distinct from new.versions
     and cardinality(old.versions) = cardinality(new.versions) then
    update public.purchases p
    set versions = (select array_agg(coalesce(new.versions[array_position(old.versions, v)], v) order by ord)
                    from unnest(p.versions) with ordinality as t(v, ord))
    where p.item_id = new.id and p.versions is not null;
  end if;
  return new;
end $$;

create trigger items_remap_versions
  after update of versions on public.items
  for each row execute function public.remap_purchase_versions();

-- Keep-alive endpoint (stops the free project pausing). Returns nothing sensitive.
create or replace function public.ping()
returns int language plpgsql stable security definer set search_path = public as $$
begin
  perform 1 from public.profiles limit 1;
  return 1;
end $$;

-- Function privileges: signed-in users only (except ping).
revoke execute on all functions in schema public from public, anon, authenticated;
grant execute on function
  public.owner_list(), public.viewer_list(uuid), public.shared_with_me(), public.my_shares(),
  public.buy_item(uuid, int, timestamptz, numeric, text[]), public.unbuy_item(uuid), public.my_purchases(),
  public.add_off_list_gift(uuid, text, text, numeric, int, timestamptz, boolean),
  public.ack_removed(uuid), public.remove_item(uuid), public.clear_received(uuid), public.ack_received(uuid),
  public.my_email(), public.can_view(uuid), public.item_capacity(int, text[], text)
  to authenticated;
grant execute on function public.ping() to anon, authenticated;

-- =====================================================================
-- Added in update 004 (People hub, managed lists, New tags, photos).
-- Kept as its own section so a fresh install matches an upgraded one exactly.
-- =====================================================================
-- ---------- Profiles can now be managed lists (no sign-in of their own) ----

-- A managed list's profile has no auth account, so profiles no longer point at auth.users.
alter table public.profiles drop constraint if exists profiles_id_fkey;
alter table public.profiles alter column id set default gen_random_uuid();
alter table public.profiles alter column email drop not null;
alter table public.profiles
  add column managed_by       uuid references public.profiles(id) on delete cascade,  -- creator of a managed list
  add column claim_email      text check (claim_email = lower(claim_email) and claim_email like '%@%'),  -- hand-off pending
  add column claim_invited_at timestamptz;
alter table public.profiles add constraint profiles_managed_shape check (
  (managed_by is null and email is not null and claim_email is null)
  or (managed_by is not null and email is null and display_name is not null));

-- Deleting a sign-in still deletes that person's profile (what the old foreign key did).
create or replace function public.handle_deleted_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  delete from public.profiles where id = old.id and managed_by is null;
  return old;
end $$;
drop trigger if exists on_auth_user_deleted on auth.users;
create trigger on_auth_user_deleted
  after delete on auth.users
  for each row execute function public.handle_deleted_user();

-- Co-managers of a managed list, by email (they may not have signed up yet).
create table public.list_managers (
  list_id       uuid not null references public.profiles(id) on delete cascade,
  manager_email text not null check (manager_email = lower(manager_email) and manager_email like '%@%'),
  invited_at    timestamptz,
  created_at    timestamptz not null default now(),
  primary key (list_id, manager_email)
);
alter table public.list_managers enable row level security;
revoke all on public.list_managers from anon, authenticated;   -- reached only through functions

-- ---------- Sharing: optional name for the person, invite-email tracking --

alter table public.shares
  add column invite_name text check (char_length(invite_name) <= 60),
  add column invited_at  timestamptz;
grant insert (viewer_email, invite_name) on public.shares to authenticated;
grant update (invite_name) on public.shares to authenticated;
create policy shares_update on public.shares for update to authenticated
  using (owner_id = auth.uid()) with check (owner_id = auth.uid());

-- ---------- New items --------------------------------------------------

alter table public.items add column created_by uuid default auth.uid() references public.profiles(id) on delete set null;

-- When each person last opened each list.
create table public.list_seen (
  viewer_id uuid not null references public.profiles(id) on delete cascade,
  owner_id  uuid not null references public.profiles(id) on delete cascade,
  seen_at   timestamptz not null default now(),
  primary key (viewer_id, owner_id)
);
alter table public.list_seen enable row level security;
revoke all on public.list_seen from anon, authenticated;

-- ---------- Access helpers ---------------------------------------------

-- Am I a manager of this managed list (its creator, or a co-manager)?
create or replace function public.is_manager(p_list uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.profiles l
    where l.id = p_list and l.managed_by is not null and auth.uid() is not null
      and (l.managed_by = auth.uid()
           or exists (select 1 from public.list_managers m
                      where m.list_id = l.id and m.manager_email = public.my_email()))
  )
$$;

-- Everyone who manages a list: the creator plus co-managers who have signed up.
create or replace function public.list_manager_ids(p_list uuid)
returns setof uuid language sql stable security definer set search_path = public as $$
  select l.managed_by from public.profiles l where l.id = p_list and l.managed_by is not null
  union
  select p.id from public.list_managers m join public.profiles p on p.email = m.manager_email where m.list_id = p_list
$$;

-- Can I see this list? Shared with me directly; or it's a managed list and I manage it,
-- or I can see the list of anyone who manages it.
create or replace function public.can_view(p_owner uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.shares s where s.owner_id = p_owner and s.viewer_email = public.my_email())
      or public.is_manager(p_owner)
      or exists (select 1 from public.profiles l where l.id = p_owner and l.managed_by is not null
                 and exists (select 1 from public.shares s
                             where s.viewer_email = public.my_email()
                               and s.owner_id in (select public.list_manager_ids(l.id))))
$$;

-- Items: managers edit a managed list's wishes like their own.
drop policy items_owner_select on public.items;
drop policy items_owner_insert on public.items;
drop policy items_owner_update on public.items;
create policy items_owner_select on public.items for select to authenticated
  using ((owner_id = auth.uid() or public.is_manager(owner_id)) and added_by is null);
create policy items_owner_insert on public.items for insert to authenticated
  with check ((owner_id = auth.uid() or public.is_manager(owner_id)) and added_by is null
              and (created_by is null or created_by = auth.uid()));
create policy items_owner_update on public.items for update to authenticated
  using ((owner_id = auth.uid() or public.is_manager(owner_id)) and added_by is null)
  with check ((owner_id = auth.uid() or public.is_manager(owner_id)) and added_by is null);
grant insert (owner_id) on public.items to authenticated;

-- Holder (or a manager) removes an item.
create or replace function public.remove_item(p_item uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  update public.items set removed_at = now()
  where id = p_item and (owner_id = auth.uid() or public.is_manager(owner_id)) and added_by is null and removed_at is null;
  if not found then raise exception 'Item not found'; end if;
end $$;

-- Holder confirms a fully-received item. A manager can do it once it's fully bought (they see purchases anyway).
create or replace function public.clear_received(p_item uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v_item public.items%rowtype; v_qty int; v_got int; v_mgr boolean;
begin
  select * into v_item from public.items
  where id = p_item and added_by is null and kind = 'item' and removed_at is null and cleared_at is null;
  if not found then raise exception 'Item not found'; end if;
  v_mgr := v_item.owner_id is distinct from auth.uid() and public.is_manager(v_item.owner_id);
  if v_item.owner_id is distinct from auth.uid() and not v_mgr then raise exception 'Item not found'; end if;
  v_qty := public.item_capacity(v_item.quantity, v_item.versions, v_item.versions_mode);
  select coalesce(sum(qty), 0) into v_got from public.purchases
  where item_id = p_item and (v_mgr or reveal_at <= now());
  if v_got < v_qty then raise exception 'This item hasn''t been fully received yet'; end if;
  update public.items set cleared_at = now() where id = p_item;
end $$;

-- ---------- Managed lists ------------------------------------------------

create or replace function public.create_managed_list(p_name text, p_month int default null, p_day int default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  if auth.uid() is null then raise exception 'Please sign in again'; end if;
  if coalesce(trim(p_name), '') = '' then raise exception 'Add their name'; end if;
  if (select count(*) from public.profiles where managed_by = auth.uid()) >= 20 then raise exception 'That''s a lot of lists — 20 is the limit'; end if;
  insert into public.profiles (display_name, birthday_month, birthday_day, managed_by)
  values (trim(p_name), p_month, p_day, auth.uid()) returning id into v_id;
  return v_id;
end $$;

create or replace function public.update_managed_list(p_list uuid, p_name text, p_month int, p_day int)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_manager(p_list) then raise exception 'You don''t manage this list'; end if;
  if coalesce(trim(p_name), '') = '' then raise exception 'Add their name'; end if;
  update public.profiles set display_name = trim(p_name), birthday_month = p_month, birthday_day = p_day where id = p_list;
end $$;

-- Only the creator can delete it (buyers' records of gifts on it go too).
create or replace function public.delete_managed_list(p_list uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  delete from public.profiles where id = p_list and managed_by = auth.uid();
  if not found then raise exception 'Only the person who created this list can delete it'; end if;
end $$;

create or replace function public.add_manager(p_list uuid, p_email text)
returns void language plpgsql security definer set search_path = public as $$
declare v_email text := lower(trim(p_email));
begin
  if not exists (select 1 from public.profiles where id = p_list and managed_by = auth.uid()) then
    raise exception 'Only the person who created this list can add co-managers';
  end if;
  if v_email = public.my_email() then raise exception 'You already manage it'; end if;
  insert into public.list_managers (list_id, manager_email) values (p_list, v_email) on conflict do nothing;
end $$;

create or replace function public.remove_manager(p_list uuid, p_email text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.profiles where id = p_list and managed_by = auth.uid()) then
    raise exception 'Only the person who created this list can change co-managers';
  end if;
  delete from public.list_managers where list_id = p_list and manager_email = lower(p_email);
end $$;

-- Details for the "Manage" sheet: who manages it, hand-off status.
create or replace function public.managed_list_info(p_list uuid)
returns table (list_id uuid, display_name text, birthday_month int, birthday_day int, i_created boolean,
               creator_name text, managers jsonb, claim_email text, avatar_url text)
language plpgsql stable security definer set search_path = public as $$
#variable_conflict use_column
begin
  if not public.is_manager(p_list) then raise exception 'You don''t manage this list'; end if;
  return query
    select l.id, l.display_name, l.birthday_month, l.birthday_day, l.managed_by = auth.uid(),
           coalesce(c.display_name, c.email),
           coalesce((select jsonb_agg(jsonb_build_object('email', m.manager_email, 'name', p.display_name, 'joined', p.id is not null)
                                      order by m.created_at)
                     from public.list_managers m left join public.profiles p on p.email = m.manager_email
                     where m.list_id = l.id), '[]'::jsonb),
           l.claim_email, l.avatar_url
    from public.profiles l join public.profiles c on c.id = l.managed_by
    where l.id = p_list;
end $$;

-- Move a managed list onto a real account. Everyone who could see it keeps seeing it,
-- and its managers become ordinary viewers (from then on, the new owner can't see what's been bought).
create or replace function public.transfer_managed_list(p_list uuid, p_user uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v_list public.profiles%rowtype; v_email text;
begin
  select * into v_list from public.profiles where id = p_list and managed_by is not null for update;
  if not found then return; end if;
  select email into v_email from public.profiles where id = p_user;

  -- Viewers: managers themselves, plus everyone who can see any manager's list.
  insert into public.shares (owner_id, viewer_email)
  select distinct p_user, e from (
    select c.email as e from public.profiles c where c.id = v_list.managed_by
    union select m.manager_email from public.list_managers m where m.list_id = p_list
    union select s.viewer_email from public.shares s where s.owner_id in (select public.list_manager_ids(p_list))
  ) x where e is not null and e <> coalesce(v_email, '')
  on conflict do nothing;

  update public.items set owner_id = p_user where owner_id = p_list;
  insert into public.list_seen (viewer_id, owner_id, seen_at)
    select viewer_id, p_user, seen_at from public.list_seen where owner_id = p_list and viewer_id <> p_user
    on conflict (viewer_id, owner_id) do update set seen_at = greatest(public.list_seen.seen_at, excluded.seen_at);
  update public.profiles set
    display_name   = coalesce(display_name, v_list.display_name),
    birthday_month = coalesce(birthday_month, v_list.birthday_month),
    birthday_day   = coalesce(birthday_day, case when birthday_month is null then v_list.birthday_day end),
    avatar_url     = coalesce(avatar_url, v_list.avatar_url)
  where id = p_user;
  delete from public.profiles where id = p_list;  -- cascades managers + seen rows
end $$;

-- Hand a managed list over to the person themselves. If they already have an account it moves now;
-- otherwise it moves the moment they first sign in with that email.
create or replace function public.hand_off_list(p_list uuid, p_email text)
returns text language plpgsql security definer set search_path = public as $$
declare v_email text := lower(trim(coalesce(p_email, ''))); v_user uuid;
begin
  if not exists (select 1 from public.profiles where id = p_list and managed_by = auth.uid()) then
    raise exception 'Only the person who created this list can hand it over';
  end if;
  if v_email = '' then
    update public.profiles set claim_email = null, claim_invited_at = null where id = p_list;
    return 'cancelled';
  end if;
  if v_email not like '%@%' then raise exception 'Enter their email'; end if;
  if v_email = public.my_email() or exists (select 1 from public.list_managers where list_id = p_list and manager_email = v_email) then
    raise exception 'That''s one of the list''s managers — hand it to the person it''s for';
  end if;
  select id into v_user from public.profiles where email = v_email;
  if v_user is not null then
    perform public.transfer_managed_list(p_list, v_user);
    return 'moved';
  end if;
  update public.profiles set claim_email = v_email where id = p_list;
  return 'pending';
end $$;

-- New sign-ups: create the profile, and pick up any list handed over to this email.
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_list uuid;
begin
  insert into public.profiles (id, email) values (new.id, lower(new.email)) on conflict (id) do nothing;
  for v_list in select id from public.profiles where claim_email = lower(new.email) order by created_at loop
    perform public.transfer_managed_list(v_list, new.id);
  end loop;
  return new;
end $$;

-- ---------- Profile photos --------------------------------------------
-- Photos live in a public Storage bucket "avatars", one folder per profile.
alter table public.profiles add column avatar_url text check (char_length(avatar_url) <= 500);

-- May I change the photo in this folder? (mine, or a list I keep)
create or replace function public.can_edit_avatar(p_folder text)
returns boolean language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and (p_folder = auth.uid()::text
    or exists (select 1 from public.profiles l where l.id::text = p_folder and public.is_manager(l.id)))
$$;

create or replace function public.set_avatar(p_profile uuid, p_url text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.can_edit_avatar(p_profile::text) then raise exception 'You can''t change this photo'; end if;
  if p_url is not null and p_url !~ ('^https://[^/]+/storage/v1/object/public/avatars/' || p_profile::text || '/[A-Za-z0-9._-]+$') then
    raise exception 'That photo didn''t upload properly — try again';
  end if;
  update public.profiles set avatar_url = p_url where id = p_profile;
end $$;

do $storage$ begin
  if exists (select 1 from pg_namespace where nspname = 'storage') then
    insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    values ('avatars', 'avatars', true, 1048576, array['image/jpeg', 'image/png', 'image/webp'])
    on conflict (id) do nothing;
    execute $p$create policy avatars_insert on storage.objects for insert to authenticated
      with check (bucket_id = 'avatars' and public.can_edit_avatar((storage.foldername(name))[1]))$p$;
    execute $p$create policy avatars_update on storage.objects for update to authenticated
      using (bucket_id = 'avatars' and public.can_edit_avatar((storage.foldername(name))[1]))
      with check (bucket_id = 'avatars' and public.can_edit_avatar((storage.foldername(name))[1]))$p$;
    execute $p$create policy avatars_delete on storage.objects for delete to authenticated
      using (bucket_id = 'avatars' and public.can_edit_avatar((storage.foldername(name))[1]))$p$;
  end if;
end $storage$;

-- ---------- Lists, now with managed + new ------------------------------

drop function public.viewer_list(uuid);
create or replace function public.viewer_list(p_owner uuid)
returns table (id uuid, kind text, name text, size text, variant text, versions text[], versions_mode text,
               url text, price numeric, price_max numeric, notes text, quantity int, favourite boolean,
               created_at timestamptz, total_qty int, purchased_qty int, taken_versions text[],
               my_qty int, my_reveal_at timestamptz, my_amount numeric, my_versions text[], off_list boolean,
               is_new boolean)
language plpgsql stable security definer set search_path = public as $$
#variable_conflict use_column
declare v_since timestamptz;
begin
  if auth.uid() is null or p_owner = auth.uid() or not public.can_view(p_owner) then
    raise exception 'You don''t have access to this list';
  end if;
  -- "New" = added since I last opened this list (first visit: the past week).
  select seen_at into v_since from public.list_seen where viewer_id = auth.uid() and owner_id = p_owner;
  v_since := coalesce(v_since, now() - interval '7 days');
  return query
    select i.id, i.kind, i.name, i.size, i.variant, i.versions, i.versions_mode,
           i.url, i.price, i.price_max, i.notes, i.quantity, i.favourite, i.created_at,
           public.item_capacity(i.quantity, i.versions, i.versions_mode),
           coalesce((select sum(p.qty) from public.purchases p where p.item_id = i.id), 0)::int,
           (select array_agg(distinct v) from public.purchases p, unnest(p.versions) v where p.item_id = i.id),
           coalesce((select p.qty from public.purchases p where p.item_id = i.id and p.buyer_id = auth.uid()), 0)::int,
           (select p.reveal_at from public.purchases p where p.item_id = i.id and p.buyer_id = auth.uid()),
           (select p.amount from public.purchases p where p.item_id = i.id and p.buyer_id = auth.uid()),
           (select p.versions from public.purchases p where p.item_id = i.id and p.buyer_id = auth.uid()),
           i.added_by is not null,
           i.added_by is null and i.created_at > v_since and i.created_by is distinct from auth.uid()
    from public.items i
    where i.owner_id = p_owner and i.removed_at is null and i.cleared_at is null
      and (i.added_by is null or i.added_by = auth.uid() or i.off_list_visible)
    order by i.created_at desc;
end $$;

-- I opened this list: new tags clear next time.
create or replace function public.mark_seen(p_owner uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or not public.can_view(p_owner) then return; end if;
  insert into public.list_seen (viewer_id, owner_id, seen_at) values (auth.uid(), p_owner, now())
  on conflict (viewer_id, owner_id) do update set seen_at = now();
end $$;

drop function public.shared_with_me();
create or replace function public.shared_with_me()
returns table (owner_id uuid, display_name text, email text, birthday_month int, birthday_day int, item_count int,
               new_count int, managed boolean, i_manage boolean, managed_by_name text, shared_back boolean, avatar_url text)
language sql stable security definer set search_path = public as $$
  with lists as (
    select p.* from public.profiles p
    where p.id <> coalesce(auth.uid(), p.id) and public.can_view(p.id)
  )
  select l.id, l.display_name, l.email, l.birthday_month, l.birthday_day,
         (select count(*) from public.items i
          where i.owner_id = l.id and i.added_by is null and i.removed_at is null and i.cleared_at is null)::int,
         (select count(*) from public.items i
          where i.owner_id = l.id and i.added_by is null and i.removed_at is null and i.cleared_at is null
            and i.created_by is distinct from auth.uid()
            and i.created_at > coalesce((select ls.seen_at from public.list_seen ls
                                         where ls.viewer_id = auth.uid() and ls.owner_id = l.id), now() - interval '7 days'))::int,
         l.managed_by is not null,
         public.is_manager(l.id),
         (select coalesce(c.display_name, c.email) from public.profiles c where c.id = l.managed_by),
         l.email is not null and exists (select 1 from public.shares s where s.owner_id = auth.uid() and s.viewer_email = l.email),
         l.avatar_url
  from lists l
  order by coalesce(l.display_name, l.email)
$$;

drop function public.my_shares();
create or replace function public.my_shares()
returns table (viewer_email text, display_name text, joined boolean, invite_name text, invited_at timestamptz, shares_with_me boolean, avatar_url text)
language sql stable security definer set search_path = public as $$
  select s.viewer_email, p.display_name, p.id is not null, s.invite_name, s.invited_at,
         p.id is not null and exists (select 1 from public.shares b where b.owner_id = p.id and b.viewer_email = public.my_email()),
         p.avatar_url
  from public.shares s left join public.profiles p on p.email = s.viewer_email
  where s.owner_id = auth.uid()
  order by s.created_at
$$;

-- Name to suggest during first-time setup (whatever the person who invited me called me).
create or replace function public.suggested_name()
returns text language sql stable security definer set search_path = public as $$
  select s.invite_name from public.shares s
  where s.viewer_email = public.my_email() and s.invite_name is not null
  order by s.created_at limit 1
$$;

-- Used by the send-invite email function: checks the invite is real, rate-limits it,
-- and returns the names for the email. kind: 'share' | 'manager' | 'handoff'.
create or replace function public.claim_invite_send(p_email text, p_kind text default 'share', p_list uuid default null)
returns table (inviter_name text, inviter_email text, invitee_name text, list_name text, invitee_joined boolean)
language plpgsql security definer set search_path = public as $$
declare v_email text := lower(trim(p_email)); v_last timestamptz; v_list_name text; v_invitee text;
begin
  if auth.uid() is null then raise exception 'Please sign in again'; end if;
  if p_kind = 'share' then
    select invited_at, invite_name into v_last, v_invitee from public.shares where owner_id = auth.uid() and viewer_email = v_email;
    if not found then raise exception 'Add them first'; end if;
  elsif p_kind = 'manager' then
    if not public.is_manager(p_list) then raise exception 'You don''t manage this list'; end if;
    select invited_at into v_last from public.list_managers where list_id = p_list and manager_email = v_email;
    if not found then raise exception 'Add them as a co-manager first'; end if;
  elsif p_kind = 'handoff' then
    select claim_invited_at into v_last from public.profiles where id = p_list and managed_by = auth.uid() and claim_email = v_email;
    if not found then raise exception 'Hand the list over first'; end if;
  else
    raise exception 'Unknown invite';
  end if;
  if v_last > now() - interval '2 minutes' then raise exception 'Invite already sent — try again in a couple of minutes'; end if;
  if (select count(*) from public.shares where owner_id = auth.uid() and invited_at > now() - interval '1 day') >= 30 then
    raise exception 'That''s a lot of invites for one day — try again tomorrow';
  end if;

  if p_kind = 'share' then update public.shares set invited_at = now() where owner_id = auth.uid() and viewer_email = v_email;
  elsif p_kind = 'manager' then update public.list_managers set invited_at = now() where list_id = p_list and manager_email = v_email;
  else update public.profiles set claim_invited_at = now() where id = p_list;
  end if;
  if p_list is not null then select display_name into v_list_name from public.profiles where id = p_list; end if;

  return query
    select coalesce(me.display_name, me.email), me.email,
           coalesce(v_invitee, (select display_name from public.profiles where email = v_email)),
           v_list_name, exists (select 1 from public.profiles where email = v_email)
    from public.profiles me where me.id = auth.uid();
end $$;

-- my_purchases: managed list names come from display_name (they have no email).
-- (unchanged definition already uses coalesce(display_name, email))

-- ---------- Privileges for everything above ------------------------------
revoke execute on function
  public.is_manager(uuid), public.list_manager_ids(uuid), public.transfer_managed_list(uuid, uuid),
  public.handle_deleted_user(), public.create_managed_list(text, int, int), public.update_managed_list(uuid, text, int, int),
  public.delete_managed_list(uuid), public.add_manager(uuid, text), public.remove_manager(uuid, text),
  public.managed_list_info(uuid), public.hand_off_list(uuid, text), public.viewer_list(uuid), public.mark_seen(uuid),
  public.shared_with_me(), public.my_shares(), public.suggested_name(), public.claim_invite_send(text, text, uuid),
  public.can_edit_avatar(text), public.set_avatar(uuid, text)
  from public, anon;
grant execute on function
  public.is_manager(uuid), public.create_managed_list(text, int, int), public.update_managed_list(uuid, text, int, int),
  public.delete_managed_list(uuid), public.add_manager(uuid, text), public.remove_manager(uuid, text),
  public.managed_list_info(uuid), public.hand_off_list(uuid, text), public.viewer_list(uuid), public.mark_seen(uuid),
  public.shared_with_me(), public.my_shares(), public.suggested_name(), public.claim_invite_send(text, text, uuid),
  public.list_manager_ids(uuid), public.can_edit_avatar(text), public.set_avatar(uuid, text)
  to authenticated;
revoke execute on function public.transfer_managed_list(uuid, uuid), public.handle_deleted_user() from authenticated;

notify pgrst, 'reload schema';

-- =====================================================================
-- Added in update 005 ("No thanks" to sharing back, hiding a list).
-- =====================================================================
-- Per-person choices about someone else's list. Only ever affects what *you* see:
-- the other person is never told, and nothing about their sharing changes.
create table public.list_prefs (
  viewer_id            uuid not null references public.profiles(id) on delete cascade,
  owner_id             uuid not null references public.profiles(id) on delete cascade,
  hidden               boolean not null default false,  -- hidden from my People
  share_back_dismissed boolean not null default false,  -- I said "No thanks" to sharing mine back
  primary key (viewer_id, owner_id)
);
alter table public.list_prefs enable row level security;
revoke all on public.list_prefs from anon, authenticated;   -- reached only through functions

create or replace function public.hide_list(p_owner uuid, p_hidden boolean)
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or not public.can_view(p_owner) then raise exception 'You don''t have access to this list'; end if;
  insert into public.list_prefs (viewer_id, owner_id, hidden) values (auth.uid(), p_owner, coalesce(p_hidden, false))
  on conflict (viewer_id, owner_id) do update set hidden = excluded.hidden;
end $$;

create or replace function public.dismiss_share_back(p_owner uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or not public.can_view(p_owner) then raise exception 'You don''t have access to this list'; end if;
  insert into public.list_prefs (viewer_id, owner_id, share_back_dismissed) values (auth.uid(), p_owner, true)
  on conflict (viewer_id, owner_id) do update set share_back_dismissed = true;
end $$;

-- Hand-off keeps everyone's hide / no-thanks choices.
create or replace function public.transfer_managed_list(p_list uuid, p_user uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v_list public.profiles%rowtype; v_email text;
begin
  select * into v_list from public.profiles where id = p_list and managed_by is not null for update;
  if not found then return; end if;
  select email into v_email from public.profiles where id = p_user;

  -- Viewers: managers themselves, plus everyone who can see any manager's list.
  insert into public.shares (owner_id, viewer_email)
  select distinct p_user, e from (
    select c.email as e from public.profiles c where c.id = v_list.managed_by
    union select m.manager_email from public.list_managers m where m.list_id = p_list
    union select s.viewer_email from public.shares s where s.owner_id in (select public.list_manager_ids(p_list))
  ) x where e is not null and e <> coalesce(v_email, '')
  on conflict do nothing;

  update public.items set owner_id = p_user where owner_id = p_list;
  insert into public.list_seen (viewer_id, owner_id, seen_at)
    select viewer_id, p_user, seen_at from public.list_seen where owner_id = p_list and viewer_id <> p_user
    on conflict (viewer_id, owner_id) do update set seen_at = greatest(public.list_seen.seen_at, excluded.seen_at);
  insert into public.list_prefs (viewer_id, owner_id, hidden, share_back_dismissed)
    select viewer_id, p_user, hidden, share_back_dismissed from public.list_prefs where owner_id = p_list and viewer_id <> p_user
    on conflict (viewer_id, owner_id) do nothing;
  update public.profiles set
    display_name   = coalesce(display_name, v_list.display_name),
    birthday_month = coalesce(birthday_month, v_list.birthday_month),
    birthday_day   = coalesce(birthday_day, case when birthday_month is null then v_list.birthday_day end),
    avatar_url     = coalesce(avatar_url, v_list.avatar_url)
  where id = p_user;
  delete from public.profiles where id = p_list;  -- cascades managers + seen rows
end $$;

drop function public.shared_with_me();
create or replace function public.shared_with_me()
returns table (owner_id uuid, display_name text, email text, birthday_month int, birthday_day int, item_count int,
               new_count int, managed boolean, i_manage boolean, managed_by_name text, shared_back boolean, avatar_url text,
               share_back_dismissed boolean, hidden boolean)
language sql stable security definer set search_path = public as $$
  with lists as (
    select p.* from public.profiles p
    where p.id <> coalesce(auth.uid(), p.id) and public.can_view(p.id)
  )
  select l.id, l.display_name, l.email, l.birthday_month, l.birthday_day,
         (select count(*) from public.items i
          where i.owner_id = l.id and i.added_by is null and i.removed_at is null and i.cleared_at is null)::int,
         (select count(*) from public.items i
          where i.owner_id = l.id and i.added_by is null and i.removed_at is null and i.cleared_at is null
            and i.created_by is distinct from auth.uid()
            and i.created_at > coalesce((select ls.seen_at from public.list_seen ls
                                         where ls.viewer_id = auth.uid() and ls.owner_id = l.id), now() - interval '7 days'))::int,
         l.managed_by is not null,
         public.is_manager(l.id),
         (select coalesce(c.display_name, c.email) from public.profiles c where c.id = l.managed_by),
         l.email is not null and exists (select 1 from public.shares s where s.owner_id = auth.uid() and s.viewer_email = l.email),
         l.avatar_url,
         coalesce(lp.share_back_dismissed, false),
         coalesce(lp.hidden, false)
  from lists l
  left join public.list_prefs lp on lp.viewer_id = auth.uid() and lp.owner_id = l.id
  order by coalesce(l.display_name, l.email)
$$;

revoke execute on function public.hide_list(uuid, boolean), public.dismiss_share_back(uuid), public.shared_with_me() from public, anon;
grant execute on function public.hide_list(uuid, boolean), public.dismiss_share_back(uuid), public.shared_with_me() to authenticated;
revoke execute on function public.transfer_managed_list(uuid, uuid) from public, anon, authenticated;

notify pgrst, 'reload schema';

-- =====================================================================
-- Added in update 006 (linked lists: "Who's this list for?").
-- A list someone keeps for you can be linked to your own account, once you accept.
-- It becomes your Wishlist (holder rules: no purchases, never who), and the people who
-- kept it stay on as co-managers who can edit and see what's bought. You approve any new
-- co-manager and can remove anyone. Replaces "hand over".
-- =====================================================================

-- ---------- Data ---------------------------------------------------------
-- profiles.claim_email (on a managed list) = the person it's for. link_state says where that stands.
alter table public.profiles add column link_state text check (link_state in ('pending', 'declined'));
update public.profiles set link_state = 'pending' where claim_email is not null;   -- old hand-offs become requests
alter table public.profiles add constraint profiles_link_shape check ((link_state is null) = (claim_email is null));

-- Co-managers can now be on a real person's list. There, a new one waits for that person's approval.
alter table public.list_managers
  add column pending  boolean not null default false,
  add column added_by uuid references public.profiles(id) on delete set null;

-- ---------- Access helpers -----------------------------------------------

-- Am I a manager of this list? Its creator (managed list) or an approved co-manager. Never the list's own person.
create or replace function public.is_manager(p_list uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.profiles l
    where l.id = p_list and auth.uid() is not null and l.id <> auth.uid()
      and (l.managed_by = auth.uid()
           or exists (select 1 from public.list_managers m
                      where m.list_id = l.id and m.manager_email = public.my_email() and not m.pending))
  )
$$;

-- Everyone who keeps a list: the creator (managed list) plus approved co-managers who have signed up.
create or replace function public.list_manager_ids(p_list uuid)
returns setof uuid language sql stable security definer set search_path = public as $$
  select l.managed_by from public.profiles l where l.id = p_list and l.managed_by is not null
  union
  select p.id from public.list_managers m join public.profiles p on p.email = m.manager_email
  where m.list_id = p_list and not m.pending and p.id <> p_list
$$;

-- Can I see this list as a shopper? Shared with me; or I keep it; or I can see the list of someone who keeps it.
-- The person a managed list is for never can (from the moment they're asked, and if they say no thanks).
create or replace function public.can_view(p_owner uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and p_owner <> auth.uid()
    and not exists (select 1 from public.profiles l
                    where l.id = p_owner and l.managed_by is not null and l.claim_email = public.my_email())
    and (exists (select 1 from public.shares s where s.owner_id = p_owner and s.viewer_email = public.my_email())
         or public.is_manager(p_owner)
         or exists (select 1 from public.shares s
                    where s.viewer_email = public.my_email()
                      and s.owner_id in (select public.list_manager_ids(p_owner))))
$$;

-- Holder confirms a fully-received item. On a managed list a manager can do it once it's fully bought.
-- On a linked list only the person can: a co-manager clearing it early would give the gift away.
create or replace function public.clear_received(p_item uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v_item public.items%rowtype; v_qty int; v_got int; v_mgr boolean;
begin
  select * into v_item from public.items
  where id = p_item and added_by is null and kind = 'item' and removed_at is null and cleared_at is null;
  if not found then raise exception 'Item not found'; end if;
  v_mgr := v_item.owner_id is distinct from auth.uid() and public.is_manager(v_item.owner_id)
           and exists (select 1 from public.profiles where id = v_item.owner_id and managed_by is not null);
  if v_item.owner_id is distinct from auth.uid() and not v_mgr then raise exception 'Item not found'; end if;
  v_qty := public.item_capacity(v_item.quantity, v_item.versions, v_item.versions_mode);
  select coalesce(sum(qty), 0) into v_got from public.purchases
  where item_id = p_item and (v_mgr or reveal_at <= now());
  if v_got < v_qty then raise exception 'This item hasn''t been fully received yet'; end if;
  update public.items set cleared_at = now() where id = p_item;
end $$;

-- Name, birthday and photo: managers change these only on a managed list. On a linked list they're the person's own.
create or replace function public.update_managed_list(p_list uuid, p_name text, p_month int, p_day int)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_manager(p_list) or not exists (select 1 from public.profiles where id = p_list and managed_by is not null) then
    raise exception 'You don''t manage this list';
  end if;
  if coalesce(trim(p_name), '') = '' then raise exception 'Add their name'; end if;
  update public.profiles set display_name = trim(p_name), birthday_month = p_month, birthday_day = p_day where id = p_list;
end $$;

create or replace function public.can_edit_avatar(p_folder text)
returns boolean language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and (p_folder = auth.uid()::text
    or exists (select 1 from public.profiles l where l.id::text = p_folder and l.managed_by is not null and public.is_manager(l.id)))
$$;

-- ---------- Co-managers ----------------------------------------------------

-- Managed list: its creator adds co-managers. Linked list: any co-manager can ask; the person approves.
create or replace function public.add_manager(p_list uuid, p_email text)
returns void language plpgsql security definer set search_path = public as $$
declare v_email text := lower(trim(p_email)); v_list public.profiles%rowtype;
begin
  select * into v_list from public.profiles where id = p_list;
  if not found or (v_list.managed_by is not null and v_list.managed_by is distinct from auth.uid())
     or (v_list.managed_by is null and not public.is_manager(p_list)) then
    raise exception 'Only the person who created this list can add co-managers';
  end if;
  if v_email not like '%@%' then raise exception 'Enter their email'; end if;
  if v_email = public.my_email() then raise exception 'You already manage it'; end if;
  if v_email = v_list.email then raise exception 'That''s % — it''s already their list', v_list.display_name; end if;
  if v_email = v_list.claim_email then raise exception 'That''s who the list is for — they can add wishes once they accept'; end if;
  insert into public.list_managers (list_id, manager_email, pending, added_by)
  values (p_list, v_email, v_list.managed_by is null, auth.uid()) on conflict do nothing;
end $$;

-- Managed list: the creator decides; anyone can step away. Linked list: the person decides; anyone can step
-- away; whoever asked for a co-manager can cancel that request before it's approved.
create or replace function public.remove_manager(p_list uuid, p_email text)
returns void language plpgsql security definer set search_path = public as $$
declare v_email text := lower(trim(p_email)); v_list public.profiles%rowtype; v_row public.list_managers%rowtype;
begin
  select * into v_list from public.profiles where id = p_list;
  select * into v_row from public.list_managers where list_id = p_list and manager_email = v_email;
  if not found then return; end if;
  if v_list.managed_by is not null then
    if v_list.managed_by is distinct from auth.uid() and v_email <> public.my_email() then
      raise exception 'Only the person who created this list can change co-managers';
    end if;
  elsif not (p_list = auth.uid()
             or (v_email = public.my_email() and public.is_manager(p_list))
             or (v_row.pending and v_row.added_by = auth.uid())) then
    raise exception 'It''s their list — only they can remove a co-manager';
  end if;
  delete from public.list_managers where list_id = p_list and manager_email = v_email;
end $$;

-- Who keeps my own list (approved only).
create or replace function public.my_keepers()
returns table (email text, name text, avatar_url text)
language sql stable security definer set search_path = public as $$
  select m.manager_email, p.display_name, p.avatar_url
  from public.list_managers m left join public.profiles p on p.email = m.manager_email
  where m.list_id = auth.uid() and not m.pending
  order by m.created_at
$$;

-- Details for the "Manage" sheet. Works for managed lists and for linked lists I help keep.
drop function public.managed_list_info(uuid);
create or replace function public.managed_list_info(p_list uuid)
returns table (list_id uuid, display_name text, birthday_month int, birthday_day int, i_created boolean,
               creator_name text, managers jsonb, claim_email text, for_email text, link_state text,
               linked_email text, avatar_url text)
language plpgsql stable security definer set search_path = public as $$
#variable_conflict use_column
begin
  if not public.is_manager(p_list) then raise exception 'You don''t manage this list'; end if;
  return query
    select l.id, l.display_name, l.birthday_month, l.birthday_day,
           case when l.managed_by is null then true else l.managed_by = auth.uid() end,
           coalesce(c.display_name, c.email),
           coalesce((select jsonb_agg(jsonb_build_object('email', m.manager_email, 'name', p.display_name,
                                                         'joined', p.id is not null, 'pending', m.pending)
                                      order by m.created_at)
                     from public.list_managers m left join public.profiles p on p.email = m.manager_email
                     where m.list_id = l.id), '[]'::jsonb),
           l.claim_email, l.claim_email, l.link_state,
           case when l.managed_by is null then l.email end,
           l.avatar_url
    from public.profiles l left join public.profiles c on c.id = l.managed_by
    where l.id = p_list;
end $$;

-- ---------- Linking --------------------------------------------------------

-- Move a managed list onto the person's account. Their wishes move over; everyone who kept the list
-- stays on as a co-manager, so everyone who could see it still can (through them).
create or replace function public.transfer_managed_list(p_list uuid, p_user uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v_list public.profiles%rowtype; v_email text;
begin
  select * into v_list from public.profiles where id = p_list and managed_by is not null for update;
  if not found then return; end if;
  select email into v_email from public.profiles where id = p_user;

  insert into public.list_managers (list_id, manager_email, added_by)
  select distinct p_user, e, v_list.managed_by from (
    select c.email as e from public.profiles c where c.id = v_list.managed_by
    union select m.manager_email from public.list_managers m where m.list_id = p_list and not m.pending
  ) x where e is not null and e <> coalesce(v_email, '')
  on conflict (list_id, manager_email) do update set pending = false;

  update public.items set owner_id = p_user where owner_id = p_list;
  insert into public.list_seen (viewer_id, owner_id, seen_at)
    select viewer_id, p_user, seen_at from public.list_seen where owner_id = p_list and viewer_id <> p_user
    on conflict (viewer_id, owner_id) do update set seen_at = greatest(public.list_seen.seen_at, excluded.seen_at);
  insert into public.list_prefs (viewer_id, owner_id, hidden, share_back_dismissed)
    select viewer_id, p_user, hidden, share_back_dismissed from public.list_prefs where owner_id = p_list and viewer_id <> p_user
    on conflict (viewer_id, owner_id) do nothing;
  update public.profiles set
    display_name   = coalesce(display_name, v_list.display_name),
    birthday_month = coalesce(birthday_month, v_list.birthday_month),
    birthday_day   = coalesce(birthday_day, case when birthday_month is null then v_list.birthday_day end),
    avatar_url     = coalesce(avatar_url, v_list.avatar_url)
  where id = p_user;
  delete from public.profiles where id = p_list;  -- cascades its managers, seen + prefs rows
end $$;

-- Ask the person a managed list is for to take it as their own. Nothing moves until they accept.
-- Empty email cancels. Returns 'asked' (they're on the app), 'invited' (not yet) or 'cancelled'.
create or replace function public.link_list(p_list uuid, p_email text)
returns text language plpgsql security definer set search_path = public as $$
declare v_email text := lower(trim(coalesce(p_email, '')));
begin
  if not exists (select 1 from public.profiles where id = p_list and managed_by = auth.uid()) then
    raise exception 'Only the person who created this list can link it';
  end if;
  if v_email = '' then
    update public.profiles set claim_email = null, link_state = null, claim_invited_at = null where id = p_list;
    return 'cancelled';
  end if;
  if v_email not like '%@%' then raise exception 'Enter their email'; end if;
  if v_email = public.my_email() or exists (select 1 from public.list_managers where list_id = p_list and manager_email = v_email) then
    raise exception 'That''s one of the list''s managers — enter the email of the person it''s for';
  end if;
  update public.profiles
  set claim_invited_at = case when claim_email = v_email then claim_invited_at end, claim_email = v_email, link_state = 'pending'
  where id = p_list;
  return case when exists (select 1 from public.profiles where email = v_email) then 'asked' else 'invited' end;
end $$;

-- What's waiting on me: lists someone keeps for me, and new co-managers for my list.
create or replace function public.my_requests()
returns table (kind text, list_id uuid, email text, name text, from_name text, item_count int)
language sql stable security definer set search_path = public as $$
  select 'link', l.id, null::text, l.display_name, coalesce(c.display_name, c.email),
         (select count(*) from public.items i
          where i.owner_id = l.id and i.added_by is null and i.removed_at is null and i.cleared_at is null)::int
  from public.profiles l join public.profiles c on c.id = l.managed_by
  where auth.uid() is not null and l.claim_email = public.my_email() and l.link_state = 'pending'
  union all
  select 'helper', null::uuid, m.manager_email, coalesce(p.display_name, m.manager_email), coalesce(a.display_name, a.email), null::int
  from public.list_managers m
  left join public.profiles p on p.email = m.manager_email
  left join public.profiles a on a.id = m.added_by
  where m.list_id = auth.uid() and m.pending
$$;

create or replace function public.answer_request(p_kind text, p_list uuid, p_email text, p_accept boolean)
returns text language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Please sign in again'; end if;
  if p_kind = 'link' then
    if not exists (select 1 from public.profiles where id = p_list and managed_by is not null
                   and claim_email = public.my_email() and link_state = 'pending') then
      raise exception 'That request is no longer open';
    end if;
    if p_accept then perform public.transfer_managed_list(p_list, auth.uid()); return 'linked'; end if;
    update public.profiles set link_state = 'declined' where id = p_list;   -- stays theirs, still hidden from me
    return 'declined';
  elsif p_kind = 'helper' then
    if not exists (select 1 from public.list_managers where list_id = auth.uid() and manager_email = lower(p_email) and pending) then
      raise exception 'That request is no longer open';
    end if;
    if p_accept then
      update public.list_managers set pending = false where list_id = auth.uid() and manager_email = lower(p_email);
      return 'accepted';
    end if;
    delete from public.list_managers where list_id = auth.uid() and manager_email = lower(p_email);
    return 'declined';
  end if;
  raise exception 'Unknown request';
end $$;

-- Hand-off is replaced by linking (which needs the person to accept).
drop function public.hand_off_list(uuid, text);

-- New sign-ups: just the profile. Any list waiting for them shows up as a request to accept.
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, email) values (new.id, lower(new.email)) on conflict (id) do nothing;
  return new;
end $$;

-- The invite email for a list someone keeps for you.
create or replace function public.claim_invite_send(p_email text, p_kind text default 'share', p_list uuid default null)
returns table (inviter_name text, inviter_email text, invitee_name text, list_name text, invitee_joined boolean)
language plpgsql security definer set search_path = public as $$
declare v_email text := lower(trim(p_email)); v_last timestamptz; v_list_name text; v_invitee text;
begin
  if auth.uid() is null then raise exception 'Please sign in again'; end if;
  if p_kind = 'share' then
    select invited_at, invite_name into v_last, v_invitee from public.shares where owner_id = auth.uid() and viewer_email = v_email;
    if not found then raise exception 'Add them first'; end if;
  elsif p_kind = 'manager' then
    if not public.is_manager(p_list) then raise exception 'You don''t manage this list'; end if;
    select invited_at into v_last from public.list_managers where list_id = p_list and manager_email = v_email and not pending;
    if not found then raise exception 'Add them as a co-manager first'; end if;
  elsif p_kind = 'handoff' then
    select claim_invited_at into v_last from public.profiles
    where id = p_list and managed_by = auth.uid() and claim_email = v_email and link_state = 'pending';
    if not found then raise exception 'Ask them to accept the list first'; end if;
  else
    raise exception 'Unknown invite';
  end if;
  if v_last > now() - interval '2 minutes' then raise exception 'Invite already sent — try again in a couple of minutes'; end if;
  if (select count(*) from public.shares where owner_id = auth.uid() and invited_at > now() - interval '1 day') >= 30 then
    raise exception 'That''s a lot of invites for one day — try again tomorrow';
  end if;

  if p_kind = 'share' then update public.shares set invited_at = now() where owner_id = auth.uid() and viewer_email = v_email;
  elsif p_kind = 'manager' then update public.list_managers set invited_at = now() where list_id = p_list and manager_email = v_email;
  else update public.profiles set claim_invited_at = now() where id = p_list;
  end if;
  if p_list is not null then select display_name into v_list_name from public.profiles where id = p_list; end if;

  return query
    select coalesce(me.display_name, me.email), me.email,
           coalesce(v_invitee, (select display_name from public.profiles where email = v_email)),
           v_list_name, exists (select 1 from public.profiles where email = v_email)
    from public.profiles me where me.id = auth.uid();
end $$;

-- ---------- People ---------------------------------------------------------
-- New: linked (a real person's list I can see through those who keep it), direct (they share it with me
-- themselves). Kept-by name covers linked lists. If someone keeps my list, they already see it: no share-back prompt.
drop function public.shared_with_me();
create or replace function public.shared_with_me()
returns table (owner_id uuid, display_name text, email text, birthday_month int, birthday_day int, item_count int,
               new_count int, managed boolean, i_manage boolean, managed_by_name text, shared_back boolean, avatar_url text,
               share_back_dismissed boolean, hidden boolean, linked boolean, direct boolean)
language sql stable security definer set search_path = public as $$
  with lists as (
    select p.* from public.profiles p
    where p.id <> coalesce(auth.uid(), p.id) and public.can_view(p.id)
  )
  select l.id, l.display_name, l.email, l.birthday_month, l.birthday_day,
         (select count(*) from public.items i
          where i.owner_id = l.id and i.added_by is null and i.removed_at is null and i.cleared_at is null)::int,
         (select count(*) from public.items i
          where i.owner_id = l.id and i.added_by is null and i.removed_at is null and i.cleared_at is null
            and i.created_by is distinct from auth.uid()
            and i.created_at > coalesce((select ls.seen_at from public.list_seen ls
                                         where ls.viewer_id = auth.uid() and ls.owner_id = l.id), now() - interval '7 days'))::int,
         l.managed_by is not null,
         public.is_manager(l.id),
         coalesce((select coalesce(c.display_name, c.email) from public.profiles c where c.id = l.managed_by),
                  (select coalesce(p.display_name, p.email) from public.list_managers m join public.profiles p on p.email = m.manager_email
                   where m.list_id = l.id and not m.pending order by m.created_at limit 1)),
         l.email is not null and (exists (select 1 from public.shares s where s.owner_id = auth.uid() and s.viewer_email = l.email)
                                  or exists (select 1 from public.list_managers m where m.list_id = auth.uid() and m.manager_email = l.email and not m.pending)),
         l.avatar_url,
         coalesce(lp.share_back_dismissed, false),
         coalesce(lp.hidden, false),
         l.managed_by is null and exists (select 1 from public.list_managers m where m.list_id = l.id and not m.pending),
         exists (select 1 from public.shares s where s.owner_id = l.id and s.viewer_email = public.my_email())
  from lists l
  left join public.list_prefs lp on lp.viewer_id = auth.uid() and lp.owner_id = l.id
  order by coalesce(l.display_name, l.email)
$$;

-- ---------- Privileges -----------------------------------------------------
revoke execute on function
  public.is_manager(uuid), public.list_manager_ids(uuid), public.can_view(uuid), public.clear_received(uuid),
  public.update_managed_list(uuid, text, int, int), public.can_edit_avatar(text),
  public.add_manager(uuid, text), public.remove_manager(uuid, text), public.my_keepers(), public.managed_list_info(uuid),
  public.transfer_managed_list(uuid, uuid), public.link_list(uuid, text), public.my_requests(),
  public.answer_request(text, uuid, text, boolean), public.handle_new_user(), public.claim_invite_send(text, text, uuid),
  public.shared_with_me()
  from public, anon;
grant execute on function
  public.is_manager(uuid), public.list_manager_ids(uuid), public.can_view(uuid), public.clear_received(uuid),
  public.update_managed_list(uuid, text, int, int), public.can_edit_avatar(text),
  public.add_manager(uuid, text), public.remove_manager(uuid, text), public.my_keepers(), public.managed_list_info(uuid),
  public.link_list(uuid, text), public.my_requests(), public.answer_request(text, uuid, text, boolean),
  public.claim_invite_send(text, text, uuid), public.shared_with_me()
  to authenticated;
revoke execute on function public.transfer_managed_list(uuid, uuid), public.handle_new_user() from authenticated;

notify pgrst, 'reload schema';

-- =====================================================================
-- Added in update 007 (why a wish was removed).
-- Removing a wish asks "I got it" or "I don't want it anymore". "Got it" can say who gave it
-- (someone who can see the list, "I bought it myself", "Someone else", or skipped).
-- Buyers are told what happened to what they bought: the person got it from them (received early),
-- got it elsewhere (possible duplicate, never says from whom), marked it received without saying,
-- or doesn't want it anymore. Nothing about purchases is ever shown to the person removing it:
-- the call returns the same thing whatever was bought.
-- A partial "got it" (some of a quantity) lowers the quantity; the rest stays on the list.
-- =====================================================================

-- ---------- Data ---------------------------------------------------------
alter table public.items add column removal_reason text check (removal_reason in ('received', 'unwanted'));

-- What the person says they got, and from whom. Read only through the functions below.
create table public.item_receipts (
  id         uuid primary key default gen_random_uuid(),
  item_id    uuid not null references public.items(id) on delete cascade,
  qty        int  not null check (qty >= 1),
  from_kind  text check (from_kind in ('person', 'self', 'other')),   -- null = they skipped the question
  from_id    uuid references public.profiles(id) on delete set null,  -- set when from_kind = 'person'
  created_at timestamptz not null default now(),
  constraint receipts_from_shape check ((from_kind = 'person') = (from_id is not null))
);
create index item_receipts_item_idx on public.item_receipts(item_id);
alter table public.item_receipts enable row level security;
revoke all on public.item_receipts from public, anon, authenticated;

-- ---------- Helpers ------------------------------------------------------

-- The person said this buyer gave it: their purchase is settled and stops counting toward what's still to buy.
create or replace function public.purchase_delivered(p_item uuid, p_buyer uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.item_receipts r where r.item_id = p_item and r.from_kind = 'person' and r.from_id = p_buyer)
$$;

-- Everyone who can see a list as a shopper (same rules as can_view): shared with them, they keep it,
-- or they can see the list of someone who keeps it. Real accounts only; never the person it's for.
create or replace function public.list_giver_ids(p_list uuid)
returns setof uuid language sql stable security definer set search_path = public as $$
  select distinct v.id from public.profiles v
  where v.managed_by is null and v.id <> p_list
    and not exists (select 1 from public.profiles l where l.id = p_list and l.managed_by is not null and l.claim_email = v.email)
    and (exists (select 1 from public.shares s where s.owner_id = p_list and s.viewer_email = v.email)
         or v.id in (select public.list_manager_ids(p_list))
         or exists (select 1 from public.shares s where s.viewer_email = v.email and s.owner_id in (select public.list_manager_ids(p_list))))
$$;

-- Who could have given something on this list, for the "Who gave it?" question. Everyone who can
-- see the list, listed alike, so it hints at nothing about purchases.
create or replace function public.list_givers(p_list uuid)
returns table (id uuid, name text, avatar_url text)
language plpgsql stable security definer set search_path = public as $$
#variable_conflict use_column
begin
  if auth.uid() is null or (p_list <> auth.uid() and not public.is_manager(p_list)) then
    raise exception 'You don''t have access to this list';
  end if;
  return query
    select p.id, coalesce(p.display_name, p.email), p.avatar_url
    from public.profiles p where p.id in (select public.list_giver_ids(p_list))
    order by coalesce(p.display_name, p.email);
end $$;

-- ---------- Removing a wish ------------------------------------------------

drop function public.remove_item(uuid);
create or replace function public.remove_item(p_item uuid, p_reason text default null, p_from text default null, p_qty int default null)
returns text language plpgsql security definer set search_path = public as $$
declare
  v_item public.items%rowtype; v_all int; v_qty int; v_kind text; v_from uuid;
begin
  select * into v_item from public.items
  where id = p_item and (owner_id = auth.uid() or public.is_manager(owner_id)) and added_by is null
    and removed_at is null and cleared_at is null
  for update;
  if not found then raise exception 'Item not found'; end if;
  if p_reason is not null and p_reason not in ('received', 'unwanted') then raise exception 'Pick a reason'; end if;

  if p_reason = 'received' then
    if p_from is null or p_from = '' then v_kind := null;
    elsif p_from in ('self', 'other') then v_kind := p_from;
    else
      begin v_from := p_from::uuid; exception when others then raise exception 'Pick who gave it'; end;
      if v_from not in (select public.list_giver_ids(v_item.owner_id)) then raise exception 'Pick who gave it'; end if;
      v_kind := 'person';
    end if;
    v_all := public.item_capacity(v_item.quantity, v_item.versions, v_item.versions_mode);
    v_qty := case when v_item.versions is not null or v_item.kind = 'gift_card' then v_all
                  else least(greatest(coalesce(p_qty, v_all), 1), v_all) end;
    insert into public.item_receipts (item_id, qty, from_kind, from_id) values (p_item, v_qty, v_kind, v_from);
    if v_qty < v_all then
      update public.items set quantity = quantity - v_qty where id = p_item;  -- the rest stays on the list
      return 'partial';
    end if;
  end if;

  update public.items set removed_at = now(), removal_reason = p_reason where id = p_item;
  return 'removed';
end $$;

-- ---------- Purchases that were settled don't count toward what's left ----

create or replace function public.owner_list()
returns table (id uuid, kind text, name text, size text, variant text, versions text[], versions_mode text,
               url text, price numeric, price_max numeric, notes text, quantity int, favourite boolean,
               created_at timestamptz, total_qty int, received_qty int, received_versions text[], received_seen int)
language sql stable security definer set search_path = public as $$
  select i.id, i.kind, i.name, i.size, i.variant, i.versions, i.versions_mode,
         i.url, i.price, i.price_max, i.notes, i.quantity, i.favourite, i.created_at,
         public.item_capacity(i.quantity, i.versions, i.versions_mode),
         coalesce((select sum(p.qty) from public.purchases p
                   where p.item_id = i.id and p.reveal_at <= now() and not public.purchase_delivered(p.item_id, p.buyer_id)), 0)::int,
         (select array_agg(distinct v) from public.purchases p, unnest(p.versions) v
          where p.item_id = i.id and p.reveal_at <= now() and not public.purchase_delivered(p.item_id, p.buyer_id)),
         i.received_seen
  from public.items i
  where i.owner_id = auth.uid() and i.added_by is null and i.removed_at is null and i.cleared_at is null
  order by i.created_at desc
$$;

create or replace function public.viewer_list(p_owner uuid)
returns table (id uuid, kind text, name text, size text, variant text, versions text[], versions_mode text,
               url text, price numeric, price_max numeric, notes text, quantity int, favourite boolean,
               created_at timestamptz, total_qty int, purchased_qty int, taken_versions text[],
               my_qty int, my_reveal_at timestamptz, my_amount numeric, my_versions text[], off_list boolean,
               is_new boolean)
language plpgsql stable security definer set search_path = public as $$
#variable_conflict use_column
declare v_since timestamptz;
begin
  if auth.uid() is null or p_owner = auth.uid() or not public.can_view(p_owner) then
    raise exception 'You don''t have access to this list';
  end if;
  select seen_at into v_since from public.list_seen where viewer_id = auth.uid() and owner_id = p_owner;
  v_since := coalesce(v_since, now() - interval '7 days');
  return query
    with live as (
      select p.* from public.purchases p
      join public.items i2 on i2.id = p.item_id
      where i2.owner_id = p_owner and not public.purchase_delivered(p.item_id, p.buyer_id)
    )
    select i.id, i.kind, i.name, i.size, i.variant, i.versions, i.versions_mode,
           i.url, i.price, i.price_max, i.notes, i.quantity, i.favourite, i.created_at,
           public.item_capacity(i.quantity, i.versions, i.versions_mode),
           coalesce((select sum(p.qty) from live p where p.item_id = i.id), 0)::int,
           (select array_agg(distinct v) from live p, unnest(p.versions) v where p.item_id = i.id),
           coalesce((select p.qty from live p where p.item_id = i.id and p.buyer_id = auth.uid()), 0)::int,
           (select p.reveal_at from live p where p.item_id = i.id and p.buyer_id = auth.uid()),
           (select p.amount from live p where p.item_id = i.id and p.buyer_id = auth.uid()),
           (select p.versions from live p where p.item_id = i.id and p.buyer_id = auth.uid()),
           i.added_by is not null,
           i.added_by is null and i.created_at > v_since and i.created_by is distinct from auth.uid()
    from public.items i
    where i.owner_id = p_owner and i.removed_at is null and i.cleared_at is null
      and (i.added_by is null or i.added_by = auth.uid() or i.off_list_visible)
    order by i.created_at desc;
end $$;

create or replace function public.buy_item(p_item uuid, p_qty int, p_reveal timestamptz,
                                           p_amount numeric default null, p_versions text[] default null)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_item     public.items%rowtype;
  v_others   int;
  v_qty      int := p_qty;
  v_versions text[] := null;
  v_taken    text[];
begin
  if auth.uid() is null then raise exception 'Please sign in again'; end if;
  select * into v_item from public.items where id = p_item for update;
  if not found or v_item.removed_at is not null or v_item.cleared_at is not null then
    raise exception 'This item is no longer on the list';
  end if;
  if v_item.owner_id = auth.uid() then raise exception 'You can''t buy from your own list'; end if;
  if v_item.added_by is not null and v_item.added_by <> auth.uid() then
    raise exception 'Someone already got this as an off-list gift';
  end if;
  if not public.can_view(v_item.owner_id) then raise exception 'You don''t have access to this list'; end if;
  if p_reveal is null then raise exception 'Pick a reveal date'; end if;
  if p_amount is not null and p_amount < 0 then raise exception 'Amount can''t be negative'; end if;
  -- They already said they got one from me: that record stays as it is.
  if public.purchase_delivered(p_item, auth.uid()) then
    raise exception 'They already have the one you gave. To give another, record it as an off-list gift.';
  end if;

  if v_item.kind = 'gift_card' then
    v_qty := 1;
  elsif v_item.versions is not null then
    select array_agg(distinct v) into v_versions from unnest(p_versions) v where v is not null;
    if v_versions is null then raise exception 'Pick which one you got'; end if;
    if not (v_versions <@ v_item.versions) then raise exception 'That version isn''t on the list'; end if;
    select coalesce(array_agg(distinct v), '{}') into v_taken
    from public.purchases p, unnest(p.versions) v
    where p.item_id = p_item and p.buyer_id <> auth.uid() and not public.purchase_delivered(p.item_id, p.buyer_id);
    if v_item.versions_mode = 'any' then
      if cardinality(v_versions) <> 1 then raise exception 'Pick just one'; end if;
      if cardinality(v_taken) > 0 then raise exception 'Someone already got this'; end if;
    elsif v_versions && v_taken then
      raise exception 'Someone already got %', array_to_string(array(select unnest(v_versions) intersect select unnest(v_taken)), ', ');
    end if;
    v_qty := cardinality(v_versions);
  else
    if v_qty is null or v_qty < 1 then raise exception 'Quantity must be at least 1'; end if;
    select coalesce(sum(qty), 0) into v_others
    from public.purchases p where p.item_id = p_item and p.buyer_id <> auth.uid() and not public.purchase_delivered(p.item_id, p.buyer_id);
    if v_others + v_qty > v_item.quantity then
      raise exception 'Only % left to buy', greatest(v_item.quantity - v_others, 0);
    end if;
  end if;

  insert into public.purchases (item_id, buyer_id, qty, amount, versions, reveal_at)
  values (p_item, auth.uid(), v_qty, p_amount, v_versions, p_reveal)
  on conflict (item_id, buyer_id) do update
    set qty = excluded.qty, amount = excluded.amount, versions = excluded.versions, reveal_at = excluded.reveal_at;
end $$;

create or replace function public.clear_received(p_item uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v_item public.items%rowtype; v_qty int; v_got int; v_mgr boolean;
begin
  select * into v_item from public.items
  where id = p_item and added_by is null and kind = 'item' and removed_at is null and cleared_at is null;
  if not found then raise exception 'Item not found'; end if;
  v_mgr := v_item.owner_id is distinct from auth.uid() and public.is_manager(v_item.owner_id)
           and exists (select 1 from public.profiles where id = v_item.owner_id and managed_by is not null);
  if v_item.owner_id is distinct from auth.uid() and not v_mgr then raise exception 'Item not found'; end if;
  v_qty := public.item_capacity(v_item.quantity, v_item.versions, v_item.versions_mode);
  select coalesce(sum(qty), 0) into v_got from public.purchases p
  where p.item_id = p_item and (v_mgr or p.reveal_at <= now()) and not public.purchase_delivered(p.item_id, p.buyer_id);
  if v_got < v_qty then raise exception 'This item hasn''t been fully received yet'; end if;
  update public.items set cleared_at = now() where id = p_item;
end $$;

create or replace function public.ack_received(p_item uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v_received int;
begin
  if not exists (select 1 from public.items where id = p_item and owner_id = auth.uid() and added_by is null) then
    raise exception 'Item not found';
  end if;
  select coalesce(sum(qty), 0) into v_received from public.purchases p
  where p.item_id = p_item and p.reveal_at <= now() and not public.purchase_delivered(p.item_id, p.buyer_id);
  update public.items set received_seen = v_received where id = p_item;
end $$;

-- ---------- What buyers are told ---------------------------------------------
-- outcome: delivered (they got it from you) · elsewhere (got it from someone else or themselves: possible duplicate)
--          · unsure (marked received, didn't say who) · unwanted · removed (no reason given, older removals)
--          · partial_elsewhere (they got some, and what's still bought is more than what's still wanted)
drop function public.my_purchases();
create or replace function public.my_purchases()
returns table (item_id uuid, item_name text, item_url text, price numeric, owner_id uuid, owner_name text,
               qty int, amount numeric, kind text, versions text[], reveal_at timestamptz, item_removed boolean,
               removal_seen boolean, item_cleared boolean, off_list boolean, outcome text, still_wanted int)
language sql stable security definer set search_path = public as $$
  with x as (
    select p.*, i.name, i.url, i.price, i.kind, i.owner_id, i.removed_at, i.removal_reason, i.cleared_at, i.added_by,
           i.quantity, i.versions as item_versions, i.versions_mode,
           public.purchase_delivered(p.item_id, p.buyer_id) as delivered,
           exists (select 1 from public.item_receipts r where r.item_id = p.item_id) as has_receipts,
           exists (select 1 from public.item_receipts r where r.item_id = p.item_id and r.from_kind is not null) as named,
           greatest(i.removed_at, (select max(r.created_at) from public.item_receipts r where r.item_id = p.item_id)) as changed_at,
           (select coalesce(sum(q.qty), 0) from public.purchases q
            where q.item_id = p.item_id and not public.purchase_delivered(q.item_id, q.buyer_id)) as live_qty
    from public.purchases p join public.items i on i.id = p.item_id
    where p.buyer_id = auth.uid()
  )
  select x.item_id, x.name, x.url, x.price, o.id, coalesce(o.display_name, o.email),
         x.qty, x.amount, x.kind, x.versions, x.reveal_at, x.removed_at is not null,
         x.removal_seen_at is not null and (x.changed_at is null or x.removal_seen_at >= x.changed_at),
         x.cleared_at is not null, x.added_by is not null,
         case when x.delivered then 'delivered'
              when x.removed_at is not null then
                case x.removal_reason when 'unwanted' then 'unwanted'
                                      when 'received' then case when x.named then 'elsewhere' else 'unsure' end
                                      else 'removed' end
              when x.has_receipts and x.live_qty > public.item_capacity(x.quantity, x.item_versions, x.versions_mode) then 'partial_elsewhere'
         end,
         public.item_capacity(x.quantity, x.item_versions, x.versions_mode)
  from x join public.profiles o on o.id = x.owner_id
  order by x.reveal_at, o.display_name
$$;

-- ---------- Privileges -----------------------------------------------------
revoke execute on function
  public.purchase_delivered(uuid, uuid), public.list_giver_ids(uuid), public.list_givers(uuid),
  public.remove_item(uuid, text, text, int), public.owner_list(), public.viewer_list(uuid),
  public.buy_item(uuid, int, timestamptz, numeric, text[]), public.clear_received(uuid), public.ack_received(uuid), public.my_purchases()
  from public, anon;
revoke execute on function public.purchase_delivered(uuid, uuid), public.list_giver_ids(uuid) from authenticated;
grant execute on function
  public.list_givers(uuid), public.remove_item(uuid, text, text, int), public.owner_list(), public.viewer_list(uuid),
  public.buy_item(uuid, int, timestamptz, numeric, text[]), public.clear_received(uuid), public.ack_received(uuid), public.my_purchases()
  to authenticated;

notify pgrst, 'reload schema';
