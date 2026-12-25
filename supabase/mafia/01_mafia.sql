-- «МАФИЯ» (раздел «Настольные игры»): комнаты на 5–12 человек, ведущий — сайт, игра голосом, без монет и опыта.
-- Миграция mafia_01_mafia. Подробно — docs/mafia.md.
-- Роли: мирные, мафия (целая часть N/3), комиссар, доктор. Вводная ночь → день (обсуждение) → голосование (при ничьей —
-- переголосование между лидерами) → итог дня → ночь (у всех одинаково по времени) → день … Победа: вся мафия выбыла — мирные;
-- мафии не меньше, чем остальных живых, — мафия. Роль выбывшего видят все; выбывшие не видят чужих ролей до конца партии.

-- 0. Настройки
insert into public.app_settings (key, value) values
  ('mafia_enabled', 'false'),
  ('mafia_rooms_per_hour', '5'),
  ('mafia_lobby_idle_min', '10'),
  ('mafia_lobby_max_min', '60'),
  ('mafia_idle_min', '10'),
  ('mafia_keep_days', '7'),
  ('mafia_night_sec', '40'),
  ('mafia_vote_sec', '60'),
  ('mafia_verdict_sec', '15')
on conflict (key) do nothing;

create or replace function public.mafia_cfg(p_key text, p_def integer)
returns integer
language sql stable security definer set search_path to ''
as $function$
  select coalesce((select case when s.value ~ '^-?[0-9]+$' then s.value::integer end from public.app_settings s where s.key = p_key), p_def)
$function$;
revoke all on function public.mafia_cfg(text, integer) from public, anon, authenticated;

-- Игра включена? Админу — всегда (чтобы проверить до включения).
create or replace function public.mafia_on()
returns boolean
language sql stable security definer set search_path to ''
as $function$
  select coalesce((select s.value = 'true' from public.app_settings s where s.key = 'mafia_enabled'), false) or public.is_admin()
$function$;
revoke all on function public.mafia_on() from public, anon, authenticated;

-- Сайту: какие новые настольные игры показывать
create or replace function public.board_flags()
returns jsonb
language sql stable security definer set search_path to ''
as $function$
  select jsonb_build_object('shpion', public.shpion_on(), 'mafia', public.mafia_on())
$function$;
revoke all on function public.board_flags() from public, anon;
grant execute on function public.board_flags() to authenticated;

-- 1. Комнаты
create table public.mafia_rooms (
  id bigint generated always as identity primary key,
  code text not null unique,
  creator uuid not null references public.profiles (id) on delete cascade,
  opened_by uuid not null,
  test boolean not null default false,
  status text not null default 'open' check (status in ('open', 'play', 'finished', 'cancelled')),
  day_min integer not null default 3 check (day_min between 1 and 10),
  game_no integer not null default 0,
  day_no integer not null default 0,
  phase text check (phase in ('intro', 'day', 'vote', 'revote', 'verdict', 'night')),
  phase_at timestamptz,
  deadline timestamptz,
  candidates integer[],
  night_result jsonb,          -- что объявили утром: {victim: место или null}
  verdict jsonb,               -- итог голосования (открытый): {kind, seat, role, votes, round}
  winner text check (winner in ('town', 'mafia')),
  end_reason text,
  version integer not null default 0,
  log jsonb not null default '[]',
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz
);
create index mafia_rooms_status_idx on public.mafia_rooms (status, created_at);
create index mafia_rooms_opened_idx on public.mafia_rooms (opened_by, created_at);
alter table public.mafia_rooms enable row level security;
revoke all on public.mafia_rooms from anon, authenticated;

-- 2. Игроки. У ботов профиля нет. pick — ночной выбор (у мирных — «пустышка», ни на что не влияет).
create table public.mafia_players (
  room_id bigint not null references public.mafia_rooms (id) on delete cascade,
  user_id uuid not null,
  bot_name text,
  seat integer not null,
  joined_at timestamptz not null default clock_timestamp(),
  seen_at timestamptz not null default now(),
  role text check (role in ('citizen', 'mafia', 'commissar', 'doctor')),
  alive boolean not null default true,
  out_how text check (out_how in ('night', 'vote', 'left')),
  out_day integer,
  pick integer,
  last_heal integer,
  ready boolean not null default false,
  vote integer,                -- -1 — воздержаться
  checks jsonb not null default '{}',   -- результаты проверок комиссара: {место: true — мафия}
  left_at timestamptz,
  primary key (room_id, user_id),
  constraint mafia_players_seat_key unique (room_id, seat) deferrable initially deferred
);
create index mafia_players_user_idx on public.mafia_players (user_id);
alter table public.mafia_players enable row level security;
revoke all on public.mafia_players from anon, authenticated;

-- 3. Блокировки: все прежние части + мафия
create or replace function public.room_blocked(p_kind text, p_id bigint, p_mode text)
returns boolean
language plpgsql stable security definer set search_path to ''
as $function$
declare me uuid := auth.uid();
begin
  if me is null then return false; end if;
  if p_kind = 'durak' then
    if p_mode = 'view' and exists (select 1 from public.durak_players x where x.room_id = p_id and x.user_id = me) then return false; end if;
    return exists (select 1 from public.durak_players x where x.room_id = p_id and x.bot_name is null
                    and x.user_id <> me and public.is_blocked(me, x.user_id));
  elsif p_kind = 'bluff' then
    if p_mode = 'view' and exists (select 1 from public.bluff_players x where x.room_id = p_id and x.user_id = me) then return false; end if;
    return exists (select 1 from public.bluff_players x where x.room_id = p_id and x.bot_name is null
                    and x.user_id <> me and public.is_blocked(me, x.user_id));
  elsif p_kind = 'domino' then
    if p_mode = 'view' and exists (select 1 from public.domino_players x where x.room_id = p_id and x.user_id = me) then return false; end if;
    return exists (select 1 from public.domino_players x where x.room_id = p_id and x.bot_name is null
                    and x.user_id <> me and public.is_blocked(me, x.user_id));
  elsif p_kind = 'shpion' then
    if p_mode = 'view' and exists (select 1 from public.shpion_players x where x.room_id = p_id and x.user_id = me) then return false; end if;
    return exists (select 1 from public.shpion_players x where x.room_id = p_id and x.bot_name is null and x.left_at is null
                    and x.user_id <> me and public.is_blocked(me, x.user_id));
  elsif p_kind = 'mafia' then
    if p_mode = 'view' and exists (select 1 from public.mafia_players x where x.room_id = p_id and x.user_id = me) then return false; end if;
    return exists (select 1 from public.mafia_players x where x.room_id = p_id and x.bot_name is null and x.left_at is null
                    and x.user_id <> me and public.is_blocked(me, x.user_id));
  elsif p_kind = 'poker' then
    if p_mode = 'view' and exists (select 1 from public.poker_seats x where x.table_id = p_id and x.user_id = me and x.left_at is null) then return false; end if;
    return exists (select 1 from public.poker_seats x where x.table_id = p_id and x.bot_name is null and x.left_at is null
                    and x.user_id <> me and public.is_blocked(me, x.user_id));
  end if;
  return false;
