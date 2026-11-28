-- =====================================================================
-- Wrapped — update 005: "No thanks" to sharing back, and hiding someone's list.
-- Run after 004. Paste into Supabase > SQL Editor > New query > Run. Run it once.
-- =====================================================================

begin;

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
commit;
