-- =====================================================================
-- Wrapped — update 003: clear partly-received wishes; renamed colours keep their purchases
-- Run after 002. Paste into Supabase > SQL Editor > New query > Run. Run it once.
-- =====================================================================

begin;

alter table public.items add column received_seen int not null default 0;

drop function public.owner_list();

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

revoke execute on function public.owner_list(), public.ack_received(uuid) from public, anon;
grant execute on function public.owner_list(), public.ack_received(uuid) to authenticated;
revoke execute on function public.remap_purchase_versions() from public, anon, authenticated;

notify pgrst, 'reload schema';

commit;
