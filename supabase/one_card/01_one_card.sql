-- «ОДНА КАРТА» («Настольные игры»): комнаты на 2–6 человек (потолок — one_card_max_players, до 10), без монет и опыта.
-- Колода 108 карт, карта — число 0..107:
--   0..99 — цветные: цвет = c / 25 (0 красный, 1 жёлтый, 2 зелёный, 3 синий), k = c % 25:
--          k = 0 → «0»; 1..18 → числа 1–9 по две; 19, 20 → «Пропуск» (S); 21, 22 → «Реверс» (R); 23, 24 → «+2» (D);
--   100..103 — «Джокер» (W), 104..107 — «Джокер +4» (F).
-- Всё решает база: колода, руки, очередь, вызов на «+4», «Одна карта!» и «Поймать» (первый запрос побеждает — строка комнаты
-- блокируется for update). Телефон видит только свои карты, сколько карт у других, верх сброса, цвет, направление и очередь.

insert into public.app_settings (key, value) values
  ('one_card_enabled', 'false'),
  ('one_card_rooms_per_hour', '5'),
  ('one_card_max_players', '6'),        -- можно поднять до 10
  ('one_card_lobby_idle_min', '10'),
  ('one_card_lobby_max_min', '60'),
  ('one_card_idle_min', '10'),
  ('one_card_keep_days', '7'),
  ('one_card_turn_sec', '60'),
  ('one_card_afk_limit', '3'),
  ('one_card_pause_sec', '30')
on conflict (key) do nothing;

create or replace function public.one_card_cfg(p_key text, p_def integer)
returns integer
language sql stable security definer set search_path to ''
as $function$
  select coalesce((select case when s.value ~ '^-?[0-9]+$' then s.value::integer end from public.app_settings s where s.key = p_key), p_def)
$function$;
revoke all on function public.one_card_cfg(text, integer) from public, anon, authenticated;

create or replace function public.one_card_on()
returns boolean
language sql stable security definer set search_path to ''
as $function$
  select coalesce((select s.value = 'true' from public.app_settings s where s.key = 'one_card_enabled'), false) or public.is_admin()
$function$;
revoke all on function public.one_card_on() from public, anon, authenticated;

create or replace function public.one_card_max()
returns integer
language sql stable security definer set search_path to ''
as $function$ select greatest(2, least(10, public.one_card_cfg('one_card_max_players', 6))) $function$;
revoke all on function public.one_card_max() from public, anon, authenticated;

create or replace function public.board_flags()
returns jsonb
language sql stable security definer set search_path to ''
as $function$
  select jsonb_build_object('shpion', public.shpion_on(), 'mafia', public.mafia_on(), 'one_card', public.one_card_on())
$function$;
revoke all on function public.board_flags() from public, anon;
grant execute on function public.board_flags() to authenticated;

create table public.one_card_rooms (
  id bigint generated always as identity primary key,
  code text not null unique,
  creator uuid not null references public.profiles (id) on delete cascade,
  opened_by uuid not null,
  test boolean not null default false,
  status text not null default 'open' check (status in ('open', 'play', 'finished', 'cancelled')),
  mode text not null default 'one' check (mode in ('one', '500')),
  phase text check (phase in ('turn', 'pause')),
  game_no integer not null default 0,
  round_no integer not null default 0,
  deck integer[] not null default '{}',
  discard integer[] not null default '{}',
  color integer check (color between 0 and 3),
  dir integer not null default 1 check (dir in (1, -1)),
  first_seat integer,
  turn integer,
  turn_at timestamptz,
  deadline timestamptz,
  drawn integer,                 -- взятая и подходящая карта: её можно сыграть или оставить
  w4_by integer,                 -- кто сыграл «Джокер +4» (ждём решения следующего)
  w4_fair boolean,               -- честно ли сыграли «+4» (знает только база)
  catch_seat integer,            -- у кого одна карта без «Одна карта!» (можно поймать до хода следующего)
  winner_seat integer,
  end_reason text,
  version integer not null default 0,
  log jsonb not null default '[]',
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz
);
create index one_card_rooms_status_idx on public.one_card_rooms (status, created_at);
create index one_card_rooms_opened_idx on public.one_card_rooms (opened_by, created_at);
alter table public.one_card_rooms enable row level security;
revoke all on public.one_card_rooms from anon, authenticated;

create table public.one_card_players (
  room_id bigint not null references public.one_card_rooms (id) on delete cascade,
  user_id uuid not null,
  bot_name text,
  seat integer not null,
  joined_at timestamptz not null default clock_timestamp(),
  seen_at timestamptz not null default now(),
  hand integer[] not null default '{}',
  said boolean not null default false,
  misses integer not null default 0,
  out text check (out in ('afk', 'left')),
  score integer not null default 0,
  round_pts integer,
  left_at timestamptz,
  primary key (room_id, user_id),
  constraint one_card_players_seat_key unique (room_id, seat) deferrable initially deferred
);
create index one_card_players_user_idx on public.one_card_players (user_id);
alter table public.one_card_players enable row level security;
revoke all on public.one_card_players from anon, authenticated;

-- блокировки в обе стороны: + «Одна карта»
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
  elsif p_kind = 'one_card' then
    if p_mode = 'view' and exists (select 1 from public.one_card_players x where x.room_id = p_id and x.user_id = me) then return false; end if;
    return exists (select 1 from public.one_card_players x where x.room_id = p_id and x.bot_name is null and x.left_at is null
      and x.user_id <> me and public.is_blocked(me, x.user_id));
  elsif p_kind = 'poker' then
    if p_mode = 'view' and exists (select 1 from public.poker_seats x where x.table_id = p_id and x.user_id = me and x.left_at is null) then return false; end if;
    return exists (select 1 from public.poker_seats x where x.table_id = p_id and x.bot_name is null and x.left_at is null
      and x.user_id <> me and public.is_blocked(me, x.user_id));
  end if;
  return false;
end $function$;

/* ---------- карты ---------- */
create or replace function public.one_card_col(c integer)
returns integer language sql immutable set search_path to ''
as $function$ select case when c < 100 then c / 25 end $function$;

create or replace function public.one_card_face(c integer)
returns text language sql immutable set search_path to ''
as $function$
  select case when c >= 104 then 'F' when c >= 100 then 'W'
    when c % 25 = 0 then '0' when c % 25 <= 18 then (((c % 25) - 1) / 2 + 1)::text
    when c % 25 <= 20 then 'S' when c % 25 <= 22 then 'R' else 'D' end
$function$;

create or replace function public.one_card_pts(c integer)
returns integer language sql immutable set search_path to ''
as $function$
  select case when c >= 100 then 50 when public.one_card_face(c) in ('S', 'R', 'D') then 20 else public.one_card_face(c)::integer end
$function$;

-- можно ли положить карту c на верх top при текущем цвете
create or replace function public.one_card_fits(c integer, top integer, color integer)
returns boolean language sql immutable set search_path to ''
as $function$
  select c >= 100 or public.one_card_col(c) = color or (top < 100 and public.one_card_face(c) = public.one_card_face(top))
$function$;

create or replace function public.one_card_shuffle(a integer[])
returns integer[] language sql volatile set search_path to ''
as $function$ select coalesce(array_agg(x order by random()), '{}') from unnest(a) x $function$;

create or replace function public.one_card_sort(a integer[])
returns integer[] language sql immutable set search_path to ''
as $function$ select coalesce(array_agg(x order by x), '{}') from unnest(a) x $function$;

-- самый частый цвет в руке (для ботов и хода по времени)
create or replace function public.one_card_best_color(a integer[])
returns integer language sql volatile set search_path to ''
as $function$
  select coalesce((select public.one_card_col(x) from unnest(a) x where x < 100 group by 1 order by count(*) desc, random() limit 1),
    floor(random() * 4)::integer)
