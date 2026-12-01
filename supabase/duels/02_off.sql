-- Миграция duels_02_off: дуэли в «Секторе» выключены (01.12.2026). Данные дуэлей (sector_duels, книга монет) не трогаются.
-- app_settings.duels_enabled = 'false' — новые дуэли не создать, не принять, не войти (ошибка 'duels_off'), в том числе прямым запросом.
-- Вернуть: update public.app_settings set value = 'true' where key = 'duels_enabled'; (и подключить duel.js на сайте).
-- Опыт за дуэли выключен: app_settings.xp_duel_per_point = '0' (уже выданный опыт остаётся). На момент выключения незавершённых дуэлей нет.

insert into public.app_settings (key, value) values ('duels_enabled', 'false') on conflict (key) do update set value = 'false', updated_at = now();
update public.app_settings set value = '0', updated_at = now() where key = 'xp_duel_per_point';

create or replace function public.duels_enabled()
 returns boolean language sql stable security definer set search_path to ''
as $$ select coalesce((select s.value = 'true' from public.app_settings s where s.key = 'duels_enabled'), false) $$;
revoke all on function public.duels_enabled() from public, anon, authenticated;

create or replace function public.duel_create(p_opponent uuid, p_stake integer)
 returns bigint language plpgsql security definer set search_path to ''
as $function$
begin
  if not public.duels_enabled() then raise exception 'duels_off'; end if;
  if public.is_restricted() then raise exception 'restricted'; end if;
  if p_opponent is not null and public.is_blocked(auth.uid(), p_opponent) then raise exception 'user_unavailable'; end if;
  return public.duel_create_core(p_opponent, p_stake);
end $function$;

create or replace function public.duel_join(p_id bigint)
 returns void language plpgsql security definer set search_path to ''
as $function$
begin
  if not public.duels_enabled() then raise exception 'duels_off'; end if;
  if exists (select 1 from public.sector_duels d where d.id = p_id and public.is_blocked(auth.uid(), d.p1)) then raise exception 'room_unavailable'; end if;
  perform public.duel_join_core(p_id);
end $function$;

-- Отказаться от вызова (p_accept = false) можно и при выключенных дуэлях — ставка вызвавшего вернётся; принять — нельзя.
create or replace function public.duel_respond(p_id bigint, p_accept boolean)
 returns void language plpgsql security definer set search_path to ''
as $function$
begin
  if p_accept and not public.duels_enabled() then raise exception 'duels_off'; end if;
  if p_accept and exists (select 1 from public.sector_duels d where d.id = p_id and public.is_blocked(auth.uid(), d.p1)) then raise exception 'room_unavailable'; end if;
  perform public.duel_respond_core(p_id, p_accept);
end $function$;

do $$
declare n text;
begin
  foreach n in array array['duel_create(uuid,integer)', 'duel_join(bigint)', 'duel_respond(bigint,boolean)'] loop
    execute format('revoke all on function public.%s from public, anon', n);
    execute format('grant execute on function public.%s to authenticated', n);
  end loop;
end $$;