end $function$;

-- 4. Мелочи
create or replace function public.mafia_bot_list()
returns table (i integer, id uuid, name text)
language sql immutable set search_path to ''
as $function$
  select k, md5('mafia-bot-' || k)::uuid,
         (array['Бот Альфа', 'Бот Бета', 'Бот Гамма', 'Бот Дельта', 'Бот Эпсилон', 'Бот Дзета', 'Бот Эта', 'Бот Тета', 'Бот Йота',
                'Бот Каппа', 'Бот Лямбда'])[k]
    from generate_series(1, 11) k
$function$;
revoke all on function public.mafia_bot_list() from public, anon, authenticated;

create or replace function public.mafia_log(p_room bigint, p_entry jsonb)
returns void
language sql security definer set search_path to ''
as $function$
  update public.mafia_rooms g
     set log = (select coalesce(jsonb_agg(e order by (e ->> 'i')::integer), '[]'::jsonb)
                  from (select e from jsonb_array_elements(g.log || jsonb_build_array(p_entry || jsonb_build_object('i',
                          coalesce((select max((x ->> 'i')::integer) from jsonb_array_elements(g.log) x), 0) + 1))) e
                         order by (e ->> 'i')::integer desc limit 20) t),
         version = g.version + 1
   where g.id = p_room
$function$;
revoke all on function public.mafia_log(bigint, jsonb) from public, anon, authenticated;

create or replace function public.mafia_new_code()
returns text
language plpgsql volatile security definer set search_path to ''
as $function$
declare abc text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; c text; k integer;
begin
  loop
    c := '';
    for k in 1..6 loop c := c || substr(abc, 1 + floor(random() * length(abc))::integer, 1); end loop;
    exit when not exists (select 1 from public.mafia_rooms r where r.code = c);
  end loop;
  return c;
end $function$;
revoke all on function public.mafia_new_code() from public, anon, authenticated;

-- На месте: бот или запрашивал комнату за последние 20 секунд
create or replace function public.mafia_online(p public.mafia_players)
returns boolean
language sql stable set search_path to ''
as $function$ select p.bot_name is not null or p.seen_at > now() - interval '20 seconds' $function$;
revoke all on function public.mafia_online(public.mafia_players) from public, anon, authenticated;

-- Хозяин ушёл — хозяином становится человек, пришедший раньше всех
create or replace function public.mafia_pass_host(p_room bigint)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare v uuid;
begin
  select x.user_id into v from public.mafia_players x
   where x.room_id = p_room and x.bot_name is null and x.left_at is null order by x.joined_at limit 1;
  if v is not null then update public.mafia_rooms g set creator = v where g.id = p_room; end if;
end $function$;
revoke all on function public.mafia_pass_host(bigint) from public, anon, authenticated;

create or replace function public.mafia_busy(p_user uuid)
returns boolean
language sql stable security definer set search_path to ''
as $function$
  select exists (select 1 from public.mafia_players x join public.mafia_rooms r on r.id = x.room_id
                  where x.user_id = p_user and x.left_at is null and r.status in ('open', 'play'))
$function$;
revoke all on function public.mafia_busy(uuid) from public, anon, authenticated;

-- 5. Комната: открыть, войти, найти по коду, настройки, боты
create or replace function public.mafia_create_core(p_day_min integer default 3, p_test boolean default false)
returns bigint
language plpgsql security definer set search_path to ''
as $function$
declare uid uuid := auth.uid(); v_id bigint;
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  if not public.mafia_on() then raise exception 'mafia_off'; end if;
  p_test := coalesce(p_test, false);
  if p_test and not public.is_admin() then raise exception 'not_admin'; end if;
  if p_day_min is null or p_day_min not between 1 and 10 then raise exception 'mafia_bad_settings'; end if;
  perform pg_advisory_xact_lock(hashtext('mafia:user:' || uid::text));
  if public.mafia_busy(uid) then raise exception 'mafia_busy'; end if;
  if not p_test and (select count(*) from public.mafia_rooms r where r.opened_by = uid and not r.test
                       and r.created_at > now() - interval '1 hour') >= public.mafia_cfg('mafia_rooms_per_hour', 5) then
    raise exception 'mafia_limit';
  end if;
  insert into public.mafia_rooms (code, creator, opened_by, test, day_min)
  values (public.mafia_new_code(), uid, uid, p_test, p_day_min) returning id into v_id;
  insert into public.mafia_players (room_id, user_id, seat) values (v_id, uid, 0);
  return v_id;
end $function$;
revoke all on function public.mafia_create_core(integer, boolean) from public, anon, authenticated;

create or replace function public.mafia_create(p_day_min integer default 3, p_test boolean default false)
returns bigint
language plpgsql security definer set search_path to ''
as $function$
begin
  if public.is_restricted() then raise exception 'restricted'; end if;
  return public.mafia_create_core(p_day_min, p_test);
end $function$;
revoke all on function public.mafia_create(integer, boolean) from public, anon;
grant execute on function public.mafia_create(integer, boolean) to authenticated;