$function$;
revoke all on function public.one_card_col(integer), public.one_card_face(integer), public.one_card_pts(integer),
  public.one_card_fits(integer, integer, integer), public.one_card_shuffle(integer[]), public.one_card_sort(integer[]),
  public.one_card_best_color(integer[]) from public, anon, authenticated;

/* ---------- служебное ---------- */
create or replace function public.one_card_bot_list()
returns table (i integer, id uuid, name text)
language sql immutable set search_path to ''
as $function$
  select k, md5('one-card-bot-' || k)::uuid,
    (array['Бот Альфа', 'Бот Бета', 'Бот Гамма', 'Бот Дельта', 'Бот Эпсилон', 'Бот Дзета', 'Бот Эта', 'Бот Тета', 'Бот Йота'])[k]
  from generate_series(1, 9) k
$function$;
revoke all on function public.one_card_bot_list() from public, anon, authenticated;

create or replace function public.one_card_log(p_room bigint, p_entry jsonb)
returns void
language sql security definer set search_path to ''
as $function$
  update public.one_card_rooms g
  set log = (select coalesce(jsonb_agg(e order by (e ->> 'i')::integer), '[]'::jsonb)
      from (select e from jsonb_array_elements(g.log || jsonb_build_array(p_entry || jsonb_build_object('i',
        coalesce((select max((x ->> 'i')::integer) from jsonb_array_elements(g.log) x), 0) + 1))) e
        order by (e ->> 'i')::integer desc limit 30) t),
      version = g.version + 1
  where g.id = p_room
$function$;
revoke all on function public.one_card_log(bigint, jsonb) from public, anon, authenticated;

create or replace function public.one_card_new_code()
returns text
language plpgsql volatile security definer set search_path to ''
as $function$
declare abc text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; c text; k integer;
begin
  loop
    c := '';
    for k in 1..6 loop c := c || substr(abc, 1 + floor(random() * length(abc))::integer, 1); end loop;
    exit when not exists (select 1 from public.one_card_rooms r where r.code = c);
  end loop;
  return c;
end $function$;
revoke all on function public.one_card_new_code() from public, anon, authenticated;

create or replace function public.one_card_online(p public.one_card_players)
returns boolean
language sql stable set search_path to ''
as $function$ select p.bot_name is not null or p.seen_at > now() - interval '20 seconds' $function$;
revoke all on function public.one_card_online(public.one_card_players) from public, anon, authenticated;

create or replace function public.one_card_pass_host(p_room bigint)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare v uuid;
begin
  select x.user_id into v from public.one_card_players x
  where x.room_id = p_room and x.bot_name is null and x.left_at is null order by (x.out is not null), x.joined_at limit 1;
  if v is not null then update public.one_card_rooms g set creator = v where g.id = p_room; end if;
end $function$;
revoke all on function public.one_card_pass_host(bigint) from public, anon, authenticated;

create or replace function public.one_card_busy(p_user uuid)
returns boolean
language sql stable security definer set search_path to ''
as $function$
  select exists (select 1 from public.one_card_players x join public.one_card_rooms r on r.id = x.room_id
    where x.user_id = p_user and x.left_at is null and x.out is null and r.status in ('open', 'play'))
$function$;
revoke all on function public.one_card_busy(uuid) from public, anon, authenticated;

-- места тех, кто в игре, по порядку
create or replace function public.one_card_active(p_room bigint)
returns integer[]
language sql stable security definer set search_path to ''
as $function$
  select coalesce(array_agg(x.seat order by x.seat), '{}') from public.one_card_players x
  where x.room_id = p_room and x.out is null and x.left_at is null
$function$;
revoke all on function public.one_card_active(bigint) from public, anon, authenticated;

-- через p_steps мест от p_from по направлению p_dir (p_from может быть уже не в игре)
create or replace function public.one_card_step(p_room bigint, p_from integer, p_steps integer, p_dir integer)
returns integer
language plpgsql stable security definer set search_path to ''
as $function$
declare a integer[] := public.one_card_active(p_room); n integer := coalesce(array_length(a, 1), 0); i integer; c integer;
begin
  if n = 0 then return null; end if;
  i := array_position(a, p_from);
  if i is not null then
    return a[(((i - 1 + p_dir * p_steps) % n) + n) % n + 1];
  end if;
  select count(*) into c from unnest(a) s where s < p_from;
  if p_dir = 1 then return a[(((c + p_steps - 1) % n) + n) % n + 1]; end if;
  return a[(((c - p_steps) % n) + n) % n + 1];
end $function$;
revoke all on function public.one_card_step(bigint, integer, integer, integer) from public, anon, authenticated;

-- выдать игроку n карт (кончилась колода — перемешать сброс, кроме верхней); вернуть выданные
create or replace function public.one_card_give(p_room bigint, p_seat integer, p_n integer)
returns integer[]
language plpgsql security definer set search_path to ''
as $function$
declare g public.one_card_rooms%rowtype; got integer[] := '{}'; k integer;
begin
  select * into g from public.one_card_rooms x where x.id = p_room for update;
  for k in 1..p_n loop
    if coalesce(array_length(g.deck, 1), 0) = 0 then
      if coalesce(array_length(g.discard, 1), 0) <= 1 then exit; end if;
      g.deck := public.one_card_shuffle(g.discard[1:array_length(g.discard, 1) - 1]);
      g.discard := array[g.discard[array_length(g.discard, 1)]];
      perform public.one_card_log(p_room, jsonb_build_object('kind', 'reshuffle'));
    end if;
    got := got || g.deck[1];
    g.deck := g.deck[2:];
  end loop;
  update public.one_card_rooms x set deck = g.deck, discard = g.discard where x.id = p_room;
  update public.one_card_players x set hand = x.hand || got, said = case when cardinality(x.hand || got) > 1 then false else x.said end
  where x.room_id = p_room and x.seat = p_seat;
  return got;
end $function$;
revoke all on function public.one_card_give(bigint, integer, integer) from public, anon, authenticated;

create or replace function public.one_card_turn_to(p_room bigint, p_seat integer)
returns void
language sql security definer set search_path to ''
as $function$
  update public.one_card_rooms x
  set turn = p_seat, turn_at = now(), deadline = now() + make_interval(secs => public.one_card_cfg('one_card_turn_sec', 60)),
      drawn = null, version = x.version + 1
  where x.id = p_room
$function$;
revoke all on function public.one_card_turn_to(bigint, integer) from public, anon, authenticated;

