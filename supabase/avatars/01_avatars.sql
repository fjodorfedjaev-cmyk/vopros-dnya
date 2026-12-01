-- Миграция avatars_01_avatars (01.12.2026): своя картинка на аватарку.
--
-- Как устроено (простыми словами):
-- * Сайт обрезает картинку до квадрата 256×256 и перекодирует (данные съёмки стираются). Файл принимает только Edge Function
--   `avatar`: проверяет вход, тип по содержимому (JPEG / PNG / WebP), размер до 2 МБ, ещё раз вычищает метаданные и кладёт
--   файл в закрытое хранилище `avatars` (папка = номер человека, имя файла — случайное). Напрямую писать в хранилище сайт не может:
--   политик на запись нет, пишет только функция (service role).
-- * Кто видит: картинку отдаёт хранилище по временной ссылке (1 час), а ссылку можно получить только на файл, который сейчас стоит
--   аватаркой у человека, чей профиль тебе виден (`profile_visible`: друзья, заявки, компания, старые — старым; блокировки внутри).
--   Свою — всегда; модератору — картинки из жалоб. Путь к файлу сайт узнаёт только через `avatar_paths` (та же проверка).
-- * Смена — не больше `avatar_changes_per_day` (3) загрузок за сутки. Ограниченный аккаунт загружать не может (вернуть стандартную — может).
--   После «Убрать аватарку» модератором — `avatar_ban_days` (7) дней без загрузки (`avatar_bans`).
-- * Файлы не стираются сразу: заменённый / убранный / при удалении аккаунта помечается в `avatar_files`, и раз в 10 минут
--   pg_cron зовёт функцию `avatar` (action purge), она стирает их из хранилища. Файл из жалобы живёт, пока жалоба открыта и ещё
--   `avatar_report_keep_days` (90) дней после решения — чтобы модератор видел, что было. Удаление аккаунта стирает всё сразу (в течение 10 минут).
-- * Жалоба `report_content('avatar', <номер человека>, причина)`: в жалобе запоминается путь к файлу (target_id). Модератор:
--   `mod_decide(..., 'avatar_remove')` — у человека стандартная аватарка, 7 дней без загрузки, запись в журнале решений.
--   report_content / mod_decide / mod_reports — обёртки: аватарки обрабатывают сами, остальное передают старым версиям (*_v1).

-- 1. Настройки
insert into public.app_settings (key, value) values
  ('avatar_changes_per_day', '3'), ('avatar_ban_days', '7'), ('avatar_max_bytes', '2097152'), ('avatar_report_keep_days', '90')
on conflict (key) do nothing;

-- 2. Текущая своя картинка (путь в хранилище; пусто — стандартная: смайлик или буква). Сайту столбец напрямую не выдан.
alter table public.profiles add column if not exists avatar_path text;
-- Чтение профилей сайту — только прежние 10 столбцов (раньше право было на всю таблицу: новый столбец стал бы виден сам).
revoke select on public.profiles from authenticated;
grant select (id, display_name, color, avatar, zodiac, created_at, deleted_at, tag, answer_visibility, visibility_chosen) on public.profiles to authenticated;
-- Удалять строки профилей сайту не нужно (удаление аккаунта — функция delete_my_account; правила RLS на удаление и так нет) — право убираем.
revoke delete on public.profiles from authenticated, anon;

-- 3. Все загруженные файлы (для лимита, жалоб и стирания) и запреты на загрузку
create table if not exists public.avatar_files (
  id bigserial primary key,
  user_id uuid not null references public.profiles(id),
  path text not null unique,
  bytes integer,
  mime text,
  created_at timestamptz not null default now(),
  removed_at timestamptz,
  removed_reason text check (removed_reason in ('replaced', 'reset', 'moderator', 'account_deleted')),
  purged_at timestamptz
);
create index if not exists avatar_files_user_idx on public.avatar_files (user_id, created_at);
alter table public.avatar_files enable row level security;
revoke all on public.avatar_files from public, anon, authenticated;
revoke all on sequence public.avatar_files_id_seq from public, anon, authenticated;

create table if not exists public.avatar_bans (
  user_id uuid primary key references public.profiles(id),
  until timestamptz not null,
  report_id bigint,
  created_by uuid,
  created_at timestamptz not null default now()
);
alter table public.avatar_bans enable row level security;
revoke all on public.avatar_bans from public, anon, authenticated;

-- 4. Хранилище: закрытое, до 2 МБ, только картинки
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('avatars', 'avatars', false, 2097152, array['image/webp', 'image/jpeg', 'image/png'])
on conflict (id) do update set public = false, file_size_limit = 2097152, allowed_mime_types = array['image/webp', 'image/jpeg', 'image/png'];

-- Можно ли этому человеку (auth.uid()) получить ссылку на файл
create or replace function public.avatar_can_read(p_path text)
 returns boolean language sql stable security definer set search_path to ''