create or replace function public.mafia_join_core(p_room bigint)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare uid uuid := auth.uid(); g public.mafia_rooms%rowtype; v_seat integer;
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  perform public.mafia_tick(p_room);
  select * into g from public.mafia_rooms x where x.id = p_room for update;
  if not found or g.status <> 'open' then raise exception 'mafia_gone'; end if;
  if exists (select 1 from public.mafia_players x where x.room_id = p_room and x.user_id = uid and x.left_at is null) then return; end if;
  if g.test then raise exception 'mafia_gone'; end if;
  if not public.mafia_on() then raise exception 'mafia_off'; end if;
  perform pg_advisory_xact_lock(hashtext('mafia:user:' || uid::text));
  if public.mafia_busy(uid) then raise exception 'mafia_busy'; end if;
  if (select count(*) from public.mafia_players x where x.room_id = p_room) >= 12 then raise exception 'mafia_full'; end if;
  select min(s) into v_seat from generate_series(0, 11) s where s not in (select x.seat from public.mafia_players x where x.room_id = p_room);
  insert into public.mafia_players (room_id, user_id, seat) values (p_room, uid, v_seat);
  update public.mafia_rooms x set version = x.version + 1 where x.id = p_room;
end $function$;
revoke all on function public.mafia_join_core(bigint) from public, anon, authenticated;

create or replace function public.mafia_join(p_room bigint)
returns void
language plpgsql security definer set search_path to ''
as $function$
begin
  if public.room_blocked('mafia', p_room, 'join') then raise exception 'room_unavailable'; end if;
  perform public.mafia_join_core(p_room);
end $function$;
revoke all on function public.mafia_join(bigint) from public, anon;
grant execute on function public.mafia_join(bigint) to authenticated;

-- По коду: войти (если ещё не в комнате) и вернуть номер комнаты
create or replace function public.mafia_join_code(p_code text)
returns bigint
language plpgsql security definer set search_path to ''
as $function$
declare v_id bigint;
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  select r.id into v_id from public.mafia_rooms r where r.code = upper(btrim(coalesce(p_code, ''))) and not r.test;
  if v_id is null then raise exception 'mafia_no_code'; end if;
  if exists (select 1 from public.mafia_players x where x.room_id = v_id and x.user_id = auth.uid() and x.left_at is null) then return v_id; end if;
  perform public.mafia_join(v_id);
  return v_id;
end $function$;
revoke all on function public.mafia_join_code(text) from public, anon;
grant execute on function public.mafia_join_code(text) to authenticated;

create or replace function public.mafia_settings(p_room bigint, p_day_min integer)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare g public.mafia_rooms%rowtype;
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  select * into g from public.mafia_rooms x where x.id = p_room for update;
  if not found or g.status not in ('open', 'finished') then raise exception 'mafia_gone'; end if;
  if g.creator is distinct from auth.uid() then raise exception 'mafia_not_host'; end if;
  if p_day_min is null or p_day_min not between 1 and 10 then raise exception 'mafia_bad_settings'; end if;
  update public.mafia_rooms x set day_min = p_day_min, version = x.version + 1 where x.id = p_room;
end $function$;
revoke all on function public.mafia_settings(bigint, integer) from public, anon;
grant execute on function public.mafia_settings(bigint, integer) to authenticated;

create or replace function public.mafia_add_bot(p_room bigint)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare g public.mafia_rooms%rowtype; b record; v_seat integer;
begin
  if not public.is_admin() then raise exception 'not_admin'; end if;
  select * into g from public.mafia_rooms x where x.id = p_room for update;
  if not found or g.status <> 'open' or not g.test or g.creator <> auth.uid() then raise exception 'mafia_gone'; end if;
  if (select count(*) from public.mafia_players x where x.room_id = p_room) >= 12 then raise exception 'mafia_full'; end if;
  select * into b from public.mafia_bot_list() l where l.id not in (select x.user_id from public.mafia_players x where x.room_id = p_room) order by l.i limit 1;
  select min(s) into v_seat from generate_series(0, 11) s where s not in (select x.seat from public.mafia_players x where x.room_id = p_room);
  insert into public.mafia_players (room_id, user_id, bot_name, seat) values (p_room, b.id, b.name, v_seat);
  update public.mafia_rooms x set version = x.version + 1 where x.id = p_room;
end $function$;
revoke all on function public.mafia_add_bot(bigint) from public, anon;
grant execute on function public.mafia_add_bot(bigint) to authenticated;

create or replace function public.mafia_remove_bot(p_room bigint, p_bot uuid)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare g public.mafia_rooms%rowtype;
begin
  if not public.is_admin() then raise exception 'not_admin'; end if;
  select * into g from public.mafia_rooms x where x.id = p_room for update;
  if not found or g.status <> 'open' or not g.test or g.creator <> auth.uid() then raise exception 'mafia_gone'; end if;
  delete from public.mafia_players x where x.room_id = p_room and x.user_id = p_bot and x.bot_name is not null;
  update public.mafia_rooms x set version = x.version + 1 where x.id = p_room;
end $function$;
revoke all on function public.mafia_remove_bot(bigint, uuid) from public, anon;
grant execute on function public.mafia_remove_bot(bigint, uuid) to authenticated;

-- 6. Партия: роли и вводная ночь
create or replace function public.mafia_deal(p_room bigint)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare v_n integer; v_m integer; k integer := 0; p record;
begin
  perform 1 from public.mafia_rooms x where x.id = p_room for update;
  select count(*) into v_n from public.mafia_players x where x.room_id = p_room and x.left_at is null;
  v_m := v_n / 3;
  update public.mafia_players x set role = null, alive = true, out_how = null, out_day = null, pick = null, last_heal = null,
         ready = false, vote = null, checks = '{}' where x.room_id = p_room;
  for p in select x.user_id from public.mafia_players x where x.room_id = p_room and x.left_at is null order by random() loop
    update public.mafia_players x set role = case when k < v_m then 'mafia' when k = v_m then 'commissar' when k = v_m + 1 then 'doctor' else 'citizen' end
     where x.room_id = p_room and x.user_id = p.user_id;
    k := k + 1;
  end loop;
  update public.mafia_rooms x
     set status = 'play', started_at = now(), finished_at = null, winner = null, end_reason = null,
         game_no = x.game_no + 1, day_no = 0, phase = 'intro', phase_at = now(),
         deadline = now() + make_interval(secs => public.mafia_cfg('mafia_night_sec', 40)),
         candidates = null, night_result = null, verdict = null, log = '[]', version = x.version + 1
   where x.id = p_room;
  perform public.mafia_log(p_room, jsonb_build_object('kind', 'intro'));