/* ---------- раздача, конец раунда и партии ---------- */
create or replace function public.one_card_deal(p_room bigint)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare g public.one_card_rooms%rowtype; v_deck integer[]; p record; v_top integer; v_first integer; f text; v_turn integer;
begin
  select * into g from public.one_card_rooms x where x.id = p_room for update;
  v_deck := public.one_card_shuffle(array(select generate_series(0, 107)));
  update public.one_card_players x set hand = '{}', said = false, misses = 0, round_pts = null where x.room_id = p_room;
  for p in select x.seat from public.one_card_players x where x.room_id = p_room and x.out is null and x.left_at is null order by x.seat loop
    update public.one_card_players x set hand = v_deck[1:7] where x.room_id = p_room and x.seat = p.seat;
    v_deck := v_deck[8:];
  end loop;
  while v_deck[1] >= 104 loop   -- «Джокер +4» первым не открывают
    v_deck := public.one_card_shuffle(v_deck);
  end loop;
  v_top := v_deck[1];
  v_deck := v_deck[2:];
  if g.first_seat is null or g.round_no = 0 then
    select x.seat into v_first from public.one_card_players x where x.room_id = p_room and x.out is null and x.left_at is null order by random() limit 1;
  else
    v_first := public.one_card_step(p_room, g.first_seat, 1, 1);
  end if;
  update public.one_card_rooms x
  set status = 'play', phase = 'turn', round_no = x.round_no + 1, deck = v_deck, discard = array[v_top],
      color = public.one_card_col(v_top), dir = 1, first_seat = v_first, drawn = null, w4_by = null, w4_fair = null,
      catch_seat = null, winner_seat = null, end_reason = null, started_at = coalesce(x.started_at, now()), finished_at = null
  where x.id = p_room;
  perform public.one_card_log(p_room, jsonb_build_object('kind', 'deal', 'round', g.round_no + 1, 'card', v_top));
  f := public.one_card_face(v_top);
  if f = 'S' then
    v_turn := public.one_card_step(p_room, v_first, 1, 1);
    perform public.one_card_log(p_room, jsonb_build_object('kind', 'skip', 'seat', v_first));
  elsif f = 'R' then
    update public.one_card_rooms x set dir = -1 where x.id = p_room;
    v_turn := public.one_card_step(p_room, v_first, 1, -1);
  elsif f = 'D' then
    perform public.one_card_give(p_room, v_first, 2);
    perform public.one_card_log(p_room, jsonb_build_object('kind', 'take', 'seat', v_first, 'n', 2, 'why', 'd2'));
    v_turn := public.one_card_step(p_room, v_first, 1, 1);
  else
    v_turn := v_first;   -- «Джокер» — первый сам выберет цвет
  end if;
  perform public.one_card_turn_to(p_room, v_turn);
end $function$;
revoke all on function public.one_card_deal(bigint) from public, anon, authenticated;

create or replace function public.one_card_finish(p_room bigint, p_winner integer, p_reason text)
returns void
language plpgsql security definer set search_path to ''
as $function$
begin
  update public.one_card_rooms x
  set status = 'finished', phase = null, finished_at = now(), winner_seat = p_winner, end_reason = p_reason,
      deadline = null, turn = null, drawn = null, w4_by = null, catch_seat = null, version = x.version + 1
  where x.id = p_room;
  perform public.one_card_log(p_room, jsonb_build_object('kind', 'end', 'winner', p_winner, 'reason', p_reason));
end $function$;
revoke all on function public.one_card_finish(bigint, integer, text) from public, anon, authenticated;

-- кто-то сбросил все карты: очки, затем пауза до следующего раунда или конец партии
create or replace function public.one_card_round_end(p_room bigint, p_winner integer)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare g public.one_card_rooms%rowtype; v_sum integer; v_score integer;
begin
  select * into g from public.one_card_rooms x where x.id = p_room for update;
  update public.one_card_players x set round_pts = (select coalesce(sum(public.one_card_pts(c)), 0)::integer from unnest(x.hand) c)
  where x.room_id = p_room and x.seat <> p_winner and x.out is null and x.left_at is null;
  select coalesce(sum(x.round_pts), 0)::integer into v_sum from public.one_card_players x
  where x.room_id = p_room and x.seat <> p_winner and x.out is null and x.left_at is null;
  update public.one_card_players x set round_pts = v_sum, score = x.score + v_sum where x.room_id = p_room and x.seat = p_winner
  returning x.score into v_score;
  perform public.one_card_log(p_room, jsonb_build_object('kind', 'round', 'winner', p_winner, 'pts', v_sum, 'round', g.round_no));
  if g.mode = 'one' or v_score >= 500 then
    perform public.one_card_finish(p_room, p_winner, 'done');
    return;
  end if;
  update public.one_card_rooms x
  set phase = 'pause', winner_seat = p_winner, turn = null, drawn = null, w4_by = null, catch_seat = null,
      deadline = now() + make_interval(secs => public.one_card_cfg('one_card_pause_sec', 30)), version = x.version + 1
  where x.id = p_room;
end $function$;
revoke all on function public.one_card_round_end(bigint, integer) from public, anon, authenticated;

-- остался один (или никого из людей) — партия окончена
create or replace function public.one_card_alone_check(p_room bigint)
returns boolean
language plpgsql security definer set search_path to ''
as $function$
declare a integer[] := public.one_card_active(p_room);
begin
  if (select status from public.one_card_rooms where id = p_room) <> 'play' then return true; end if;
  if not exists (select 1 from public.one_card_players x where x.room_id = p_room and x.out is null and x.left_at is null and x.bot_name is null) then
    perform public.one_card_finish(p_room, null, 'left');
    return true;
  end if;
  if coalesce(array_length(a, 1), 0) < 2 then
    perform public.one_card_finish(p_room, a[1], 'alone');
    return true;
  end if;
  return false;
end $function$;
revoke all on function public.one_card_alone_check(bigint) from public, anon, authenticated;

-- убрать игрока из партии: его карты уходят в колоду
create or replace function public.one_card_kick(p_room bigint, p_seat integer, p_how text)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare g public.one_card_rooms%rowtype; v_hand integer[];
begin
  select * into g from public.one_card_rooms x where x.id = p_room for update;
  select x.hand into v_hand from public.one_card_players x where x.room_id = p_room and x.seat = p_seat;
  update public.one_card_players x set out = p_how, said = false, hand = '{}' where x.room_id = p_room and x.seat = p_seat;
  -- карты — в колоду; выбыл тот, кто ждал «+4» или кто его сыграл, — ожидание снимается
  update public.one_card_rooms x set deck = public.one_card_shuffle(x.deck || coalesce(v_hand, '{}')),
    catch_seat = case when x.catch_seat = p_seat then null else x.catch_seat end,
    w4_by = case when x.w4_by = p_seat or x.turn = p_seat then null else x.w4_by end,
    w4_fair = case when x.w4_by = p_seat or x.turn = p_seat then null else x.w4_fair end
  where x.id = p_room;
  perform public.one_card_log(p_room, jsonb_build_object('kind', 'out', 'seat', p_seat, 'how', p_how));
  if public.one_card_alone_check(p_room) then return; end if;
  if g.status = 'play' and g.phase = 'turn' and g.turn = p_seat then
    perform public.one_card_turn_to(p_room, public.one_card_step(p_room, p_seat, 1, g.dir));
  end if;
end $function$;
revoke all on function public.one_card_kick(bigint, integer, text) from public, anon, authenticated;

/* ---------- ходы (от имени места; проверки — здесь же) ---------- */
-- общая проверка хода: партия идёт, сейчас ход этого места. Закрывает окно «Поймать» (ход следующего начался).
create or replace function public.one_card_turn_check(p_room bigint, p_seat integer)
returns public.one_card_rooms
language plpgsql security definer set search_path to ''
as $function$
declare g public.one_card_rooms%rowtype;
begin
  select * into g from public.one_card_rooms x where x.id = p_room for update;
  if g.status <> 'play' or g.phase <> 'turn' or g.turn is distinct from p_seat then raise exception 'one_card_not_turn'; end if;
  if g.catch_seat is not null then
    update public.one_card_rooms x set catch_seat = null where x.id = p_room;
    g.catch_seat := null;
  end if;
  return g;
end $function$;
revoke all on function public.one_card_turn_check(bigint, integer) from public, anon, authenticated;

