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
  variant    text check (char_length(variant) <= 160),   -- colour or version
  url        text check (url is null or url ~* '^https?://'),
  price      numeric(10,2) check (price is null or price >= 0),
  price_max  numeric(10,2) check (price_max is null or (price is not null and price_max > price)),
  notes      text check (char_length(notes) <= 500),
  favourite  boolean not null default false,          -- "I really want this"
  quantity   int  not null default 1 check (quantity between 1 and 99),
  created_at timestamptz not null default now(),
  removed_at timestamptz,   -- holder took it off their list (kept so buyers' records survive)
  cleared_at timestamptz,   -- holder confirmed "received" after the reveal date
  -- Off-list gifts: recorded by a buyer on someone's list. The holder never sees these.
  added_by   uuid references public.profiles(id) on delete cascade,
  off_list_visible boolean not null default true  -- other viewers can see it (to avoid duplicates)
);
create index items_owner_idx on public.items(owner_id);

create table public.purchases (
  id              uuid primary key default gen_random_uuid(),
  item_id         uuid not null references public.items(id) on delete cascade,
  buyer_id        uuid not null references public.profiles(id) on delete cascade,
  qty             int  not null check (qty >= 1),
  amount          numeric(10,2) check (amount is null or amount >= 0),  -- what the buyer paid / gave (total)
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
grant insert (kind, name, size, variant, url, price, price_max, notes, quantity, favourite) on public.items to authenticated;
grant update (kind, name, size, variant, url, price, price_max, notes, quantity, favourite) on public.items to authenticated;
grant select on public.purchases to authenticated;

-- ---------- App functions -------------------------------------------

-- The holder's own list. received_qty only counts purchases past their reveal date.
create or replace function public.owner_list()
returns table (id uuid, kind text, name text, size text, variant text, url text, price numeric, price_max numeric,
               notes text, quantity int, favourite boolean, created_at timestamptz, received_qty int)
language sql stable security definer set search_path = public as $$
  select i.id, i.kind, i.name, i.size, i.variant, i.url, i.price, i.price_max, i.notes, i.quantity, i.favourite, i.created_at,
         coalesce((select sum(p.qty) from public.purchases p
                   where p.item_id = i.id and p.reveal_at <= now()), 0)::int
  from public.items i
  where i.owner_id = auth.uid() and i.added_by is null and i.removed_at is null and i.cleared_at is null
  order by i.created_at desc
$$;

-- Someone else's list, as a viewer. Shows totals purchased, never who.
create or replace function public.viewer_list(p_owner uuid)
returns table (id uuid, kind text, name text, size text, variant text, url text, price numeric, price_max numeric,
               notes text, quantity int, favourite boolean, created_at timestamptz,
               purchased_qty int, my_qty int, my_reveal_at timestamptz, my_amount numeric, off_list boolean)
language plpgsql stable security definer set search_path = public as $$
#variable_conflict use_column
begin
  if auth.uid() is null or p_owner = auth.uid() or not public.can_view(p_owner) then
    raise exception 'You don''t have access to this list';
  end if;
  return query
    select i.id, i.kind, i.name, i.size, i.variant, i.url, i.price, i.price_max, i.notes, i.quantity, i.favourite, i.created_at,
           coalesce((select sum(p.qty) from public.purchases p where p.item_id = i.id), 0)::int,
           coalesce((select p.qty from public.purchases p where p.item_id = i.id and p.buyer_id = auth.uid()), 0)::int,
           (select p.reveal_at from public.purchases p where p.item_id = i.id and p.buyer_id = auth.uid()),
           (select p.amount from public.purchases p where p.item_id = i.id and p.buyer_id = auth.uid()),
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
create or replace function public.buy_item(p_item uuid, p_qty int, p_reveal timestamptz, p_amount numeric default null)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_item   public.items%rowtype;
  v_others int;
  v_qty    int := p_qty;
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
  else
    if v_qty is null or v_qty < 1 then raise exception 'Quantity must be at least 1'; end if;
    select coalesce(sum(qty), 0) into v_others
    from public.purchases where item_id = p_item and buyer_id <> auth.uid();
    if v_others + v_qty > v_item.quantity then
      raise exception 'Only % left to buy', greatest(v_item.quantity - v_others, 0);
    end if;
  end if;

  insert into public.purchases (item_id, buyer_id, qty, amount, reveal_at)
  values (p_item, auth.uid(), v_qty, p_amount, p_reveal)
  on conflict (item_id, buyer_id) do update set qty = excluded.qty, amount = excluded.amount, reveal_at = excluded.reveal_at;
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
               qty int, amount numeric, kind text, reveal_at timestamptz, item_removed boolean, removal_seen boolean,
               item_cleared boolean, off_list boolean)
language sql stable security definer set search_path = public as $$
  select i.id, i.name, i.url, i.price, o.id, coalesce(o.display_name, o.email),
         p.qty, p.amount, i.kind, p.reveal_at, i.removed_at is not null, p.removal_seen_at is not null, i.cleared_at is not null,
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
  select quantity into v_qty from public.items
  where id = p_item and owner_id = auth.uid() and added_by is null and kind = 'item' and removed_at is null and cleared_at is null;
  if not found then raise exception 'Item not found'; end if;
  select coalesce(sum(qty), 0) into v_received from public.purchases
  where item_id = p_item and reveal_at <= now();
  if v_received < v_qty then raise exception 'This item hasn''t been fully received yet'; end if;
  update public.items set cleared_at = now() where id = p_item;
end $$;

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
  public.buy_item(uuid, int, timestamptz, numeric), public.unbuy_item(uuid), public.my_purchases(),
  public.add_off_list_gift(uuid, text, text, numeric, int, timestamptz, boolean),
  public.ack_removed(uuid), public.remove_item(uuid), public.clear_received(uuid),
  public.my_email(), public.can_view(uuid)
  to authenticated;
grant execute on function public.ping() to anon, authenticated;
