-- =====================================================================
-- Wrapped — update 002: several colours / versions per wish
-- For a database that was set up with the original schema.sql.
-- Paste this whole file into Supabase > SQL Editor > New query > Run. Run it once.
-- (A brand-new project doesn't need this: schema.sql already includes it.)
-- =====================================================================

begin;

-- New columns
alter table public.items
  add column versions text[] check (versions is null or cardinality(versions) between 2 and 10),
  add column versions_mode text not null default 'any' check (versions_mode in ('all', 'any')),
  add constraint versions_single_qty check (versions is null or quantity = 1);
alter table public.purchases add column versions text[];

grant insert (versions, versions_mode) on public.items to authenticated;
grant update (versions, versions_mode) on public.items to authenticated;

-- Functions whose inputs/outputs change are dropped and recreated
drop function public.owner_list();
drop function public.viewer_list(uuid);
drop function public.my_purchases();
drop function public.buy_item(uuid, int, timestamptz, numeric);

create or replace function public.item_capacity(p_quantity int, p_versions text[], p_mode text)
returns int language sql immutable as $$
  select case when p_versions is null then p_quantity
              when p_mode = 'all' then cardinality(p_versions)
              else 1 end
$$;

create or replace function public.owner_list()
returns table (id uuid, kind text, name text, size text, variant text, versions text[], versions_mode text,
               url text, price numeric, price_max numeric, notes text, quantity int, favourite boolean,
               created_at timestamptz, total_qty int, received_qty int, received_versions text[])
language sql stable security definer set search_path = public as $$
  select i.id, i.kind, i.name, i.size, i.variant, i.versions, i.versions_mode,
         i.url, i.price, i.price_max, i.notes, i.quantity, i.favourite, i.created_at,
         public.item_capacity(i.quantity, i.versions, i.versions_mode),
         coalesce((select sum(p.qty) from public.purchases p
                   where p.item_id = i.id and p.reveal_at <= now()), 0)::int,
         (select array_agg(distinct v) from public.purchases p, unnest(p.versions) v
          where p.item_id = i.id and p.reveal_at <= now())
  from public.items i
  where i.owner_id = auth.uid() and i.added_by is null and i.removed_at is null and i.cleared_at is null
  order by i.created_at desc
$$;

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

-- Signed-in users only
revoke execute on function
  public.item_capacity(int, text[], text), public.owner_list(), public.viewer_list(uuid),
  public.buy_item(uuid, int, timestamptz, numeric, text[]), public.my_purchases(), public.clear_received(uuid)
  from public, anon;
grant execute on function
  public.item_capacity(int, text[], text), public.owner_list(), public.viewer_list(uuid),
  public.buy_item(uuid, int, timestamptz, numeric, text[]), public.my_purchases(), public.clear_received(uuid)
  to authenticated;

-- Tell the API to pick up the new functions right away
notify pgrst, 'reload schema';

commit;