create or replace function public.one_card_play_as(p_room bigint, p_seat integer, p_card integer, p_color integer)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare g public.one_card_rooms%rowtype; p public.one_card_players%rowtype; f text; v_top integer; v_hand integer[]; v_n integer; v_next integer;
begin
  g := public.one_card_turn_check(p_room, p_seat);
  if g.w4_by is not null then raise exception 'one_card_w4_first'; end if;
  if g.color is null then raise exception 'one_card_color_first'; end if;
  select * into p from public.one_card_players x where x.room_id = p_room and x.seat = p_seat;
  if p_card is null or not (p_card = any (p.hand)) then raise exception 'one_card_bad_card'; end if;
  if g.drawn is not null and p_card <> g.drawn then raise exception 'one_card_only_drawn'; end if;
  v_top := g.discard[array_length(g.discard, 1)];
  if not public.one_card_fits(p_card, v_top, g.color) then raise exception 'one_card_bad_card'; end if;
  if p_card >= 100 and (p_color is null or p_color not between 0 and 3) then raise exception 'one_card_need_color'; end if;
  f := public.one_card_face(p_card);
  v_hand := array_remove(p.hand, p_card);
  v_n := coalesce(array_length(v_hand, 1), 0);
  update public.one_card_players x set hand = v_hand, misses = case when p_seat = x.seat then 0 else x.misses end,
    said = case when v_n = 1 then x.said else false end
  where x.room_id = p_room and x.seat = p_seat;
  update public.one_card_rooms x set discard = x.discard || p_card,
    color = case when p_card >= 100 then p_color else public.one_card_col(p_card) end
  where x.id = p_room;
  perform public.one_card_log(p_room, jsonb_build_object('kind', 'play', 'seat', p_seat, 'card', p_card,
    'color', case when p_card >= 100 then p_color end, 'left', v_n));
  v_next := public.one_card_step(p_room, p_seat, 1, g.dir);
  if v_n = 0 then
    if f = 'D' then
      perform public.one_card_give(p_room, v_next, 2);
      perform public.one_card_log(p_room, jsonb_build_object('kind', 'take', 'seat', v_next, 'n', 2, 'why', 'd2'));
    elsif f = 'F' then
      perform public.one_card_give(p_room, v_next, 4);
      perform public.one_card_log(p_room, jsonb_build_object('kind', 'take', 'seat', v_next, 'n', 4, 'why', 'w4'));
    end if;
    perform public.one_card_round_end(p_room, p_seat);
    return;
  end if;
  if f = 'S' then
    perform public.one_card_log(p_room, jsonb_build_object('kind', 'skip', 'seat', v_next));
    perform public.one_card_turn_to(p_room, public.one_card_step(p_room, p_seat, 2, g.dir));
  elsif f = 'R' then
    update public.one_card_rooms x set dir = -x.dir where x.id = p_room;
    if array_length(public.one_card_active(p_room), 1) = 2 then
      perform public.one_card_log(p_room, jsonb_build_object('kind', 'skip', 'seat', v_next));
      perform public.one_card_turn_to(p_room, p_seat);
    else
      perform public.one_card_turn_to(p_room, public.one_card_step(p_room, p_seat, 1, -g.dir));
    end if;
  elsif f = 'D' then
    perform public.one_card_give(p_room, v_next, 2);
    perform public.one_card_log(p_room, jsonb_build_object('kind', 'take', 'seat', v_next, 'n', 2, 'why', 'd2'));
    perform public.one_card_turn_to(p_room, public.one_card_step(p_room, p_seat, 2, g.dir));
  elsif f = 'F' then
    update public.one_card_rooms x set w4_by = p_seat,
      w4_fair = not exists (select 1 from unnest(v_hand) c where public.one_card_col(c) = g.color)
    where x.id = p_room;
    perform public.one_card_turn_to(p_room, v_next);
  else
    perform public.one_card_turn_to(p_room, v_next);
  end if;
  if v_n = 1 and not (select x.said from public.one_card_players x where x.room_id = p_room and x.seat = p_seat) then
    update public.one_card_rooms x set catch_seat = p_seat where x.id = p_room;
  end if;
end $function$;
revoke all on function public.one_card_play_as(bigint, integer, integer, integer) from public, anon, authenticated;

create or replace function public.one_card_color_as(p_room bigint, p_seat integer, p_color integer)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare g public.one_card_rooms%rowtype;
begin
  g := public.one_card_turn_check(p_room, p_seat);
  if g.color is not null then raise exception 'one_card_phase'; end if;
  if p_color is null or p_color not between 0 and 3 then raise exception 'one_card_need_color'; end if;
  update public.one_card_rooms x set color = p_color, version = x.version + 1 where x.id = p_room;
  update public.one_card_players x set misses = 0 where x.room_id = p_room and x.seat = p_seat;
  perform public.one_card_log(p_room, jsonb_build_object('kind', 'color', 'seat', p_seat, 'color', p_color));
end $function$;
revoke all on function public.one_card_color_as(bigint, integer, integer) from public, anon, authenticated;

create or replace function public.one_card_draw_as(p_room bigint, p_seat integer, p_auto boolean default false)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare g public.one_card_rooms%rowtype; got integer[];
begin
  g := public.one_card_turn_check(p_room, p_seat);
  if g.w4_by is not null then raise exception 'one_card_w4_first'; end if;
  if g.color is null then raise exception 'one_card_color_first'; end if;
  if g.drawn is not null then raise exception 'one_card_phase'; end if;
  got := public.one_card_give(p_room, p_seat, 1);
  if not p_auto then update public.one_card_players x set misses = 0 where x.room_id = p_room and x.seat = p_seat; end if;
  perform public.one_card_log(p_room, jsonb_build_object('kind', 'draw', 'seat', p_seat, 'n', coalesce(array_length(got, 1), 0)));
  if not p_auto and coalesce(array_length(got, 1), 0) = 1
     and public.one_card_fits(got[1], g.discard[array_length(g.discard, 1)], g.color) then
    update public.one_card_rooms x set drawn = got[1], version = x.version + 1 where x.id = p_room;
  else
    perform public.one_card_turn_to(p_room, public.one_card_step(p_room, p_seat, 1, g.dir));
  end if;
end $function$;
revoke all on function public.one_card_draw_as(bigint, integer, boolean) from public, anon, authenticated;

create or replace function public.one_card_keep_as(p_room bigint, p_seat integer)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare g public.one_card_rooms%rowtype;
begin
  g := public.one_card_turn_check(p_room, p_seat);
  if g.drawn is null then raise exception 'one_card_phase'; end if;
  perform public.one_card_log(p_room, jsonb_build_object('kind', 'keep', 'seat', p_seat));
  perform public.one_card_turn_to(p_room, public.one_card_step(p_room, p_seat, 1, g.dir));
end $function$;
revoke all on function public.one_card_keep_as(bigint, integer) from public, anon, authenticated;

-- ответ на «Джокер +4»: p_challenge = true — проверить, false — взять 4
create or replace function public.one_card_w4_as(p_room bigint, p_seat integer, p_challenge boolean)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare g public.one_card_rooms%rowtype;
begin
  g := public.one_card_turn_check(p_room, p_seat);
  if g.w4_by is null then raise exception 'one_card_phase'; end if;
  update public.one_card_rooms x set w4_by = null, w4_fair = null where x.id = p_room;
  if not p_challenge then
    perform public.one_card_give(p_room, p_seat, 4);
    perform public.one_card_log(p_room, jsonb_build_object('kind', 'take', 'seat', p_seat, 'n', 4, 'why', 'w4'));
    perform public.one_card_turn_to(p_room, public.one_card_step(p_room, p_seat, 1, g.dir));
  elsif not g.w4_fair then
    -- нечестно: берёт тот, кто сыграл; проверявший ходит как обычно
    perform public.one_card_log(p_room, jsonb_build_object('kind', 'challenge', 'seat', p_seat, 'by', g.w4_by, 'fair', false));
    perform public.one_card_give(p_room, g.w4_by, 4);
    perform public.one_card_log(p_room, jsonb_build_object('kind', 'take', 'seat', g.w4_by, 'n', 4, 'why', 'unfair'));
    perform public.one_card_turn_to(p_room, p_seat);
  else
    perform public.one_card_log(p_room, jsonb_build_object('kind', 'challenge', 'seat', p_seat, 'by', g.w4_by, 'fair', true));
    perform public.one_card_give(p_room, p_seat, 6);
    perform public.one_card_log(p_room, jsonb_build_object('kind', 'take', 'seat', p_seat, 'n', 6, 'why', 'fair'));
    perform public.one_card_turn_to(p_room, public.one_card_step(p_room, p_seat, 1, g.dir));
  end if;
  update public.one_card_players x set misses = 0 where x.room_id = p_room and x.seat = p_seat;
