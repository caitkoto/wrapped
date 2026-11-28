-- =====================================================================
-- Wrapped — update 004: People hub + invite emails, lists you manage for
-- someone else, and "New" tags on items.
-- Run after 003. Paste into Supabase > SQL Editor > New query > Run. Run it once.
-- =====================================================================

begin;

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
commit;
