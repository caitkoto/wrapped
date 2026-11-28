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