end $function$;
revoke all on function public.one_card_w4_as(bigint, integer, boolean) from public, anon, authenticated;

-- «Одна карта!»: заранее (свой ход, две карты) или пока тебя не поймали
create or replace function public.one_card_say_as(p_room bigint, p_seat integer)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare g public.one_card_rooms%rowtype; p public.one_card_players%rowtype;
begin
  select * into g from public.one_card_rooms x where x.id = p_room for update;
  select * into p from public.one_card_players x where x.room_id = p_room and x.seat = p_seat;
  if g.status <> 'play' or g.phase <> 'turn' or p.out is not null then raise exception 'one_card_phase'; end if;
  if g.catch_seat = p_seat then
    update public.one_card_rooms x set catch_seat = null where x.id = p_room;
  elsif not (g.turn = p_seat and cardinality(p.hand) = 2 and g.w4_by is null) then
    raise exception 'one_card_late';
  end if;
  if p.said then return; end if;
  update public.one_card_players x set said = true where x.room_id = p_room and x.seat = p_seat;
  perform public.one_card_log(p_room, jsonb_build_object('kind', 'say', 'seat', p_seat));
end $function$;
revoke all on function public.one_card_say_as(bigint, integer) from public, anon, authenticated;

create or replace function public.one_card_catch_as(p_room bigint, p_seat integer)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare g public.one_card_rooms%rowtype; v integer;
begin
  select * into g from public.one_card_rooms x where x.id = p_room for update;
  if g.status <> 'play' or g.phase <> 'turn' then raise exception 'one_card_phase'; end if;
  if not exists (select 1 from public.one_card_players x where x.room_id = p_room and x.seat = p_seat and x.out is null and x.left_at is null) then
    raise exception 'one_card_phase';
  end if;
  v := g.catch_seat;
  if v is null or v = p_seat then raise exception 'one_card_late'; end if;
  update public.one_card_rooms x set catch_seat = null where x.id = p_room;
  perform public.one_card_log(p_room, jsonb_build_object('kind', 'catch', 'seat', v, 'by', p_seat));
  perform public.one_card_give(p_room, v, 2);
  perform public.one_card_log(p_room, jsonb_build_object('kind', 'take', 'seat', v, 'n', 2, 'why', 'catch'));
end $function$;
revoke all on function public.one_card_catch_as(bigint, integer) from public, anon, authenticated;

-- время хода вышло: взять карту и пропустить ход (на «+4» — взять 4); три раза подряд — вне игры
create or replace function public.one_card_timeout(p_room bigint)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare g public.one_card_rooms%rowtype; v_seat integer; v_miss integer; v_hand integer[];
begin
  select * into g from public.one_card_rooms x where x.id = p_room for update;
  v_seat := g.turn;
  update public.one_card_players x set misses = x.misses + 1 where x.room_id = p_room and x.seat = v_seat
  returning x.misses, x.hand into v_miss, v_hand;
  perform public.one_card_log(p_room, jsonb_build_object('kind', 'timeout', 'seat', v_seat));
  if v_miss >= public.one_card_cfg('one_card_afk_limit', 3) then
    update public.one_card_rooms x set catch_seat = null where x.id = p_room;
    perform public.one_card_kick(p_room, v_seat, 'afk');
    return;
  end if;
  if g.w4_by is not null then
    perform public.one_card_w4_as(p_room, v_seat, false);
  elsif g.drawn is not null then
    perform public.one_card_keep_as(p_room, v_seat);
  else
    if g.color is null then
      update public.one_card_rooms x set color = public.one_card_best_color(v_hand) where x.id = p_room;
    end if;
    perform public.one_card_draw_as(p_room, v_seat, true);
  end if;
  update public.one_card_players x set misses = v_miss where x.room_id = p_room and x.seat = v_seat;
end $function$;
revoke all on function public.one_card_timeout(bigint) from public, anon, authenticated;

-- ход бота (тестовые комнаты)
create or replace function public.one_card_bot_move(p_room bigint)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare g public.one_card_rooms%rowtype; p public.one_card_players%rowtype; v_top integer; v_card integer;
begin
  select * into g from public.one_card_rooms x where x.id = p_room for update;
  select * into p from public.one_card_players x where x.room_id = p_room and x.seat = g.turn;
  v_top := g.discard[array_length(g.discard, 1)];
  if g.color is null then perform public.one_card_color_as(p_room, p.seat, public.one_card_best_color(p.hand)); return; end if;
  if g.w4_by is not null then perform public.one_card_w4_as(p_room, p.seat, random() < 0.3); return; end if;
  if g.drawn is not null then v_card := g.drawn;
  else
    select c into v_card from unnest(p.hand) c where public.one_card_fits(c, v_top, g.color)
    order by (c >= 100), random() limit 1;
  end if;
  if v_card is null then perform public.one_card_draw_as(p_room, p.seat); return; end if;
  if cardinality(p.hand) = 2 and random() < 0.85 then perform public.one_card_say_as(p_room, p.seat); end if;
  perform public.one_card_play_as(p_room, p.seat, v_card,
    case when v_card >= 100 then public.one_card_best_color(array_remove(p.hand, v_card)) end);
end $function$;
revoke all on function public.one_card_bot_move(bigint) from public, anon, authenticated;

create or replace function public.one_card_tick(p_room bigint)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare g public.one_card_rooms%rowtype; v_seen timestamptz; v_bot integer; v_turn_bot boolean;
begin
  select * into g from public.one_card_rooms x where x.id = p_room for update;
  if not found or g.status in ('finished', 'cancelled') then return; end if;
  select max(x.seen_at) into v_seen from public.one_card_players x
  where x.room_id = p_room and x.bot_name is null and x.left_at is null and x.out is null;
  if g.status = 'open' then
    if v_seen is null or v_seen < now() - make_interval(mins => public.one_card_cfg('one_card_lobby_idle_min', 10))
       or g.created_at < now() - make_interval(mins => public.one_card_cfg('one_card_lobby_max_min', 60)) then
      update public.one_card_rooms x set status = 'cancelled', finished_at = now(), end_reason = 'idle', version = x.version + 1 where x.id = p_room;
    end if;
    return;
  end if;
  if v_seen is null or v_seen < now() - make_interval(mins => public.one_card_cfg('one_card_idle_min', 10)) then
    perform public.one_card_finish(p_room, null, 'idle');
    return;
  end if;
  if g.phase = 'pause' then
    if g.deadline <= now() then perform public.one_card_deal(p_room); end if;
    return;
  end if;
  if g.test then
    -- бот ловит того, кто забыл сказать «Одна карта!» (через секунду)
    if g.catch_seat is not null and g.turn_at < now() - interval '1 second' then
      select x.seat into v_bot from public.one_card_players x
      where x.room_id = p_room and x.bot_name is not null and x.out is null and x.seat <> g.catch_seat order by random() limit 1;
      if v_bot is not null and random() < 0.6 then perform public.one_card_catch_as(p_room, v_bot); end if;
      select * into g from public.one_card_rooms x where x.id = p_room;
    end if;
    select x.bot_name is not null into v_turn_bot from public.one_card_players x where x.room_id = p_room and x.seat = g.turn;
    if v_turn_bot and g.turn_at < now() - interval '1.5 seconds' and g.deadline > now() then
      perform public.one_card_bot_move(p_room);
      return;
    end if;
  end if;
  if g.status = 'play' and g.phase = 'turn' and g.deadline <= now() then perform public.one_card_timeout(p_room); end if;