end $function$;
revoke all on function public.mafia_deal(bigint) from public, anon, authenticated;

create or replace function public.mafia_start(p_room bigint)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare g public.mafia_rooms%rowtype; v_n integer;
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  select * into g from public.mafia_rooms x where x.id = p_room for update;
  if not found or g.status <> 'open' then raise exception 'mafia_gone'; end if;
  if g.creator is distinct from auth.uid() then raise exception 'mafia_not_host'; end if;
  select count(*) into v_n from public.mafia_players x where x.room_id = p_room and x.left_at is null;
  if v_n < 5 then raise exception 'mafia_few'; end if;
  perform public.mafia_deal(p_room);
end $function$;
revoke all on function public.mafia_start(bigint) from public, anon;
grant execute on function public.mafia_start(bigint) to authenticated;

-- «Сыграть ещё»: те же игроки (кто на месте и не ушёл в другую комнату), новые роли
create or replace function public.mafia_again(p_room bigint)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare g public.mafia_rooms%rowtype; v_n integer; p record; s integer := 0;
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  select * into g from public.mafia_rooms x where x.id = p_room for update;
  if not found or g.status <> 'finished' then raise exception 'mafia_gone'; end if;
  if g.creator is distinct from auth.uid() then raise exception 'mafia_not_host'; end if;
  perform pg_advisory_xact_lock(hashtext('mafia:user:' || auth.uid()::text));
  if public.mafia_busy(auth.uid()) then raise exception 'mafia_busy'; end if;
  select count(*) into v_n from public.mafia_players x
   where x.room_id = p_room and x.left_at is null and (public.mafia_online(x) or x.user_id = auth.uid()) and not public.mafia_busy(x.user_id);
  if v_n < 5 then raise exception 'mafia_few'; end if;
  delete from public.mafia_players x where x.room_id = p_room
     and (x.left_at is not null or not (public.mafia_online(x) or x.user_id = auth.uid()) or public.mafia_busy(x.user_id));
  for p in select x.user_id from public.mafia_players x where x.room_id = p_room order by x.seat loop
    update public.mafia_players x set seat = s where x.room_id = p_room and x.user_id = p.user_id;
    s := s + 1;
  end loop;
  perform public.mafia_deal(p_room);
end $function$;
revoke all on function public.mafia_again(bigint) from public, anon;
grant execute on function public.mafia_again(bigint) to authenticated;

-- 7. Конец партии
create or replace function public.mafia_finish(p_room bigint, p_winner text, p_reason text)
returns void
language plpgsql security definer set search_path to ''
as $function$
begin
  update public.mafia_rooms x
     set status = 'finished', finished_at = now(), winner = p_winner, end_reason = p_reason, deadline = null, candidates = null,
         version = x.version + 1
   where x.id = p_room;
  update public.mafia_players x set pick = null, ready = false where x.room_id = p_room;
  perform public.mafia_log(p_room, jsonb_build_object('kind', 'end', 'winner', p_winner, 'reason', p_reason));
end $function$;
revoke all on function public.mafia_finish(bigint, text, text) from public, anon, authenticated;

-- Кто-то победил? Мафии нет — мирные; мафии не меньше остальных — мафия. Людей не осталось — партия закончена.
create or replace function public.mafia_check_end(p_room bigint)
returns boolean
language plpgsql security definer set search_path to ''
as $function$
declare v_m integer; v_o integer;
begin
  if not exists (select 1 from public.mafia_players x where x.room_id = p_room and x.left_at is null and x.bot_name is null) then
    perform public.mafia_finish(p_room, null, 'left');
    return true;
  end if;
  select count(*) filter (where x.role = 'mafia'), count(*) filter (where x.role <> 'mafia') into v_m, v_o
    from public.mafia_players x where x.room_id = p_room and x.alive and x.role is not null;
  if v_m = 0 then perform public.mafia_finish(p_room, 'town', 'town'); return true; end if;
  if v_m >= v_o then perform public.mafia_finish(p_room, 'mafia', 'mafia'); return true; end if;
  return false;
end $function$;
revoke all on function public.mafia_check_end(bigint) from public, anon, authenticated;

-- 8. Фазы
create or replace function public.mafia_to_day(p_room bigint)
returns void
language plpgsql security definer set search_path to ''
as $function$
begin
  update public.mafia_players x set ready = false, vote = null, pick = null where x.room_id = p_room;
  update public.mafia_rooms x
     set day_no = x.day_no + 1, phase = 'day', phase_at = now(), deadline = now() + make_interval(mins => x.day_min),
         candidates = null, verdict = null, version = x.version + 1
   where x.id = p_room;
end $function$;
revoke all on function public.mafia_to_day(bigint) from public, anon, authenticated;

create or replace function public.mafia_to_vote(p_room bigint)
returns void
language plpgsql security definer set search_path to ''
as $function$
begin
  update public.mafia_players x set vote = null where x.room_id = p_room;
  update public.mafia_rooms x
     set phase = 'vote', phase_at = now(), deadline = now() + make_interval(secs => public.mafia_cfg('mafia_vote_sec', 60)),
         candidates = null, verdict = null, version = x.version + 1
   where x.id = p_room;
end $function$;
revoke all on function public.mafia_to_vote(bigint) from public, anon, authenticated;

create or replace function public.mafia_to_night(p_room bigint)
returns void
language plpgsql security definer set search_path to ''
as $function$
begin
  update public.mafia_players x set pick = null, vote = null, ready = false where x.room_id = p_room;
  update public.mafia_rooms x
     set phase = 'night', phase_at = now(), deadline = now() + make_interval(secs => public.mafia_cfg('mafia_night_sec', 40)),
         candidates = null, version = x.version + 1
   where x.id = p_room;
  perform public.mafia_log(p_room, jsonb_build_object('kind', 'night', 'day', (select g.day_no from public.mafia_rooms g where g.id = p_room)));