as $$
  select exists (
    select 1 from public.avatar_files f join public.profiles p on p.id = f.user_id
     where f.path = p_path and f.purged_at is null and (
       (f.removed_at is null and p.deleted_at is null and p.avatar_path = f.path and public.is_member() and public.profile_visible(f.user_id))
       or (public.is_moderator() and exists (select 1 from public.reports r where r.target_kind = 'avatar' and r.target_id = f.path))))
$$;
revoke all on function public.avatar_can_read(text) from public, anon;
grant execute on function public.avatar_can_read(text) to authenticated;

drop policy if exists "avatars: read visible" on storage.objects;
create policy "avatars: read visible" on storage.objects for select to authenticated
  using (bucket_id = 'avatars' and public.avatar_can_read(name));

-- 5. Проверки перед загрузкой (зовёт Edge Function с номером человека из его входа). Ошибки — коды для сайта.
create or replace function public.avatar_begin(p_user uuid)
 returns void language plpgsql stable security definer set search_path to '' as $$
declare n integer; b timestamptz;
begin
  if p_user is null or not exists (select 1 from public.profiles p where p.id = p_user and p.deleted_at is null) then raise exception 'not_member'; end if;
  if public.user_is_restricted(p_user) then raise exception 'restricted'; end if;
  select x.until into b from public.avatar_bans x where x.user_id = p_user;
  if b is not null and b > now() then raise exception 'avatar_banned'; end if;
  select count(*) into n from public.avatar_files f where f.user_id = p_user and f.created_at > now() - interval '24 hours';
  if n >= public.setting_num('avatar_changes_per_day', 3) then raise exception 'avatar_limit'; end if;
end $$;
revoke all on function public.avatar_begin(uuid) from public, anon, authenticated;

-- Файл уже лежит в хранилище — сделать его аватаркой (старый помечается на стирание). Только Edge Function.
create or replace function public.avatar_set(p_user uuid, p_path text, p_bytes integer, p_mime text)
 returns text language plpgsql security definer set search_path to '' as $$
declare old text;
begin
  perform pg_advisory_xact_lock(hashtext('avatar:' || p_user::text));
  perform public.avatar_begin(p_user);
  if p_path is null or split_part(p_path, '/', 1) <> p_user::text then raise exception 'avatar_bad_path'; end if;
  if p_bytes is null or p_bytes <= 0 or p_bytes > public.setting_num('avatar_max_bytes', 2097152) then raise exception 'avatar_too_big'; end if;
  if p_mime is null or p_mime not in ('image/webp', 'image/jpeg', 'image/png') then raise exception 'avatar_bad_type'; end if;
  select p.avatar_path into old from public.profiles p where p.id = p_user for update;
  insert into public.avatar_files (user_id, path, bytes, mime) values (p_user, p_path, p_bytes, p_mime);
  if old is not null then
    update public.avatar_files f set removed_at = now(), removed_reason = 'replaced' where f.path = old and f.removed_at is null;
  end if;
  update public.profiles p set avatar_path = p_path where p.id = p_user;
  return p_path;
end $$;
revoke all on function public.avatar_set(uuid, text, integer, text) from public, anon, authenticated;

-- 6. Для сайта
-- Своя картинка и можно ли сейчас загрузить новую (почему нет — код).
create or replace function public.avatar_status()
 returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare me uuid := auth.uid(); v_path text; n integer; b timestamptz; lim numeric := public.setting_num('avatar_changes_per_day', 3); why text;
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  select p.avatar_path into v_path from public.profiles p where p.id = me;
  select count(*) into n from public.avatar_files f where f.user_id = me and f.created_at > now() - interval '24 hours';
  select x.until into b from public.avatar_bans x where x.user_id = me and x.until > now();
  why := case when public.user_is_restricted(me) then 'restricted' when b is not null then 'avatar_banned' when n >= lim then 'avatar_limit' end;
  return jsonb_build_object('path', v_path, 'can_upload', why is null, 'why', why, 'left', greatest(0, lim - n)::integer, 'per_day', lim::integer,
    'ban_until', b, 'next_at', (select min(f.created_at) + interval '24 hours' from public.avatar_files f where f.user_id = me and f.created_at > now() - interval '24 hours'),
    'max_bytes', public.setting_num('avatar_max_bytes', 2097152)::integer);
end $$;

-- Вернуть стандартную (можно и ограниченному: это только убирает картинку).
create or replace function public.avatar_reset()
 returns void language plpgsql security definer set search_path to '' as $$
declare me uuid := auth.uid(); old text;
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  perform pg_advisory_xact_lock(hashtext('avatar:' || me::text));
  select p.avatar_path into old from public.profiles p where p.id = me for update;
  if old is null then return; end if;
  update public.avatar_files f set removed_at = now(), removed_reason = 'reset' where f.path = old and f.removed_at is null;
  update public.profiles p set avatar_path = null where p.id = me;