end $function$;
revoke all on function public.one_card_tick(bigint) from public, anon, authenticated;

/* ---------- комнаты ---------- */
create or replace function public.one_card_create_core(p_mode text default 'one', p_test boolean default false)
returns bigint
language plpgsql security definer set search_path to ''
as $function$
declare uid uuid := auth.uid(); v_id bigint;
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  if not public.one_card_on() then raise exception 'one_card_off'; end if;
  p_test := coalesce(p_test, false);
  if p_test and not public.is_admin() then raise exception 'not_admin'; end if;
  if p_mode is null or p_mode not in ('one', '500') then raise exception 'one_card_bad_settings'; end if;
  perform pg_advisory_xact_lock(hashtext('one_card:user:' || uid::text));
  if public.one_card_busy(uid) then raise exception 'one_card_busy'; end if;
  if not p_test and (select count(*) from public.one_card_rooms r where r.opened_by = uid and not r.test
      and r.created_at > now() - interval '1 hour') >= public.one_card_cfg('one_card_rooms_per_hour', 5) then
    raise exception 'one_card_limit';
  end if;
  insert into public.one_card_rooms (code, creator, opened_by, test, mode)
  values (public.one_card_new_code(), uid, uid, p_test, p_mode) returning id into v_id;
  insert into public.one_card_players (room_id, user_id, seat) values (v_id, uid, 0);
  return v_id;
end $function$;
revoke all on function public.one_card_create_core(text, boolean) from public, anon, authenticated;

create or replace function public.one_card_create(p_mode text default 'one', p_test boolean default false)
returns bigint
language plpgsql security definer set search_path to ''
as $function$
begin
  if public.is_restricted() then raise exception 'restricted'; end if;
  return public.one_card_create_core(p_mode, p_test);
end $function$;
revoke all on function public.one_card_create(text, boolean) from public, anon;
grant execute on function public.one_card_create(text, boolean) to authenticated;

create or replace function public.one_card_join_core(p_room bigint)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare uid uuid := auth.uid(); g public.one_card_rooms%rowtype; v_seat integer;
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  perform public.one_card_tick(p_room);
  select * into g from public.one_card_rooms x where x.id = p_room for update;
  if not found or g.status <> 'open' then raise exception 'one_card_gone'; end if;
  if exists (select 1 from public.one_card_players x where x.room_id = p_room and x.user_id = uid and x.left_at is null) then return; end if;
  if g.test then raise exception 'one_card_gone'; end if;
  if not public.one_card_on() then raise exception 'one_card_off'; end if;
  perform pg_advisory_xact_lock(hashtext('one_card:user:' || uid::text));
  if public.one_card_busy(uid) then raise exception 'one_card_busy'; end if;
  if (select count(*) from public.one_card_players x where x.room_id = p_room) >= public.one_card_max() then raise exception 'one_card_full'; end if;
  select min(s) into v_seat from generate_series(0, 9) s where s not in (select x.seat from public.one_card_players x where x.room_id = p_room);
  insert into public.one_card_players (room_id, user_id, seat) values (p_room, uid, v_seat);
  update public.one_card_rooms x set version = x.version + 1 where x.id = p_room;
end $function$;
revoke all on function public.one_card_join_core(bigint) from public, anon, authenticated;

create or replace function public.one_card_join(p_room bigint)
returns void
language plpgsql security definer set search_path to ''
as $function$
begin
  if public.room_blocked('one_card', p_room, 'join') then raise exception 'room_unavailable'; end if;
  perform public.one_card_join_core(p_room);
end $function$;
revoke all on function public.one_card_join(bigint) from public, anon;
grant execute on function public.one_card_join(bigint) to authenticated;

create or replace function public.one_card_join_code(p_code text)
returns bigint
language plpgsql security definer set search_path to ''
as $function$
declare v_id bigint;
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  select r.id into v_id from public.one_card_rooms r where r.code = upper(btrim(coalesce(p_code, ''))) and not r.test;
  if v_id is null then raise exception 'one_card_no_code'; end if;
  if exists (select 1 from public.one_card_players x where x.room_id = v_id and x.user_id = auth.uid() and x.left_at is null) then return v_id; end if;
  perform public.one_card_join(v_id);
  return v_id;
end $function$;
revoke all on function public.one_card_join_code(text) from public, anon;
grant execute on function public.one_card_join_code(text) to authenticated;

create or replace function public.one_card_settings(p_room bigint, p_mode text)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare g public.one_card_rooms%rowtype;
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  select * into g from public.one_card_rooms x where x.id = p_room for update;
  if not found or g.status not in ('open', 'finished') then raise exception 'one_card_gone'; end if;
  if g.creator is distinct from auth.uid() then raise exception 'one_card_not_host'; end if;
  if p_mode is null or p_mode not in ('one', '500') then raise exception 'one_card_bad_settings'; end if;
  update public.one_card_rooms x set mode = p_mode, version = x.version + 1 where x.id = p_room;
end $function$;
revoke all on function public.one_card_settings(bigint, text) from public, anon;
grant execute on function public.one_card_settings(bigint, text) to authenticated;

create or replace function public.one_card_add_bot(p_room bigint)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare g public.one_card_rooms%rowtype; b record; v_seat integer;
begin
  if not public.is_admin() then raise exception 'not_admin'; end if;
  select * into g from public.one_card_rooms x where x.id = p_room for update;
  if not found or g.status <> 'open' or not g.test or g.creator <> auth.uid() then raise exception 'one_card_gone'; end if;
  if (select count(*) from public.one_card_players x where x.room_id = p_room) >= public.one_card_max() then raise exception 'one_card_full'; end if;
  select * into b from public.one_card_bot_list() l where l.id not in (select x.user_id from public.one_card_players x where x.room_id = p_room) order by l.i limit 1;
  select min(s) into v_seat from generate_series(0, 9) s where s not in (select x.seat from public.one_card_players x where x.room_id = p_room);
  insert into public.one_card_players (room_id, user_id, bot_name, seat) values (p_room, b.id, b.name, v_seat);
  update public.one_card_rooms x set version = x.version + 1 where x.id = p_room;
end $function$;
revoke all on function public.one_card_add_bot(bigint) from public, anon;
grant execute on function public.one_card_add_bot(bigint) to authenticated;

create or replace function public.one_card_remove_bot(p_room bigint, p_bot uuid)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare g public.one_card_rooms%rowtype;
begin
  if not public.is_admin() then raise exception 'not_admin'; end if;
  select * into g from public.one_card_rooms x where x.id = p_room for update;
  if not found or g.status <> 'open' or not g.test or g.creator <> auth.uid() then raise exception 'one_card_gone'; end if;
  delete from public.one_card_players x where x.room_id = p_room and x.user_id = p_bot and x.bot_name is not null;
  update public.one_card_rooms x set version = x.version + 1 where x.id = p_room;
end $function$;
revoke all on function public.one_card_remove_bot(bigint, uuid) from public, anon;
grant execute on function public.one_card_remove_bot(bigint, uuid) to authenticated;