end $function$;
revoke all on function public.mafia_to_night(bigint) from public, anon, authenticated;

-- День: все живые на месте нажали «Готов к голосованию» — голосование раньше срока
create or replace function public.mafia_day_check(p_room bigint)
returns void
language plpgsql security definer set search_path to ''
as $function$
begin
  if (select g.phase from public.mafia_rooms g where g.id = p_room) <> 'day' then return; end if;
  if not exists (select 1 from public.mafia_players x where x.room_id = p_room and x.alive and not x.ready and public.mafia_online(x)) then
    perform public.mafia_to_vote(p_room);
  end if;
end $function$;
revoke all on function public.mafia_day_check(bigint) from public, anon, authenticated;

-- Голосование: все живые на месте проголосовали или срок вышел. Больше всех голосов — выбывает; ничья в первом
-- голосовании — переголосование только между лидерами; снова ничья или голосов нет — никто не выбывает.
create or replace function public.mafia_vote_check(p_room bigint, p_final boolean)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare
  g public.mafia_rooms%rowtype; v_cnt integer; v_top integer[]; v_votes jsonb; v_round integer; v_role text;
begin
  select * into g from public.mafia_rooms x where x.id = p_room for update;
  if g.status <> 'play' or g.phase not in ('vote', 'revote') then return; end if;
  if not p_final and exists (select 1 from public.mafia_players x where x.room_id = p_room and x.alive and x.vote is null and public.mafia_online(x)) then
    return;
  end if;
  v_round := case when g.phase = 'vote' then 1 else 2 end;
  select coalesce(jsonb_object_agg(x.seat::text, x.vote), '{}') into v_votes
    from public.mafia_players x where x.room_id = p_room and x.alive and x.vote is not null;
  select max(t.c) into v_cnt from (select count(*)::integer c from public.mafia_players x
     where x.room_id = p_room and x.alive and x.vote >= 0
       and exists (select 1 from public.mafia_players y where y.room_id = p_room and y.seat = x.vote and y.alive)
     group by x.vote) t;
  select array_agg(t.s order by t.s) into v_top from (select x.vote s from public.mafia_players x
     where x.room_id = p_room and x.alive and x.vote >= 0
       and exists (select 1 from public.mafia_players y where y.room_id = p_room and y.seat = x.vote and y.alive)
     group by x.vote having count(*) = v_cnt) t;
  if v_top is null then
    update public.mafia_rooms x set verdict = jsonb_build_object('kind', 'none', 'votes', v_votes, 'round', v_round) where x.id = p_room;
    perform public.mafia_log(p_room, jsonb_build_object('kind', 'vote_none'));
  elsif array_length(v_top, 1) > 1 and v_round = 1 then
    update public.mafia_players x set vote = null where x.room_id = p_room;
    update public.mafia_rooms x
       set phase = 'revote', phase_at = now(), deadline = now() + make_interval(secs => public.mafia_cfg('mafia_vote_sec', 60)),
           candidates = v_top, verdict = jsonb_build_object('kind', 'tie', 'votes', v_votes, 'round', 1, 'candidates', to_jsonb(v_top)),
           version = x.version + 1
     where x.id = p_room;
    perform public.mafia_log(p_room, jsonb_build_object('kind', 'revote'));
    return;
  elsif array_length(v_top, 1) > 1 then
    update public.mafia_rooms x set verdict = jsonb_build_object('kind', 'tie', 'votes', v_votes, 'round', 2, 'candidates', to_jsonb(v_top)) where x.id = p_room;
    perform public.mafia_log(p_room, jsonb_build_object('kind', 'vote_tie'));
  else
    update public.mafia_players x set alive = false, out_how = 'vote', out_day = g.day_no, pick = null
     where x.room_id = p_room and x.seat = v_top[1] returning x.role into v_role;
    update public.mafia_rooms x set verdict = jsonb_build_object('kind', 'out', 'seat', v_top[1], 'role', v_role, 'votes', v_votes, 'round', v_round)
     where x.id = p_room;
    perform public.mafia_log(p_room, jsonb_build_object('kind', 'vote_out', 'seat', v_top[1], 'role', v_role));
  end if;
  if public.mafia_check_end(p_room) then return; end if;
  update public.mafia_rooms x
     set phase = 'verdict', phase_at = now(), deadline = now() + make_interval(secs => public.mafia_cfg('mafia_verdict_sec', 15)),
         candidates = null, version = x.version + 1
   where x.id = p_room;
end $function$;
revoke all on function public.mafia_vote_check(bigint, boolean) from public, anon, authenticated;

-- Конец ночи: выбор мафии (большинство; ничья — случайно из выбранных), лечение доктора, проверка комиссара
create or replace function public.mafia_night_end(p_room bigint)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare
  g public.mafia_rooms%rowtype; v_victim integer; v_heal integer; v_check integer; v_mafia boolean; v_role text; v_out integer;
begin
  select * into g from public.mafia_rooms x where x.id = p_room for update;
  if g.status <> 'play' or g.phase <> 'night' then return; end if;
  select t.pick into v_victim from (
    select x.pick, count(*) c from public.mafia_players x
     where x.room_id = p_room and x.alive and x.role = 'mafia' and x.pick is not null
       and exists (select 1 from public.mafia_players y where y.room_id = p_room and y.seat = x.pick and y.alive and y.role <> 'mafia')
     group by x.pick) t
   order by t.c desc, random() limit 1;
  select x.pick into v_heal from public.mafia_players x where x.room_id = p_room and x.alive and x.role = 'doctor';
  select x.pick into v_check from public.mafia_players x where x.room_id = p_room and x.alive and x.role = 'commissar';
  if v_check is not null then
    select y.role = 'mafia' into v_mafia from public.mafia_players y where y.room_id = p_room and y.seat = v_check;
    update public.mafia_players x set checks = x.checks || jsonb_build_object(v_check::text, v_mafia)
     where x.room_id = p_room and x.alive and x.role = 'commissar';
  end if;
  update public.mafia_players x set last_heal = v_heal where x.room_id = p_room and x.role = 'doctor' and x.alive;
  if v_victim is not null and v_victim is distinct from v_heal then
    update public.mafia_players x set alive = false, out_how = 'night', out_day = g.day_no + 1, pick = null
     where x.room_id = p_room and x.seat = v_victim returning x.role into v_role;
    v_out := v_victim;
  end if;
  update public.mafia_rooms x set night_result = jsonb_build_object('victim', v_out, 'role', v_role, 'day', g.day_no + 1) where x.id = p_room;
  perform public.mafia_log(p_room, jsonb_build_object('kind', 'morning', 'victim', v_out, 'role', v_role));
  if public.mafia_check_end(p_room) then return; end if;
  perform public.mafia_to_day(p_room);
