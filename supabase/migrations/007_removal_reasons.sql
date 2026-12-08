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