create or replace function public.one_card_start(p_room bigint)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare g public.one_card_rooms%rowtype;
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  select * into g from public.one_card_rooms x where x.id = p_room for update;
  if not found or g.status <> 'open' then raise exception 'one_card_gone'; end if;
  if g.creator is distinct from auth.uid() then raise exception 'one_card_not_host'; end if;
  if (select count(*) from public.one_card_players x where x.room_id = p_room and x.left_at is null) < 2 then raise exception 'one_card_few'; end if;
  update public.one_card_rooms x set game_no = x.game_no + 1, round_no = 0, first_seat = null, log = '[]' where x.id = p_room;
  update public.one_card_players x set score = 0 where x.room_id = p_room;
  perform public.one_card_deal(p_room);
end $function$;
revoke all on function public.one_card_start(bigint) from public, anon;
grant execute on function public.one_card_start(bigint) to authenticated;

-- «Следующий раунд» (хозяин, в паузе между раундами режима «До 500»)
create or replace function public.one_card_next(p_room bigint)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare g public.one_card_rooms%rowtype;
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  perform public.one_card_tick(p_room);
  select * into g from public.one_card_rooms x where x.id = p_room for update;
  if not found or g.status <> 'play' or g.phase <> 'pause' then raise exception 'one_card_phase'; end if;
  if g.creator is distinct from auth.uid() then raise exception 'one_card_not_host'; end if;
  perform public.one_card_deal(p_room);
end $function$;
revoke all on function public.one_card_next(bigint) from public, anon;
grant execute on function public.one_card_next(bigint) to authenticated;

-- «Сыграть ещё» (хозяин, после конца партии): те, кто на месте
create or replace function public.one_card_again(p_room bigint)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare g public.one_card_rooms%rowtype; v_n integer; p record; s integer := 0;
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  select * into g from public.one_card_rooms x where x.id = p_room for update;
  if not found or g.status <> 'finished' then raise exception 'one_card_gone'; end if;
  if g.creator is distinct from auth.uid() then raise exception 'one_card_not_host'; end if;
  perform pg_advisory_xact_lock(hashtext('one_card:user:' || auth.uid()::text));
  if public.one_card_busy(auth.uid()) then raise exception 'one_card_busy'; end if;
  delete from public.one_card_players x where x.room_id = p_room
    and (x.left_at is not null or not (public.one_card_online(x) or x.user_id = auth.uid()) or public.one_card_busy(x.user_id));
  update public.one_card_players x set out = null where x.room_id = p_room;
  select count(*) into v_n from public.one_card_players x where x.room_id = p_room;
  if v_n < 2 then raise exception 'one_card_few'; end if;
  for p in select x.user_id from public.one_card_players x where x.room_id = p_room order by x.seat loop
    update public.one_card_players x set seat = s where x.room_id = p_room and x.user_id = p.user_id;
    s := s + 1;
  end loop;
  update public.one_card_rooms x set game_no = x.game_no + 1, round_no = 0, first_seat = null, log = '[]' where x.id = p_room;
  update public.one_card_players x set score = 0 where x.room_id = p_room;
  perform public.one_card_deal(p_room);
end $function$;
revoke all on function public.one_card_again(bigint) from public, anon;
grant execute on function public.one_card_again(bigint) to authenticated;

/* ---------- действия игрока (сайт) ---------- */
create or replace function public.one_card_me(p_room bigint)
returns public.one_card_players
language plpgsql security definer set search_path to ''
as $function$
declare me public.one_card_players%rowtype;
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  perform public.one_card_tick(p_room);
  perform 1 from public.one_card_rooms x where x.id = p_room for update;
  if not found then raise exception 'one_card_gone'; end if;
  select * into me from public.one_card_players x where x.room_id = p_room and x.user_id = auth.uid() and x.left_at is null;
  if not found then raise exception 'one_card_gone'; end if;
  if me.out is not null then raise exception 'one_card_out'; end if;
  update public.one_card_players x set seen_at = now() where x.room_id = p_room and x.user_id = me.user_id;
  return me;
end $function$;
revoke all on function public.one_card_me(bigint) from public, anon, authenticated;

create or replace function public.one_card_play(p_room bigint, p_card integer, p_color integer default null)
returns void language plpgsql security definer set search_path to ''
as $function$ begin perform public.one_card_play_as(p_room, (public.one_card_me(p_room)).seat, p_card, p_color); end $function$;
create or replace function public.one_card_color(p_room bigint, p_color integer)
returns void language plpgsql security definer set search_path to ''
as $function$ begin perform public.one_card_color_as(p_room, (public.one_card_me(p_room)).seat, p_color); end $function$;
create or replace function public.one_card_draw(p_room bigint)
returns void language plpgsql security definer set search_path to ''
as $function$ begin perform public.one_card_draw_as(p_room, (public.one_card_me(p_room)).seat, false); end $function$;
create or replace function public.one_card_keep(p_room bigint)
returns void language plpgsql security definer set search_path to ''
as $function$ begin perform public.one_card_keep_as(p_room, (public.one_card_me(p_room)).seat); end $function$;
create or replace function public.one_card_challenge(p_room bigint)
returns void language plpgsql security definer set search_path to ''
as $function$ begin perform public.one_card_w4_as(p_room, (public.one_card_me(p_room)).seat, true); end $function$;
create or replace function public.one_card_accept(p_room bigint)
returns void language plpgsql security definer set search_path to ''
as $function$ begin perform public.one_card_w4_as(p_room, (public.one_card_me(p_room)).seat, false); end $function$;
create or replace function public.one_card_say(p_room bigint)
returns void language plpgsql security definer set search_path to ''
as $function$ begin perform public.one_card_say_as(p_room, (public.one_card_me(p_room)).seat); end $function$;
create or replace function public.one_card_catch(p_room bigint)
returns void language plpgsql security definer set search_path to ''
as $function$ begin perform public.one_card_catch_as(p_room, (public.one_card_me(p_room)).seat); end $function$;
revoke all on function public.one_card_play(bigint, integer, integer), public.one_card_color(bigint, integer), public.one_card_draw(bigint),
  public.one_card_keep(bigint), public.one_card_challenge(bigint), public.one_card_accept(bigint), public.one_card_say(bigint),
  public.one_card_catch(bigint) from public, anon;
grant execute on function public.one_card_play(bigint, integer, integer), public.one_card_color(bigint, integer), public.one_card_draw(bigint),
  public.one_card_keep(bigint), public.one_card_challenge(bigint), public.one_card_accept(bigint), public.one_card_say(bigint),
  public.one_card_catch(bigint) to authenticated;

create or replace function public.one_card_leave(p_room bigint)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare uid uuid := auth.uid(); g public.one_card_rooms%rowtype; me public.one_card_players%rowtype;
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  perform public.one_card_tick(p_room);
  select * into g from public.one_card_rooms x where x.id = p_room for update;
  if not found then raise exception 'one_card_gone'; end if;
  select * into me from public.one_card_players x where x.room_id = p_room and x.user_id = uid and x.left_at is null;
  if not found then return; end if;
  if g.status = 'open' then
    delete from public.one_card_players x where x.room_id = p_room and x.user_id = uid;
    if g.creator = uid then perform public.one_card_pass_host(p_room); end if;
    if not exists (select 1 from public.one_card_players x where x.room_id = p_room and x.bot_name is null) then
      update public.one_card_rooms x set status = 'cancelled', finished_at = now(), end_reason = 'left', version = x.version + 1 where x.id = p_room;
    else
      update public.one_card_rooms x set version = x.version + 1 where x.id = p_room;
    end if;
    return;
  end if;
  update public.one_card_players x set left_at = now() where x.room_id = p_room and x.user_id = uid;
  if g.creator = uid then perform public.one_card_pass_host(p_room); end if;
  if g.status = 'play' and me.out is null then
    perform public.one_card_kick(p_room, me.seat, 'left');
  else
    update public.one_card_rooms x set version = x.version + 1 where x.id = p_room;
  end if;