end $$;

-- Пути к картинкам людей, которых мне можно видеть (себя — всегда). Ссылки сайт берёт у хранилища (createSignedUrls).
create or replace function public.avatar_paths(p_users uuid[])
 returns table (user_id uuid, path text) language sql stable security definer set search_path to ''
as $$
  select p.id, p.avatar_path from public.profiles p
   where public.is_member() and p.id = any (p_users[1:300]) and p.avatar_path is not null and p.deleted_at is null and public.profile_visible(p.id)
$$;

do $$
declare n text;
begin
  foreach n in array array['avatar_status()', 'avatar_reset()', 'avatar_paths(uuid[])'] loop
    execute format('revoke all on function public.%s from public, anon', n);
    execute format('grant execute on function public.%s to authenticated', n);
  end loop;
end $$;

-- 7. Стирание файлов: что можно стереть (зовёт Edge Function по расписанию), отметить стёртые, вызов функции из pg_cron
create or replace function public.avatar_purge_list(p_limit integer default 200)
 returns table (id bigint, path text) language sql stable security definer set search_path to ''
as $$
  select f.id, f.path from public.avatar_files f
   where f.purged_at is null and f.removed_at is not null
     and (f.removed_reason = 'account_deleted' or not exists (
           select 1 from public.reports r where r.target_kind = 'avatar' and r.target_id = f.path
              and (r.status = 'open' or r.resolved_at > now() - make_interval(days => public.setting_num('avatar_report_keep_days', 90)::integer))))
   order by f.id limit greatest(1, least(coalesce(p_limit, 200), 500))
$$;
revoke all on function public.avatar_purge_list(integer) from public, anon, authenticated;

create or replace function public.avatar_mark_purged(p_ids bigint[])
 returns integer language sql security definer set search_path to ''
as $$
  with u as (update public.avatar_files f set purged_at = now() where f.id = any (p_ids) and f.purged_at is null returning 1) select count(*)::integer from u
$$;
revoke all on function public.avatar_mark_purged(bigint[]) from public, anon, authenticated;

create or replace function public.avatar_purge_call()
 returns void language plpgsql security definer set search_path to '' as $$
declare s text;
begin
  if not exists (select 1 from public.avatar_purge_list(1)) then return; end if;
  s := public.push_hook_secret();
  if s is null then return; end if;
  perform net.http_post(
    url := coalesce(nullif((select v.value from public.app_settings v where v.key = 'avatar_fn_url'), ''), 'https://zbjhayjnxlvmpzxpiktg.supabase.co/functions/v1/avatar'),
    body := jsonb_build_object('action', 'purge'),
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-hook-secret', s),
    timeout_milliseconds := 20000);
end $$;
revoke all on function public.avatar_purge_call() from public, anon, authenticated;

select cron.schedule('avatar-purge', '*/10 * * * *', 'select public.avatar_purge_call()');

-- 8. Удаление аккаунта (account_wipe ставит deleted_at): картинка сразу не видна никому, файлы — на стирание (и из жалоб тоже)
create or replace function public.avatar_on_profile_delete()
 returns trigger language plpgsql security definer set search_path to '' as $$
begin
  if new.deleted_at is not null and old.deleted_at is null then
    new.avatar_path := null;
    update public.avatar_files f set removed_at = coalesce(f.removed_at, now()), removed_reason = 'account_deleted'
     where f.user_id = new.id and f.purged_at is null;
  end if;
  return new;
end $$;
revoke all on function public.avatar_on_profile_delete() from public, anon, authenticated;
drop trigger if exists profiles_avatar_on_delete on public.profiles;
create trigger profiles_avatar_on_delete before update of deleted_at on public.profiles
  for each row execute function public.avatar_on_profile_delete();

-- 9. Жалобы и модерация: новый вид «avatar» и действие «avatar_remove»
alter table public.reports drop constraint reports_target_kind_check;
alter table public.reports add constraint reports_target_kind_check check (target_kind in ('answer', 'comment', 'profile', 'company', 'avatar'));
alter table public.moderation_log drop constraint moderation_log_action_check;
alter table public.moderation_log add constraint moderation_log_action_check
  check (action in ('dismiss', 'hide', 'unhide', 'warn', 'restrict', 'unrestrict', 'company_rename', 'company_dissolve', 'invite_block', 'invite_unblock', 'avatar_remove'));

alter function public.report_content(text, text, text, text) rename to report_content_v1;
alter function public.mod_decide(bigint, text, text, text) rename to mod_decide_v1;
alter function public.mod_reports(text) rename to mod_reports_v1;
revoke all on function public.report_content_v1(text, text, text, text) from public, anon, authenticated;
revoke all on function public.mod_decide_v1(bigint, text, text, text) from public, anon, authenticated;
revoke all on function public.mod_reports_v1(text) from public, anon, authenticated;