end $function$;
revoke all on function public.mafia_night_end(bigint) from public, anon, authenticated;

-- 9. Сроки, боты, чистка — при каждом запросе к комнате
create or replace function public.mafia_bot_pick(p_room bigint, p public.mafia_players)
returns integer
language sql stable security definer set search_path to ''
as $function$
  select case p.role
    when 'mafia' then coalesce(
      (select y.pick from public.mafia_players y where y.room_id = p_room and y.alive and y.role = 'mafia' and y.pick is not null and y.seat <> p.seat limit 1),
      (select y.seat from public.mafia_players y where y.room_id = p_room and y.alive and y.role <> 'mafia' order by random() limit 1))
    when 'doctor' then (select y.seat from public.mafia_players y where y.room_id = p_room and y.alive and y.seat is distinct from p.last_heal order by random() limit 1)
    else (select y.seat from public.mafia_players y where y.room_id = p_room and y.alive and y.seat <> p.seat order by random() limit 1)
  end
$function$;
revoke all on function public.mafia_bot_pick(bigint, public.mafia_players) from public, anon, authenticated;

create or replace function public.mafia_tick(p_room bigint)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare g public.mafia_rooms%rowtype; v_seen timestamptz; b public.mafia_players%rowtype;
begin
  select * into g from public.mafia_rooms x where x.id = p_room for update;
  if not found or g.status in ('finished', 'cancelled') then return; end if;
  select max(x.seen_at) into v_seen from public.mafia_players x where x.room_id = p_room and x.bot_name is null and x.left_at is null;
  if g.status = 'open' then
    if v_seen is null or v_seen < now() - make_interval(mins => public.mafia_cfg('mafia_lobby_idle_min', 10))
       or g.created_at < now() - make_interval(mins => public.mafia_cfg('mafia_lobby_max_min', 60)) then
      update public.mafia_rooms x set status = 'cancelled', finished_at = now(), end_reason = 'idle', version = x.version + 1 where x.id = p_room;
    end if;
    return;
  end if;
  if v_seen is null or v_seen < now() - make_interval(mins => public.mafia_cfg('mafia_idle_min', 10)) then
    perform public.mafia_finish(p_room, null, 'idle');
    return;
  end if;
  -- боты (только в тестовой комнате)
  if g.test and g.phase_at < now() - interval '2 seconds' then
    if g.phase = 'night' then
      for b in select * from public.mafia_players x where x.room_id = p_room and x.bot_name is not null and x.alive and x.pick is null order by x.seat loop
        update public.mafia_players x set pick = public.mafia_bot_pick(p_room, b) where x.room_id = p_room and x.user_id = b.user_id;
      end loop;
    elsif g.phase = 'day' and g.phase_at < now() - interval '3 seconds' then
      update public.mafia_players x set ready = true where x.room_id = p_room and x.bot_name is not null and x.alive and not x.ready;
      perform public.mafia_day_check(p_room);
    elsif g.phase in ('vote', 'revote') then
      update public.mafia_players x
         set vote = case when random() < 0.15 then -1 else coalesce(
               (select y.seat from public.mafia_players y where y.room_id = p_room and y.alive and y.seat <> x.seat
                   and (g.phase = 'vote' or y.seat = any (g.candidates)) order by random() limit 1), -1) end
       where x.room_id = p_room and x.bot_name is not null and x.alive and x.vote is null;
      perform public.mafia_vote_check(p_room, false);
    end if;
    select * into g from public.mafia_rooms x where x.id = p_room;
  end if;
  if g.status <> 'play' or g.deadline is null or g.deadline > now() then return; end if;
  if g.phase = 'intro' then
    perform public.mafia_log(p_room, jsonb_build_object('kind', 'morning', 'victim', null, 'intro', true));
    perform public.mafia_to_day(p_room);
  elsif g.phase = 'day' then perform public.mafia_to_vote(p_room);
  elsif g.phase in ('vote', 'revote') then perform public.mafia_vote_check(p_room, true);
  elsif g.phase = 'verdict' then perform public.mafia_to_night(p_room);
  elsif g.phase = 'night' then perform public.mafia_night_end(p_room);
  end if;
end $function$;
revoke all on function public.mafia_tick(bigint) from public, anon, authenticated;

-- 10. Действия. Общая проверка: живой игрок партии, этап нужный (комната заблокирована на время действия).
create or replace function public.mafia_me(p_room bigint, p_phases text[])
returns public.mafia_players
language plpgsql security definer set search_path to ''
as $function$
declare g public.mafia_rooms%rowtype; me public.mafia_players%rowtype;
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  perform public.mafia_tick(p_room);
  select * into g from public.mafia_rooms x where x.id = p_room for update;
  if not found then raise exception 'mafia_gone'; end if;
  select * into me from public.mafia_players x where x.room_id = p_room and x.user_id = auth.uid() and x.left_at is null;
  if not found then raise exception 'mafia_gone'; end if;
  if g.status <> 'play' or not (g.phase = any (p_phases)) then raise exception 'mafia_phase'; end if;
  if not me.alive then raise exception 'mafia_out'; end if;
  update public.mafia_players x set seen_at = now() where x.room_id = p_room and x.user_id = me.user_id;
  return me;
end $function$;
revoke all on function public.mafia_me(bigint, text[]) from public, anon, authenticated;