end $function$;
revoke all on function public.one_card_leave(bigint) from public, anon;
grant execute on function public.one_card_leave(bigint) to authenticated;

create or replace function public.one_card_view_core(p_room bigint)
returns jsonb
language plpgsql security definer set search_path to ''
as $function$
declare
  uid uuid := auth.uid(); g public.one_card_rooms%rowtype; me public.one_card_players%rowtype; v_players jsonb; v_my jsonb;
  v_top integer; v_open boolean; v_play integer[] := '{}'; v_myturn boolean;
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  update public.one_card_players x set seen_at = now() where x.room_id = p_room and x.user_id = uid and x.left_at is null;
  perform public.one_card_tick(p_room);
  select * into g from public.one_card_rooms x where x.id = p_room;
  if not found then raise exception 'one_card_gone'; end if;
  select * into me from public.one_card_players x where x.room_id = p_room and x.user_id = uid and x.left_at is null;
  if not found then raise exception 'one_card_gone'; end if;
  v_top := g.discard[array_length(g.discard, 1)];
  v_open := g.status = 'finished' or (g.status = 'play' and g.phase = 'pause');   -- после раунда руки видны всем
  select coalesce(jsonb_agg(jsonb_build_object(
      'seat', x.seat, 'id', x.user_id, 'bot', x.bot_name is not null,
      'name', coalesce(x.bot_name, pr.display_name, 'Игрок'), 'color', pr.color, 'avatar', pr.avatar,
      'me', x.user_id = uid, 'creator', x.user_id = g.creator, 'left', x.left_at is not null, 'out', x.out,
      'online', public.one_card_online(x), 'n', cardinality(x.hand), 'score', x.score, 'round_pts', x.round_pts,
      'said', x.said and cardinality(x.hand) <= 2, 'misses', x.misses,
      'hand', case when v_open and x.round_pts is not null then to_jsonb(public.one_card_sort(x.hand)) end) order by x.seat), '[]')
  into v_players
  from public.one_card_players x left join public.profiles pr on pr.id = x.user_id and x.bot_name is null
  where x.room_id = p_room and (x.left_at is null or g.status in ('play', 'finished'));
  v_myturn := g.status = 'play' and g.phase = 'turn' and g.turn = me.seat and me.out is null;
  if v_myturn and g.w4_by is null and g.color is not null then
    if g.drawn is not null then v_play := array[g.drawn];
    else select coalesce(array_agg(c order by c), '{}') into v_play from unnest(me.hand) c where public.one_card_fits(c, v_top, g.color);
    end if;
  end if;
  v_my := jsonb_build_object('seat', me.seat, 'out', me.out, 'hand', to_jsonb(public.one_card_sort(me.hand)), 'said', me.said,
    'turn', v_myturn, 'playable', to_jsonb(v_play), 'drawn', case when v_myturn then g.drawn end,
    'need_color', v_myturn and g.color is null, 'w4', v_myturn and g.w4_by is not null,
    'can_say', me.out is null and g.status = 'play' and g.phase = 'turn' and not me.said
      and (g.catch_seat = me.seat or (v_myturn and cardinality(me.hand) = 2 and cardinality(v_play) > 0)),
    'can_catch', me.out is null and g.status = 'play' and g.phase = 'turn' and g.catch_seat is not null and g.catch_seat <> me.seat);
  return jsonb_build_object(
    'id', g.id, 'code', g.code, 'status', g.status, 'phase', g.phase, 'test', g.test, 'host', g.creator = uid,
    'mode', g.mode, 'max', public.one_card_max(), 'round', g.round_no, 'game', g.game_no,
    'top', v_top, 'color', g.color, 'dir', g.dir, 'deck_n', cardinality(g.deck), 'turn', g.turn,
    'w4_by', g.w4_by, 'catch', g.catch_seat, 'winner', g.winner_seat, 'end_reason', g.end_reason,
    'deadline_ms', case when g.deadline is null then null else floor(extract(epoch from g.deadline) * 1000) end,
    'server_ms', floor(extract(epoch from clock_timestamp()) * 1000),
    'version', g.version, 'log', g.log, 'players', v_players, 'my', v_my);
end $function$;
revoke all on function public.one_card_view_core(bigint) from public, anon, authenticated;

create or replace function public.one_card_view(p_room bigint)
returns jsonb
language plpgsql security definer set search_path to ''
as $function$
begin
  if public.room_blocked('one_card', p_room, 'view') then raise exception 'room_unavailable'; end if;
  return public.one_card_view_core(p_room);
end $function$;
revoke all on function public.one_card_view(bigint) from public, anon;
grant execute on function public.one_card_view(bigint) to authenticated;

create or replace function public.one_card_list()
returns jsonb
language plpgsql security definer set search_path to ''
as $function$
declare uid uuid := auth.uid(); r record; v jsonb := '[]';
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  for r in select g.id from public.one_card_rooms g
    where g.status in ('open', 'play')
      and (exists (select 1 from public.one_card_players x where x.room_id = g.id and x.user_id = uid and x.left_at is null and x.out is null)
        or (g.status = 'open' and not g.test))
    order by g.created_at desc limit 40 loop
    perform public.one_card_tick(r.id);
  end loop;
  select coalesce(jsonb_agg(t.j order by t.mine desc, t.created_at desc), '[]') into v from (
    select g.created_at,
      exists (select 1 from public.one_card_players x where x.room_id = g.id and x.user_id = uid and x.left_at is null and x.out is null) mine,
      jsonb_build_object('id', g.id, 'status', g.status, 'test', g.test, 'mode', g.mode, 'max', public.one_card_max(),
        'mine', exists (select 1 from public.one_card_players x where x.room_id = g.id and x.user_id = uid and x.left_at is null and x.out is null),
        'host_name', (select coalesce(p.display_name, 'Игрок') from public.profiles p where p.id = g.creator),
        'players', (select coalesce(jsonb_agg(jsonb_build_object('id', x.user_id, 'bot', x.bot_name is not null,
            'name', coalesce(x.bot_name, p.display_name), 'color', p.color, 'avatar', p.avatar) order by x.seat), '[]')
          from public.one_card_players x left join public.profiles p on p.id = x.user_id and x.bot_name is null
          where x.room_id = g.id and x.left_at is null and x.out is null)) j
    from public.one_card_rooms g
    where g.status in ('open', 'play')
      and (exists (select 1 from public.one_card_players x where x.room_id = g.id and x.user_id = uid and x.left_at is null and x.out is null)
        or (g.status = 'open' and not g.test and not public.room_blocked('one_card', g.id, 'join')))
    limit 40) t;
  return v;
end $function$;
revoke all on function public.one_card_list() from public, anon;
grant execute on function public.one_card_list() to authenticated;

create or replace function public.one_card_cleanup()
returns integer
language plpgsql security definer set search_path to ''
as $function$
declare r record; n integer;
begin
  for r in select g.id from public.one_card_rooms g where g.status in ('open', 'play') loop
    perform public.one_card_tick(r.id);
  end loop;
  delete from public.one_card_rooms g where g.status in ('finished', 'cancelled')
    and coalesce(g.finished_at, g.created_at) < now() - make_interval(days => public.one_card_cfg('one_card_keep_days', 7));
  get diagnostics n = row_count;
  return n;
end $function$;
revoke all on function public.one_card_cleanup() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('one-card-cleanup', '*/5 * * * *', 'select public.one_card_cleanup()');
  end if;
end $$;