-- Жалоба на аватарку: p_target — номер человека; запоминается путь к его текущей картинке (target_id). Те же причины и лимит 10 в сутки.
create or replace function public.report_content(p_kind text, p_target text, p_reason text, p_note text default null)
 returns text language plpgsql security definer set search_path to '' as $$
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
  if p.avatar_path is null or not public.profile_visible(p.id) then raise exception 'report_not_found'; end if;
  insert into public.reports (reporter, target_kind, target_id, target_user, reason, note, snapshot)
  values (me, 'avatar', p.avatar_path, p.id, p_reason, v_note, jsonb_build_object('name', p.display_name, 'color', p.color, 'avatar_path', p.avatar_path))
  on conflict (reporter, target_kind, target_id) do nothing;
  if not found then raise exception 'report_duplicate'; end if;
  return 'ok';
end $$;

-- «Убрать аватарку»: картинка из жалобы — на стирание (после срока хранения жалобы), если она ещё стоит — стандартная,
-- 7 дней без загрузки; все открытые жалобы на эту картинку закрываются; запись в журнале. Остальное — как было (mod_decide_v1).
create or replace function public.mod_decide(p_report bigint, p_action text, p_note text default null, p_message text default null)
 returns text language plpgsql security definer set search_path to '' as $$
declare me uuid := auth.uid(); r public.reports%rowtype; v_note text := left(nullif(trim(coalesce(p_note, '')), ''), 500);
begin
  if p_action is distinct from 'avatar_remove' then
    if p_action = 'warn' and nullif(trim(coalesce(p_message, '')), '') is null
       and exists (select 1 from public.reports x where x.id = p_report and x.target_kind = 'avatar') then
      p_message := 'Твоя аватарка нарушает правила. Пожалуйста, выбери другую картинку.';
    end if;
    return public.mod_decide_v1(p_report, p_action, p_note, p_message);
  end if;
  if not public.is_moderator() then raise exception 'not_moderator'; end if;
  select * into r from public.reports x where x.id = p_report for update;
  if not found then raise exception 'report_not_found'; end if;
  if r.target_kind <> 'avatar' then raise exception 'bad_action'; end if;
  if r.target_user = me then raise exception 'mod_self'; end if;
  update public.avatar_files f set removed_at = coalesce(f.removed_at, now()), removed_reason = coalesce(f.removed_reason, 'moderator') where f.path = r.target_id;
  update public.profiles p set avatar_path = null where p.id = r.target_user and p.avatar_path = r.target_id;
  if exists (select 1 from public.profiles p where p.id = r.target_user and p.deleted_at is null) then
    insert into public.avatar_bans (user_id, until, report_id, created_by)
    values (r.target_user, now() + make_interval(days => public.setting_num('avatar_ban_days', 7)::integer), r.id, me)
    on conflict (user_id) do update set until = greatest(public.avatar_bans.until, excluded.until), report_id = excluded.report_id, created_by = excluded.created_by;
  end if;
  update public.reports x set status = 'actioned', resolved_at = now(), resolved_by = me
   where x.id = r.id or (x.status = 'open' and x.target_kind = 'avatar' and x.target_id = r.target_id);
  insert into public.moderation_log (moderator, action, report_id, target_user, target_kind, target_id, note)
  values (me, 'avatar_remove', r.id, r.target_user, r.target_kind, r.target_id, v_note);
  return 'ok';
end $$;

-- Список жалоб: у жалоб на аватарку в current — стоит ли ещё эта картинка и до когда запрет на загрузку.
create or replace function public.mod_reports(p_status text default 'open')
 returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare v jsonb;
begin
  v := public.mod_reports_v1(p_status);
  select coalesce(jsonb_agg(case when x.e ->> 'target_kind' = 'avatar'
           then x.e || jsonb_build_object('current', jsonb_build_object('name', p.display_name, 'same', p.avatar_path is not distinct from x.e ->> 'target_id',
                                                                        'has_custom', p.avatar_path is not null, 'ban_until', b.until))
           else x.e end order by x.o), '[]'::jsonb)
    into v
    from jsonb_array_elements(v) with ordinality as x(e, o)
    left join public.profiles p on p.id = nullif(x.e ->> 'target_user', '')::uuid
    left join public.avatar_bans b on b.user_id = p.id and b.until > now();
  return v;
end $$;

do $$
declare n text;
begin
  foreach n in array array['report_content(text,text,text,text)', 'mod_decide(bigint,text,text,text)', 'mod_reports(text)'] loop
    execute format('revoke all on function public.%s from public, anon', n);
    execute format('grant execute on function public.%s to authenticated', n);
  end loop;
end $$;
