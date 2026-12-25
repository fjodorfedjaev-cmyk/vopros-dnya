-- Миграция avatars_02_seen_by_name (25.12.2026, выкладка 20261225a).
-- Своя картинка на аватарке видна всем участникам, кто видит ник человека, кроме блокировок (в обе стороны: can_see).
-- Было: только тем, кому виден профиль (profile_visible: друзья, компания, заявки, старые — старым).
-- Меняются три функции: avatar_paths (пути для сайта), avatar_can_read (политика хранилища — кому дать ссылку на час),
-- report_content (жаловаться на картинку может тот, кто её видит). Удалённые аккаунты, убранные модератором и заменённые
-- картинки не видны, как и раньше. Данные не меняются. Откат — 02_seen_by_name_rollback.sql.

create or replace function public.avatar_can_read(p_path text)
 returns boolean language sql stable security definer set search_path to ''
as $$
  select exists (
    select 1 from public.avatar_files f join public.profiles p on p.id = f.user_id
     where f.path = p_path and f.purged_at is null and (
       (f.removed_at is null and p.deleted_at is null and p.avatar_path = f.path and public.is_member() and public.can_see(f.user_id))
       or (public.is_moderator() and exists (select 1 from public.reports r where r.target_kind = 'avatar' and r.target_id = f.path))))
$$;

create or replace function public.avatar_paths(p_users uuid[])
 returns table (user_id uuid, path text) language sql stable security definer set search_path to ''
as $$
  select p.id, p.avatar_path from public.profiles p
   where public.is_member() and p.id = any (p_users[1:300]) and p.avatar_path is not null and p.deleted_at is null and public.can_see(p.id)
$$;

create or replace function public.report_content(p_kind text, p_target text, p_reason text, p_note text default null)
 returns text language plpgsql security definer set search_path to ''
as $$
declare me uuid := auth.uid(); v_note text := nullif(trim(coalesce(p_note, '')), ''); p record; n integer;
begin
  if p_kind is distinct from 'avatar' then return public.report_content_v1(p_kind, p_target, p_reason, p_note); end if;
  if not public.is_member() then raise exception 'not_member'; end if;
  if p_reason is null or p_reason not in ('spam', 'abuse', 'nsfw', 'personal', 'other') then raise exception 'report_bad_reason'; end if;
  if v_note is not null and char_length(v_note) > 300 then raise exception 'report_note_long'; end if;
  perform pg_advisory_xact_lock(hashtext('report:' || me::text));
  select count(*) into n from public.reports r where r.reporter = me and r.created_at > now() - interval '24 hours';
  if n >= 10 then raise exception 'report_limit'; end if;
  begin select * into p from public.profiles x where x.id = p_target::uuid; exception when others then raise exception 'report_not_found'; end;
  if p.id is null then raise exception 'report_not_found'; end if;
  if p.id = me then raise exception 'report_self'; end if;
  if p.deleted_at is not null then raise exception 'report_deleted'; end if;
  if p.avatar_path is null or not public.can_see(p.id) then raise exception 'report_not_found'; end if;
  insert into public.reports (reporter, target_kind, target_id, target_user, reason, note, snapshot)
  values (me, 'avatar', p.avatar_path, p.id, p_reason, v_note, jsonb_build_object('name', p.display_name, 'color', p.color, 'avatar_path', p.avatar_path))
  on conflict (reporter, target_kind, target_id) do nothing;
  if not found then raise exception 'report_duplicate'; end if;
  return 'ok';
end $$;

revoke all on function public.avatar_can_read(text) from public, anon;
revoke all on function public.avatar_paths(uuid[]) from public, anon;
revoke all on function public.report_content(text, text, text, text) from public, anon;
grant execute on function public.avatar_can_read(text) to authenticated;
grant execute on function public.avatar_paths(uuid[]) to authenticated;
grant execute on function public.report_content(text, text, text, text) to authenticated;