-- Ночной выбор. У всех одинаковый: мафия — кто покинет город, комиссар — кого проверить, доктор — кого лечить,
-- мирные — кого подозревают (ни на что не влияет). Выбор можно менять до конца ночи; ночь всегда длится одинаково.
create or replace function public.mafia_pick(p_room bigint, p_seat integer)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare me public.mafia_players%rowtype; t public.mafia_players%rowtype;
begin
  me := public.mafia_me(p_room, array['night']);
  select * into t from public.mafia_players x where x.room_id = p_room and x.seat = p_seat and x.alive;
  if not found then raise exception 'mafia_bad_target'; end if;
  if me.role = 'mafia' and t.role = 'mafia' then raise exception 'mafia_bad_target'; end if;
  if me.role in ('commissar', 'citizen') and t.seat = me.seat then raise exception 'mafia_bad_target'; end if;
  if me.role = 'doctor' and t.seat is not distinct from me.last_heal then raise exception 'mafia_same_heal'; end if;
  update public.mafia_players x set pick = p_seat where x.room_id = p_room and x.user_id = me.user_id;
end $function$;
revoke all on function public.mafia_pick(bigint, integer) from public, anon;
grant execute on function public.mafia_pick(bigint, integer) to authenticated;

-- «Готов к голосованию»
create or replace function public.mafia_ready(p_room bigint)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare me public.mafia_players%rowtype;
begin
  me := public.mafia_me(p_room, array['day']);
  update public.mafia_players x set ready = true where x.room_id = p_room and x.user_id = me.user_id;
  update public.mafia_rooms x set version = x.version + 1 where x.id = p_room;
  perform public.mafia_day_check(p_room);
end $function$;
revoke all on function public.mafia_ready(bigint) from public, anon;
grant execute on function public.mafia_ready(bigint) to authenticated;

-- Голос днём: место игрока или -1 (воздержаться). Один раз.
create or replace function public.mafia_vote(p_room bigint, p_seat integer)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare me public.mafia_players%rowtype; g public.mafia_rooms%rowtype;
begin
  me := public.mafia_me(p_room, array['vote', 'revote']);
  select * into g from public.mafia_rooms x where x.id = p_room;
  if me.vote is not null then raise exception 'mafia_voted'; end if;
  if p_seat is null then raise exception 'mafia_bad_target'; end if;
  if p_seat <> -1 then
    if p_seat = me.seat or not exists (select 1 from public.mafia_players x where x.room_id = p_room and x.seat = p_seat and x.alive)
       or (g.phase = 'revote' and not (p_seat = any (g.candidates))) then
      raise exception 'mafia_bad_target';
    end if;
  end if;
  update public.mafia_players x set vote = p_seat where x.room_id = p_room and x.user_id = me.user_id;
  update public.mafia_rooms x set version = x.version + 1 where x.id = p_room;
  perform public.mafia_vote_check(p_room, false);
end $function$;
revoke all on function public.mafia_vote(bigint, integer) from public, anon;
grant execute on function public.mafia_vote(bigint, integer) to authenticated;

-- Выйти: из лобби — просто уйти; из партии — выбыл, роль открывается
create or replace function public.mafia_leave(p_room bigint)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare uid uuid := auth.uid(); g public.mafia_rooms%rowtype; me public.mafia_players%rowtype;
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  perform public.mafia_tick(p_room);
  select * into g from public.mafia_rooms x where x.id = p_room for update;
  if not found then raise exception 'mafia_gone'; end if;
  select * into me from public.mafia_players x where x.room_id = p_room and x.user_id = uid and x.left_at is null;
  if not found then return; end if;
  if g.status = 'open' then
    delete from public.mafia_players x where x.room_id = p_room and x.user_id = uid;
    if g.creator = uid then perform public.mafia_pass_host(p_room); end if;
    if not exists (select 1 from public.mafia_players x where x.room_id = p_room and x.bot_name is null) then
      update public.mafia_rooms x set status = 'cancelled', finished_at = now(), end_reason = 'left', version = x.version + 1 where x.id = p_room;
    else
      update public.mafia_rooms x set version = x.version + 1 where x.id = p_room;
    end if;
    return;
  end if;
  if g.status <> 'play' then
    update public.mafia_players x set left_at = now() where x.room_id = p_room and x.user_id = uid;
    if g.creator = uid then perform public.mafia_pass_host(p_room); end if;
    update public.mafia_rooms x set version = x.version + 1 where x.id = p_room;
    return;
  end if;
  update public.mafia_players x
     set left_at = now(), pick = null, vote = null, ready = false,
         alive = false, out_how = case when x.alive then 'left' else x.out_how end, out_day = case when x.alive then g.day_no else x.out_day end
   where x.room_id = p_room and x.user_id = uid;
  if g.creator = uid then perform public.mafia_pass_host(p_room); end if;
  if me.alive then perform public.mafia_log(p_room, jsonb_build_object('kind', 'left', 'seat', me.seat, 'role', me.role));
  else update public.mafia_rooms x set version = x.version + 1 where x.id = p_room; end if;
  if public.mafia_check_end(p_room) then return; end if;
  if g.phase = 'day' then perform public.mafia_day_check(p_room);
  elsif g.phase in ('vote', 'revote') then perform public.mafia_vote_check(p_room, false);
  end if;
end $function$;
revoke all on function public.mafia_leave(bigint) from public, anon;
grant execute on function public.mafia_leave(bigint) to authenticated;

-- 11. Вид комнаты для телефона. Роль — только своя; роли выбывших видят все; в конце — все роли.
-- Живая мафия видит свою команду и её ночные отметки; живой комиссар — свои проверки. Выбывшие — только общее.
create or replace function public.mafia_view_core(p_room bigint)
returns jsonb
language plpgsql security definer set search_path to ''
as $function$
declare
  uid uuid := auth.uid(); g public.mafia_rooms%rowtype; me public.mafia_players%rowtype; v_players jsonb; v_my jsonb; v_end boolean;
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  update public.mafia_players x set seen_at = now() where x.room_id = p_room and x.user_id = uid and x.left_at is null;
  perform public.mafia_tick(p_room);
  select * into g from public.mafia_rooms x where x.id = p_room;
  if not found then raise exception 'mafia_gone'; end if;
  select * into me from public.mafia_players x where x.room_id = p_room and x.user_id = uid and x.left_at is null;
  if not found then raise exception 'mafia_gone'; end if;
  v_end := g.status = 'finished';
  select coalesce(jsonb_agg(jsonb_build_object(
           'seat', x.seat, 'id', x.user_id, 'bot', x.bot_name is not null,
           'name', coalesce(x.bot_name, pr.display_name, 'Игрок'), 'color', pr.color, 'avatar', pr.avatar,
           'me', x.user_id = uid, 'creator', x.user_id = g.creator, 'left', x.left_at is not null,
           'alive', x.alive, 'out_how', x.out_how, 'out_day', x.out_day, 'online', public.mafia_online(x),
           'ready', g.phase = 'day' and x.ready,
           'voted', g.phase in ('vote', 'revote') and x.vote is not null,
           'role', case when v_end or (g.status = 'play' and not x.alive) or x.user_id = uid then x.role end) order by x.seat), '[]')
    into v_players
    from public.mafia_players x left join public.profiles pr on pr.id = x.user_id and x.bot_name is null
   where x.room_id = p_room and (x.left_at is null or g.status in ('play', 'finished'));
  v_my := jsonb_build_object('seat', me.seat, 'alive', me.alive, 'role', me.role, 'pick', me.pick, 'vote', me.vote, 'ready', me.ready,
                             'last_heal', case when me.role = 'doctor' and me.alive then me.last_heal end);
  if g.status = 'play' and me.alive and me.role = 'mafia' then
    v_my := v_my || jsonb_build_object('team', (select coalesce(jsonb_agg(jsonb_build_object('seat', y.seat, 'alive', y.alive,
              'pick', case when g.phase = 'night' and y.alive then y.pick end) order by y.seat), '[]')
              from public.mafia_players y where y.room_id = p_room and y.role = 'mafia'));
  end if;
  if g.status = 'play' and me.alive and me.role = 'commissar' then
    v_my := v_my || jsonb_build_object('checks', me.checks);
  end if;
  return jsonb_build_object(
    'id', g.id, 'code', g.code, 'status', g.status, 'phase', g.phase, 'test', g.test, 'host', g.creator = uid,
    'day_min', g.day_min, 'day', g.day_no, 'game', g.game_no,
    'n', (select count(*) from public.mafia_players x where x.room_id = p_room and x.left_at is null),
    'mafia_n', (select count(*) from public.mafia_players x where x.room_id = p_room and x.role = 'mafia'),
    'deadline_ms', case when g.deadline is null then null else floor(extract(epoch from g.deadline) * 1000) end,
    'server_ms', floor(extract(epoch from clock_timestamp()) * 1000),
    'candidates', to_jsonb(g.candidates), 'night', g.night_result,
    'verdict', case when g.phase in ('revote', 'verdict') or v_end then g.verdict end,
    'winner', g.winner, 'end_reason', g.end_reason,
    'version', g.version, 'log', g.log, 'players', v_players, 'my', v_my);
end $function$;
revoke all on function public.mafia_view_core(bigint) from public, anon, authenticated;

create or replace function public.mafia_view(p_room bigint)
returns jsonb
language plpgsql security definer set search_path to ''
as $function$
begin
  if public.room_blocked('mafia', p_room, 'view') then raise exception 'room_unavailable'; end if;
  return public.mafia_view_core(p_room);
end $function$;
revoke all on function public.mafia_view(bigint) from public, anon;
grant execute on function public.mafia_view(bigint) to authenticated;

-- Список: открытые комнаты (кроме тестовых и тех, где кто-то в блокировке со мной) и моя текущая
create or replace function public.mafia_list()
returns jsonb
language plpgsql security definer set search_path to ''
as $function$
declare uid uuid := auth.uid(); r record; v jsonb := '[]';
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  for r in select g.id from public.mafia_rooms g
            where g.status in ('open', 'play')
              and (exists (select 1 from public.mafia_players x where x.room_id = g.id and x.user_id = uid and x.left_at is null)
                   or (g.status = 'open' and not g.test))
            order by g.created_at desc limit 40 loop
    perform public.mafia_tick(r.id);
  end loop;
  select coalesce(jsonb_agg(t.j order by t.mine desc, t.created_at desc), '[]') into v from (
    select g.created_at,
           exists (select 1 from public.mafia_players x where x.room_id = g.id and x.user_id = uid and x.left_at is null) mine,
           jsonb_build_object('id', g.id, 'status', g.status, 'test', g.test, 'day_min', g.day_min,
             'mine', exists (select 1 from public.mafia_players x where x.room_id = g.id and x.user_id = uid and x.left_at is null),
             'host_name', (select coalesce(p.display_name, 'Игрок') from public.profiles p where p.id = g.creator),
             'players', (select coalesce(jsonb_agg(jsonb_build_object('id', x.user_id, 'bot', x.bot_name is not null,
                            'name', coalesce(x.bot_name, p.display_name), 'color', p.color, 'avatar', p.avatar) order by x.seat), '[]')
                           from public.mafia_players x left join public.profiles p on p.id = x.user_id and x.bot_name is null
                          where x.room_id = g.id and x.left_at is null)) j
      from public.mafia_rooms g
     where g.status in ('open', 'play')
       and (exists (select 1 from public.mafia_players x where x.room_id = g.id and x.user_id = uid and x.left_at is null)
            or (g.status = 'open' and not g.test and not public.room_blocked('mafia', g.id, 'join')))
     limit 40) t;
  return v;
end $function$;
revoke all on function public.mafia_list() from public, anon;
grant execute on function public.mafia_list() to authenticated;

-- 12. Чистка (расписание раз в 5 минут): забытые комнаты закрываются, старые законченные удаляются
create or replace function public.mafia_cleanup()
returns integer
language plpgsql security definer set search_path to ''
as $function$
declare r record; n integer;
begin
  for r in select g.id from public.mafia_rooms g where g.status in ('open', 'play') loop
    perform public.mafia_tick(r.id);
  end loop;
  delete from public.mafia_rooms g where g.status in ('finished', 'cancelled')
     and coalesce(g.finished_at, g.created_at) < now() - make_interval(days => public.mafia_cfg('mafia_keep_days', 7));
  get diagnostics n = row_count;
  return n;
end $function$;
revoke all on function public.mafia_cleanup() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('mafia-cleanup', '*/5 * * * *', 'select public.mafia_cleanup()');
  end if;
end $$;
