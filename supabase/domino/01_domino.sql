-- ДОМИНО (раздел «Настольные игры»): комнаты на 2–4 человека, игра на монеты (ставка от 0), каждый за себя, с базаром.
--
-- Как устроено (простыми словами):
-- * 28 костей от 0|0 до 6|6. Двоим раздают по 7 костей, троим и четверым — по 5, остальное — «базар» (закрыт).
-- * Первым ходит тот, у кого самый маленький дубль: 1|1, 2|2 … 6|6, потом 0|0 (дублей ни у кого нет — самая лёгкая кость);
--   эту кость база кладёт сама сразу после раздачи. Дальше — по кругу.
-- * Ход: приставить к одному из концов цепочки кость с таким же числом. Есть чем ходить — ходить обязательно.
--   Нечем — база сама берёт кости из базара, пока не попадётся подходящая; базар пуст — пропуск хода.
-- * Выложил все кости — победа, партия закончена. Остальные — по очкам, оставшимся в руке (меньше — выше), при равенстве
--   очков — у кого меньше костей; совсем поровну — одно место на двоих, выплата за эти места делится поровну.
-- * «Рыба»: базар пуст и все подряд пропустили ход — партия закончена, места по очкам в руке.
-- * 30 секунд на ход. Не успел: база кладёт за игрока самую тяжёлую подходящую кость. Два раза подряд — вне игры
--   (последнее свободное место, кости уходят из игры). «Выйти» во время игры — поражение (ставка не возвращается).
--   Остался один игрок — партия закончена, он первый.
-- * Выплата за k-е место из N: 2 × ставка × (N − k) / (N − 1), до сотых; вышедший сам — 0; остаток — первому месту.
-- * Комнаты — как в карточных играх: «Начать» у создателя (от 2 человек), 30 секунд на «Готов», 3 минуты на старт,
--   один человек минуту — комната закрывается, открытых комнат не больше 3, наблюдать можно, «Ещё раз», тестовая комната
--   админа с ботами (до 3 ботов), блокировки (room_blocked), ограниченный не создаёт комнат. Уведомлений нет, опыта нет.
-- * Кости в руках и в базаре видит только база; телефон получает свой вид (domino_view).
--
-- Кость — число: меньшее число × 10 + большее (0|5 → 5, 3|4 → 34, 6|6 → 66). В цепочке кости лежат слева направо
-- «как легли»: левая половина × 10 + правая (кость 3|4, приставленная четвёркой влево, — 43).

-- 1. Комнаты
create table public.domino_rooms (
  id bigint generated always as identity primary key,
  creator uuid not null references public.profiles (id) on delete cascade,   -- создатель сейчас (у него «Начать»)
  owner uuid,                                  -- изначальный создатель (ставит триггер)
  stake integer not null check (stake between 0 and 100000),
  test boolean not null default false,         -- тестовая комната админа с ботами
  status text not null default 'open' check (status in ('open', 'ready', 'play', 'finished', 'cancelled')),
  created_at timestamptz not null default now(),
  alone_since timestamptz,                     -- с какого момента в открытой комнате один человек (ставит триггер)
  deadline timestamptz,                        -- срок этапа: «Готов» или ход
  turn_seat integer,                           -- чей ход
  chain integer[] not null default '{}',       -- цепочка слева направо (левая половина × 10 + правая)
  left_n integer not null default 0,           -- сколько костей приставлено слева от первой (для раскладки на экране)
  bazaar integer[] not null default '{}',      -- базар (закрыт, первые — сверху)
  passes integer not null default 0,           -- пропусков подряд (все подряд — «рыба»)
  fish boolean not null default false,         -- партия закончилась «рыбой»
  version integer not null default 0,          -- растёт при каждом изменении (телефону — знак «перерисуй»)
  log jsonb not null default '[]',             -- последние действия (для экрана и анимаций)
  started_at timestamptz,
  finished_at timestamptz,
  rematch_of bigint references public.domino_rooms (id) on delete set null,
  rematch_id bigint references public.domino_rooms (id) on delete set null
);
create index domino_rooms_status_idx on public.domino_rooms (status, created_at);
alter table public.domino_rooms enable row level security;
revoke all on public.domino_rooms from anon, authenticated;

-- 2. Игроки. stake списан при входе, payout — выплата по итогу. У ботов профиля нет (только место за столом).
create table public.domino_players (
  room_id bigint not null references public.domino_rooms (id) on delete cascade,
  user_id uuid not null,
  bot_name text,
  seat integer not null,
  stake integer not null check (stake >= 0),
  payout numeric(12, 2),
  joined_at timestamptz not null default clock_timestamp(),
  ready boolean not null default false,
  hand integer[] not null default '{}',
  misses integer not null default 0,           -- сколько ходов подряд пропущено по времени
  place integer,                               -- место; пусто — ещё играет
  out_kind text check (out_kind in ('done', 'pips', 'afk', 'left')),   -- выложил все / по очкам / по времени / вышел сам
  points integer,                              -- очки в руке в конце партии
  primary key (room_id, user_id),
  constraint domino_players_seat_key unique (room_id, seat) deferrable initially deferred
);
create index domino_players_user_idx on public.domino_players (user_id);
alter table public.domino_players enable row level security;
revoke all on public.domino_players from anon, authenticated;

-- 3. Баланс: все прежние части (как на рабочей базе) + домино
create or replace function public.coins_of(p_user uuid)
returns numeric
language sql stable security definer set search_path to ''
as $function$
  select round(coalesce((select sum(l.amount) from public.points_ledger l where l.user_id = p_user), 0)
        + coalesce((select sum(coalesce(r.payout, 0) - r.bet) from public.casino_rounds r where r.user_id = p_user), 0)
        + coalesce((select sum(m.price - m.fee) from public.card_listings m where m.seller_id = p_user and m.status = 'sold'), 0)
        - coalesce((select sum(m.price) from public.card_listings m where m.buyer_id = p_user and m.status = 'sold'), 0)
        + coalesce((select sum(coalesce(d.payout, 0) - d.stake) from public.durak_players d where d.user_id = p_user), 0)
        + coalesce((select sum(coalesce(s.cashout, 0) - s.buyin) from public.poker_seats s where s.user_id = p_user and not s.test), 0)
        + coalesce((select sum(coalesce(b.payout, 0) - b.stake) from public.bluff_players b where b.user_id = p_user), 0)
        + coalesce((select sum(coalesce(o.payout, 0) - o.stake) from public.domino_players o where o.user_id = p_user), 0)
        - coalesce((select sum(b.price) from public.card_bids b where b.buyer_id = p_user and b.status = 'active'), 0), 2)
$function$;

-- Занят в игре (удаление аккаунта ждёт конца партии): все прежние части + домино
create or replace function public.account_busy(p_user uuid)
returns boolean
language sql stable security definer set search_path to ''
as $function$
  select exists (select 1 from public.poker_seats s join public.poker_tables t on t.id = s.table_id
                  where s.user_id = p_user and s.left_at is null and t.status <> 'closed')
      or exists (select 1 from public.durak_players p join public.durak_rooms r on r.id = p.room_id
                  where p.user_id = p_user and r.status not in ('finished', 'cancelled') and p.place is null and p.out_kind is null)
      or exists (select 1 from public.bluff_players p join public.bluff_rooms r on r.id = p.room_id
                  where p.user_id = p_user and r.status not in ('finished', 'cancelled') and p.place is null and p.out_kind is null)
      or exists (select 1 from public.domino_players p join public.domino_rooms r on r.id = p.room_id
                  where p.user_id = p_user and r.status not in ('finished', 'cancelled') and p.place is null and p.out_kind is null)
      or exists (select 1 from public.sector_duels d
                  where (d.p1 = p_user or d.p2 = p_user) and d.status in ('open', 'invited', 'accepted', 'playing'))
$function$;

-- Блокировки: в комнату, где сидит заблокированный (или заблокировавший), не войти и не смотреть — все прежние части + домино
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
  elsif p_kind = 'poker' then
    if p_mode = 'view' and exists (select 1 from public.poker_seats x where x.table_id = p_id and x.user_id = me and x.left_at is null) then return false; end if;
    return exists (select 1 from public.poker_seats x where x.table_id = p_id and x.bot_name is null and x.left_at is null
                    and x.user_id <> me and public.is_blocked(me, x.user_id));
  end if;
  return false;
end $function$;

-- «Создатель на месте» — та же таблица card_seen, что у карточных игр
alter table public.card_seen drop constraint card_seen_game_check;
alter table public.card_seen add constraint card_seen_game_check check (game in ('durak', 'bluff', 'domino'));

-- 4. Мелочи
-- Очки кости и подходит ли она к числу
create or replace function public.domino_pips(p_t integer)
returns integer
language sql immutable set search_path to ''
as $function$ select p_t / 10 + p_t % 10 $function$;
revoke all on function public.domino_pips(integer) from public, anon, authenticated;

create or replace function public.domino_has(p_t integer, p_v integer)
returns boolean
language sql immutable set search_path to ''
as $function$ select p_t / 10 = p_v or p_t % 10 = p_v $function$;
revoke all on function public.domino_has(integer, integer) from public, anon, authenticated;

-- Концы цепочки: левое число первой кости и правое число последней
create or replace function public.domino_ends(p_chain integer[], out l integer, out r integer)
language sql immutable set search_path to ''
as $function$ select p_chain[1] / 10, p_chain[cardinality(p_chain)] % 10 $function$;
revoke all on function public.domino_ends(integer[]) from public, anon, authenticated;

-- Есть ли в руке кость к одному из концов
create or replace function public.domino_playable(p_hand integer[], p_l integer, p_r integer)
returns boolean
language sql immutable set search_path to ''
as $function$ select exists (select 1 from unnest(p_hand) t where public.domino_has(t, p_l) or public.domino_has(t, p_r)) $function$;
revoke all on function public.domino_playable(integer[], integer, integer) from public, anon, authenticated;

-- Три бота (постоянные номера, чтобы «Ещё раз» сажал тех же)
create or replace function public.domino_bot_list()
returns table (id uuid, name text)
language sql immutable set search_path to ''
as $function$
  values ('00000000-0000-4000-8000-0000000000d1'::uuid, 'Бот Альфа'),
         ('00000000-0000-4000-8000-0000000000d2'::uuid, 'Бот Бета'),
         ('00000000-0000-4000-8000-0000000000d3'::uuid, 'Бот Гамма')
$function$;
revoke all on function public.domino_bot_list() from public, anon, authenticated;

-- Запись в журнал (12 последних; у каждой записи номер i — телефон показывает только новые)
create or replace function public.domino_log(p_room bigint, p_entry jsonb)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare v jsonb;
begin
  select g.log || jsonb_build_array(p_entry || jsonb_build_object('i', g.version + 1)) into v from public.domino_rooms g where g.id = p_room;
  while jsonb_array_length(v) > 12 loop v := v - 0; end loop;
  update public.domino_rooms g set log = v, version = g.version + 1 where g.id = p_room;
end $function$;
revoke all on function public.domino_log(bigint, jsonb) from public, anon, authenticated;

-- Отменить комнату: ставки возвращаются (строки игроков удаляются — списание пропадает)
create or replace function public.domino_cancel_room(p_room bigint)
returns void
language plpgsql security definer set search_path to ''
as $function$
begin
  delete from public.domino_players x where x.room_id = p_room;
  update public.domino_rooms g set status = 'cancelled', deadline = null, version = g.version + 1 where g.id = p_room;
end $function$;
revoke all on function public.domino_cancel_room(bigint) from public, anon, authenticated;

-- Один человек в открытой комнате: триггер запоминает, с какого момента (ушедшие из открытой комнаты удаляются)
create or replace function public.domino_alone_mark()
returns trigger
language plpgsql security definer set search_path to ''
as $function$
declare r bigint;
begin
  if tg_op = 'DELETE' then r := old.room_id; else r := new.room_id; end if;
  update public.domino_rooms g
     set alone_since = case when (select count(*) from public.domino_players x where x.room_id = r and x.bot_name is null) = 1
                            then coalesce(g.alone_since, now()) else null end
   where g.id = r;
  return null;
end $function$;
revoke all on function public.domino_alone_mark() from public, anon, authenticated;
create trigger domino_players_alone after insert or delete on public.domino_players
  for each row execute function public.domino_alone_mark();

-- Когда закрыть открытую комнату: один минуту или 3 минуты с открытия — что раньше (тестовые не закрываем)
create or replace function public.domino_alone_at(p_room bigint)
returns timestamptz
language sql stable security definer set search_path to ''
as $function$
  select least(g.created_at + interval '3 minutes', coalesce(g.alone_since + interval '1 minute', 'infinity'::timestamptz))
    from public.domino_rooms g
   where g.id = p_room and g.status = 'open' and not g.test
$function$;
revoke all on function public.domino_alone_at(bigint) from public, anon, authenticated;

-- Изначальный создатель: новая комната — открывший; «Ещё раз» — изначальный прошлой комнаты
create or replace function public.domino_owner_new()
returns trigger
language plpgsql security definer set search_path to ''
as $function$
begin
  new.owner := coalesce(new.owner, (select r.owner from public.domino_rooms r where r.id = new.rematch_of), new.creator);
  return new;
end $function$;
revoke all on function public.domino_owner_new() from public, anon, authenticated;
create trigger domino_rooms_owner before insert on public.domino_rooms
  for each row execute function public.domino_owner_new();

-- Изначальный вышел из комнаты до старта — изначальным становится тот, кто зашёл следующим
create or replace function public.domino_owner_left()
returns trigger
language plpgsql security definer set search_path to ''
as $function$
declare v uuid;
begin
  select x.user_id into v from public.domino_players x
   where x.room_id = old.room_id and x.bot_name is null order by x.joined_at, x.user_id limit 1;
  if v is not null then
    update public.domino_rooms g set owner = v
     where g.id = old.room_id and g.owner = old.user_id and g.status in ('open', 'ready');
  end if;
  return null;
end $function$;
revoke all on function public.domino_owner_left() from public, anon, authenticated;
create trigger domino_players_owner after delete on public.domino_players
  for each row execute function public.domino_owner_left();

-- Кто создатель сейчас: кто на месте (смотрел комнату за последние 5 секунд), изначальный — первым
create or replace function public.domino_host(p_room bigint, p_here uuid default null)
returns uuid
language sql stable security definer set search_path to ''
as $function$
  select x.user_id
    from public.domino_players x
    join public.domino_rooms g on g.id = x.room_id
    left join public.card_seen s on s.game = 'domino' and s.room_id = x.room_id and s.user_id = x.user_id
   where x.room_id = p_room and x.bot_name is null
   order by (x.user_id = p_here or greatest(s.seen_at, x.joined_at) > now() - interval '5 seconds') is true desc,
            (x.user_id = g.owner) is true desc, x.joined_at, x.user_id
   limit 1
$function$;
revoke all on function public.domino_host(bigint, uuid) from public, anon, authenticated;

create or replace function public.domino_host_sync(p_room bigint, p_here uuid default null)
returns boolean
language plpgsql security definer set search_path to ''
as $function$
declare v uuid;
begin
  v := public.domino_host(p_room, p_here);
  if v is null then return false; end if;
  update public.domino_rooms g set creator = v, version = g.version + 1
   where g.id = p_room and g.status = 'open' and g.creator is distinct from v;
  return found;
end $function$;
revoke all on function public.domino_host_sync(bigint, uuid) from public, anon, authenticated;

-- 5. Комната: создать, войти, боты
create or replace function public.domino_new(p_user uuid, p_stake integer, p_from bigint, p_test boolean)
returns bigint
language plpgsql security definer set search_path to ''
as $function$
declare v_id bigint;
begin
  if p_test and not exists (select 1 from public.admins a where a.user_id = p_user) then raise exception 'not_admin'; end if;
  if p_test then p_stake := 0; end if;
  if p_stake is null or p_stake < 0 or p_stake > 100000 then raise exception 'domino_bad_stake'; end if;
  if exists (select 1 from public.domino_players x join public.domino_rooms r on r.id = x.room_id
             where x.user_id = p_user and x.place is null and r.status in ('open', 'ready', 'play')) then
    raise exception 'domino_busy';
  end if;
  perform pg_advisory_xact_lock(hashtext('domino:rooms'));
  if not p_test and (select count(*) from public.domino_rooms r where r.status in ('open', 'ready') and not r.test) >= 3 then
    raise exception 'domino_too_many';
  end if;
  perform pg_advisory_xact_lock(hashtext('points:' || p_user::text));
  if public.coins_of(p_user) < p_stake then raise exception 'domino_not_enough'; end if;
  insert into public.domino_rooms (creator, stake, rematch_of, test) values (p_user, p_stake, p_from, p_test) returning id into v_id;
  insert into public.domino_players (room_id, user_id, seat, stake) values (v_id, p_user, 0, p_stake);
  return v_id;
end $function$;
revoke all on function public.domino_new(uuid, integer, bigint, boolean) from public, anon, authenticated;

create or replace function public.domino_create_core(p_stake integer, p_test boolean default false)
returns bigint
language plpgsql security definer set search_path to ''
as $function$
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  return public.domino_new(auth.uid(), p_stake, null, coalesce(p_test, false));
end $function$;
revoke all on function public.domino_create_core(integer, boolean) from public, anon, authenticated;

-- Сайту: ограниченный аккаунт комнат не создаёт
create or replace function public.domino_create(p_stake integer, p_test boolean default false)
returns bigint
language plpgsql security definer set search_path to ''
as $function$
begin
  if public.is_restricted() then raise exception 'restricted'; end if;
  return public.domino_create_core(p_stake, p_test);
end $function$;
revoke all on function public.domino_create(integer, boolean) from public, anon;
grant execute on function public.domino_create(integer, boolean) to authenticated;

create or replace function public.domino_enter(p_room bigint, p_user uuid)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare
  g public.domino_rooms%rowtype;
  v_seat integer;
begin
  select * into g from public.domino_rooms x where x.id = p_room for update;
  if not found or g.status <> 'open' then raise exception 'domino_gone'; end if;
  if exists (select 1 from public.domino_players x where x.room_id = p_room and x.user_id = p_user) then return; end if;
  if g.test then raise exception 'domino_gone'; end if;
  if exists (select 1 from public.domino_players x join public.domino_rooms r on r.id = x.room_id
             where x.user_id = p_user and x.place is null and r.status in ('open', 'ready', 'play')) then
    raise exception 'domino_busy';
  end if;
  if (select count(*) from public.domino_players x where x.room_id = p_room) >= 4 then raise exception 'domino_full'; end if;
  perform pg_advisory_xact_lock(hashtext('points:' || p_user::text));
  if public.coins_of(p_user) < g.stake then raise exception 'domino_not_enough'; end if;
  select min(s) into v_seat from generate_series(0, 3) s
   where s not in (select x.seat from public.domino_players x where x.room_id = p_room);
  insert into public.domino_players (room_id, user_id, seat, stake) values (p_room, p_user, v_seat, g.stake);
  update public.domino_rooms x set version = x.version + 1 where x.id = p_room;
end $function$;
revoke all on function public.domino_enter(bigint, uuid) from public, anon, authenticated;

create or replace function public.domino_join_core(p_room bigint)
returns void
language plpgsql security definer set search_path to ''
as $function$
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  perform public.domino_tick(p_room);
  perform public.domino_enter(p_room, auth.uid());
end $function$;
revoke all on function public.domino_join_core(bigint) from public, anon, authenticated;

create or replace function public.domino_add_bot(p_room bigint)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare
  uid uuid := auth.uid();
  g public.domino_rooms%rowtype;
  v_bot uuid; v_name text; v_seat integer;
begin
  if not public.is_admin() then raise exception 'not_admin'; end if;
  select * into g from public.domino_rooms x where x.id = p_room for update;
  if not found or not g.test or g.status <> 'open'
     or not exists (select 1 from public.domino_players x where x.room_id = p_room and x.user_id = uid) then
    raise exception 'domino_gone';
  end if;
  if (select count(*) from public.domino_players x where x.room_id = p_room) >= 4 then raise exception 'domino_full'; end if;
  select b.id, b.name into v_bot, v_name from public.domino_bot_list() b
   where b.id not in (select x.user_id from public.domino_players x where x.room_id = p_room)
   order by b.id limit 1;
  select min(s) into v_seat from generate_series(0, 3) s
   where s not in (select x.seat from public.domino_players x where x.room_id = p_room);
  insert into public.domino_players (room_id, user_id, seat, stake, bot_name, ready) values (p_room, v_bot, v_seat, 0, v_name, true);
  update public.domino_rooms x set version = x.version + 1 where x.id = p_room;
end $function$;
revoke all on function public.domino_add_bot(bigint) from public, anon;
grant execute on function public.domino_add_bot(bigint) to authenticated;

create or replace function public.domino_remove_bot(p_room bigint, p_bot uuid)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare uid uuid := auth.uid();
begin
  if not public.is_admin() then raise exception 'not_admin'; end if;
  perform 1 from public.domino_rooms x where x.id = p_room and x.test and x.status = 'open' for update;
  if not found or not exists (select 1 from public.domino_players x where x.room_id = p_room and x.user_id = uid) then
    raise exception 'domino_gone';
  end if;
  delete from public.domino_players x where x.room_id = p_room and x.user_id = p_bot and x.bot_name is not null;
  update public.domino_rooms x set version = x.version + 1 where x.id = p_room;
end $function$;
revoke all on function public.domino_remove_bot(bigint, uuid) from public, anon;
grant execute on function public.domino_remove_bot(bigint, uuid) to authenticated;

-- 6. Места и итог
-- Следующий по кругу, кто ещё играет (не считая p_seat); никого — пусто
create or replace function public.domino_next(p_room bigint, p_seat integer)
returns integer
language sql stable security definer set search_path to ''
as $function$
  select x.seat from public.domino_players x
   where x.room_id = p_room and x.place is null and x.seat <> p_seat
   order by (x.seat < p_seat), x.seat limit 1
$function$;
revoke all on function public.domino_next(bigint, integer) from public, anon, authenticated;

-- Выбыл посреди партии (по времени или вышел сам): последнее свободное место, кости уходят из игры. Возвращает место.
create or replace function public.domino_out(p_room bigint, p_user uuid, p_kind text)
returns integer
language plpgsql security definer set search_path to ''
as $function$
declare v_place integer;
begin
  v_place := (select count(*) from public.domino_players x where x.room_id = p_room)
           - (select count(*) from public.domino_players x where x.room_id = p_room and x.out_kind in ('afk', 'left'));
  update public.domino_players x set place = v_place, out_kind = p_kind, hand = '{}', points = 0
   where x.room_id = p_room and x.user_id = p_user;
  return v_place;
end $function$;
revoke all on function public.domino_out(bigint, uuid, text) from public, anon, authenticated;

-- Конец партии: оставшиеся по местам (выложил все — первый, дальше по очкам в руке, потом по числу костей; поровну — одно
-- место), выплаты; p_fish — закончилась «рыбой»
create or replace function public.domino_finish(p_room bigint, p_fish boolean)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare
  g public.domino_rooms%rowtype;
  v_n integer; v_rest numeric; v_firsts integer; v_each numeric;
begin
  select * into g from public.domino_rooms x where x.id = p_room for update;
  select count(*) into v_n from public.domino_players x where x.room_id = p_room;
  update public.domino_players x set points = (select coalesce(sum(public.domino_pips(t)), 0) from unnest(x.hand) t)
   where x.room_id = p_room and x.place is null;
  with ranked as (
    select x.user_id, rank() over (order by (cardinality(x.hand) > 0), x.points, cardinality(x.hand)) as rk
      from public.domino_players x where x.room_id = p_room and x.place is null)
  update public.domino_players x set place = r.rk, out_kind = case when cardinality(x.hand) = 0 then 'done' else 'pips' end
    from ranked r where x.room_id = p_room and x.user_id = r.user_id;
  -- за место k: 2 × ставка × (N − k) / (N − 1); m человек на одном месте k делят места k … k+m−1 поровну;
  -- вышедший сам не получает ничего — его доля идёт первому месту
  update public.domino_players x
     set payout = case when x.out_kind = 'left' then 0
                       else floor(2.0 * g.stake * (v_n - x.place - (m.cnt - 1) / 2.0) / greatest(v_n - 1, 1) * 100) / 100 end
    from (select y.place, count(*) as cnt from public.domino_players y where y.room_id = p_room group by y.place) m
   where x.room_id = p_room and m.place = x.place;
  v_rest := g.stake * v_n - (select sum(x.payout) from public.domino_players x where x.room_id = p_room);
  if v_rest > 0 then
    select count(*) into v_firsts from public.domino_players x where x.room_id = p_room and x.place = 1;
    v_each := floor(v_rest / v_firsts * 100) / 100;
    update public.domino_players x set payout = x.payout + v_each where x.room_id = p_room and x.place = 1;
    update public.domino_players x set payout = x.payout + (v_rest - v_each * v_firsts)
     where x.room_id = p_room and x.user_id = (select y.user_id from public.domino_players y where y.room_id = p_room and y.place = 1 order by y.seat limit 1);
  end if;
  update public.domino_rooms x set status = 'finished', finished_at = now(), deadline = null, turn_seat = null, fish = coalesce(p_fish, false),
         version = x.version + 1
   where x.id = p_room;
  perform public.domino_log(p_room, jsonb_build_object('kind', 'end', 'fish', coalesce(p_fish, false)));
end $function$;
revoke all on function public.domino_finish(bigint, boolean) from public, anon, authenticated;

-- Конец партии из-за выбывших? Остался один — он первый; в тестовой комнате не осталось людей — места ботам по очкам.
-- Возвращает true, если партия закончилась.
create or replace function public.domino_end_check(p_room bigint)
returns boolean
language plpgsql security definer set search_path to ''
as $function$
declare g public.domino_rooms%rowtype;
begin
  select * into g from public.domino_rooms x where x.id = p_room;
  if g.status <> 'play' then return g.status = 'finished'; end if;
  if (g.test and not exists (select 1 from public.domino_players x where x.room_id = p_room and x.place is null and x.bot_name is null))
     or (select count(*) from public.domino_players x where x.room_id = p_room and x.place is null) <= 1 then
    perform public.domino_finish(p_room, false);
    return true;
  end if;
  return false;
end $function$;
revoke all on function public.domino_end_check(bigint) from public, anon, authenticated;

-- 7. Ход переходит к игроку p_seat: есть чем ходить — 30 секунд; нечем — база берёт из базара, пока не попадётся
-- подходящая; базар пуст — пропуск и ход следующему; все подряд пропустили — «рыба».
create or replace function public.domino_turn(p_room bigint, p_seat integer)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare
  g public.domino_rooms%rowtype;
  p public.domino_players%rowtype;
  v_seat integer := p_seat;
  v_l integer; v_r integer; v_t integer; v_draw integer[]; v_guard integer := 0; v_active integer;
begin
  loop
    v_guard := v_guard + 1;
    if v_guard > 12 then exit; end if;                     -- на всякий случай: больше 4 кругов пропусков не бывает
    if public.domino_end_check(p_room) then return; end if;
    select * into g from public.domino_rooms x where x.id = p_room for update;
    select e.l, e.r into v_l, v_r from public.domino_ends(g.chain) e;
    select * into p from public.domino_players x where x.room_id = p_room and x.seat = v_seat and x.place is null;
    if not found then
      v_seat := public.domino_next(p_room, coalesce(v_seat, 0));
      continue;
    end if;
    if public.domino_playable(p.hand, v_l, v_r) then
      update public.domino_rooms x set turn_seat = v_seat, deadline = now() + interval '30 seconds', version = x.version + 1 where x.id = p_room;
      return;
    end if;
    -- нечем ходить: из базара, пока не попадётся подходящая
    v_draw := '{}';
    while cardinality(g.bazaar) > 0 loop
      v_t := g.bazaar[1];
      g.bazaar := g.bazaar[2:cardinality(g.bazaar)];
      v_draw := v_draw || v_t;
      exit when public.domino_has(v_t, v_l) or public.domino_has(v_t, v_r);
    end loop;
    if cardinality(v_draw) > 0 then
      update public.domino_players x set hand = x.hand || v_draw where x.room_id = p_room and x.user_id = p.user_id;
      update public.domino_rooms x set bazaar = g.bazaar where x.id = p_room;
      perform public.domino_log(p_room, jsonb_build_object('kind', 'draw', 'seat', v_seat, 'n', cardinality(v_draw)));
      if public.domino_has(v_t, v_l) or public.domino_has(v_t, v_r) then
        update public.domino_rooms x set turn_seat = v_seat, deadline = now() + interval '30 seconds', version = x.version + 1 where x.id = p_room;
        return;
      end if;
    end if;
    -- базар пуст: пропуск
    update public.domino_rooms x set passes = x.passes + 1 where x.id = p_room;
    perform public.domino_log(p_room, jsonb_build_object('kind', 'pass', 'seat', v_seat));
    select count(*) into v_active from public.domino_players x where x.room_id = p_room and x.place is null;
    if (select x.passes from public.domino_rooms x where x.id = p_room) >= v_active then
      perform public.domino_finish(p_room, true);           -- «рыба»
      return;
    end if;
    v_seat := public.domino_next(p_room, v_seat);
  end loop;
end $function$;
revoke all on function public.domino_turn(bigint, integer) from public, anon, authenticated;

-- 8. Раздача: двоим по 7, троим-четверым по 5, остальное — базар; первую кость (самый маленький дубль) база кладёт сама
create or replace function public.domino_deal(p_room bigint)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare
  v_deck integer[];
  v_n integer; v_k integer; i integer := 0;
  r record;
  v_user uuid; v_seat integer; v_first integer;
begin
  perform 1 from public.domino_rooms x where x.id = p_room for update;
  v_deck := array(select a * 10 + b from generate_series(0, 6) a, generate_series(0, 6) b where a <= b order by random());
  select count(*) into v_n from public.domino_players x where x.room_id = p_room;
  v_k := case when v_n = 2 then 7 else 5 end;
  for r in select x.user_id from public.domino_players x where x.room_id = p_room order by x.seat, x.joined_at loop
    update public.domino_players x
       set seat = i, hand = v_deck[i * v_k + 1 : i * v_k + v_k], misses = 0, place = null, out_kind = null, payout = null, points = null
     where x.room_id = p_room and x.user_id = r.user_id;
    i := i + 1;
  end loop;
  update public.domino_rooms x
     set status = 'play', chain = '{}', left_n = 0, bazaar = v_deck[v_n * v_k + 1 : 28], passes = 0, fish = false, turn_seat = null,
         deadline = null, started_at = now(), log = '[]', version = x.version + 1
   where x.id = p_room;
  perform public.domino_log(p_room, jsonb_build_object('kind', 'deal'));
  -- кто начинает: самый маленький дубль (1|1 … 6|6, потом 0|0), дублей нет — самая лёгкая кость
  select x.user_id, x.seat, t into v_user, v_seat, v_first
    from public.domino_players x, unnest(x.hand) t
   where x.room_id = p_room
   order by case when t / 10 = t % 10 then (case when t = 0 then 7 else t / 10 end) else 100 + public.domino_pips(t) end, t
   limit 1;
  update public.domino_players x set hand = array_remove(x.hand, v_first) where x.room_id = p_room and x.user_id = v_user;
  update public.domino_rooms x set chain = array[v_first] where x.id = p_room;
  perform public.domino_log(p_room, jsonb_build_object('kind', 'first', 'seat', v_seat, 't', v_first));
  perform public.domino_turn(p_room, public.domino_next(p_room, v_seat));
end $function$;
revoke all on function public.domino_deal(bigint) from public, anon, authenticated;

-- 9. Старт и «Готов»
create or replace function public.domino_start(p_room bigint)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare
  uid uuid := auth.uid();
  g public.domino_rooms%rowtype;
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  perform public.domino_tick(p_room);
  perform public.domino_host_sync(p_room, uid);
  select * into g from public.domino_rooms x where x.id = p_room for update;
  if not found or g.status <> 'open' or g.creator <> uid then raise exception 'domino_gone'; end if;
  update public.domino_rooms x set owner = uid where x.id = p_room;
  if (select count(*) from public.domino_players x where x.room_id = p_room) < 2 then raise exception 'domino_few'; end if;
  update public.domino_players x set ready = (x.user_id = uid or x.bot_name is not null) where x.room_id = p_room;
  update public.domino_rooms x set status = 'ready', deadline = now() + interval '30 seconds', version = x.version + 1 where x.id = p_room;
  if not exists (select 1 from public.domino_players x where x.room_id = p_room and not x.ready) then
    perform public.domino_deal(p_room);
  end if;
end $function$;
revoke all on function public.domino_start(bigint) from public, anon;
grant execute on function public.domino_start(bigint) to authenticated;

create or replace function public.domino_ready(p_room bigint)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare uid uuid := auth.uid();
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  perform public.domino_tick(p_room);
  perform 1 from public.domino_rooms x where x.id = p_room and x.status = 'ready' for update;
  if not found or not exists (select 1 from public.domino_players x where x.room_id = p_room and x.user_id = uid) then
    raise exception 'domino_gone';
  end if;
  update public.domino_players x set ready = true where x.room_id = p_room and x.user_id = uid;
  update public.domino_rooms x set version = x.version + 1 where x.id = p_room;
  if not exists (select 1 from public.domino_players x where x.room_id = p_room and not x.ready) then
    perform public.domino_deal(p_room);
  end if;
end $function$;
revoke all on function public.domino_ready(bigint) from public, anon;
grant execute on function public.domino_ready(bigint) to authenticated;

-- 10. Ход: приставить кость p_tile к концу p_side ('l' — левый, 'r' — правый; пусто — к тому, куда подходит, правый первым)
create or replace function public.domino_move(p_room bigint, p_user uuid, p_tile integer, p_side text, p_auto boolean)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare
  g public.domino_rooms%rowtype;
  me public.domino_players%rowtype;
  v_l integer; v_r integer; v_a integer; v_b integer; v_o integer; v_side text; v_next integer;
begin
  select * into g from public.domino_rooms x where x.id = p_room for update;
  if not found or g.status <> 'play' then raise exception 'domino_gone'; end if;
  select * into me from public.domino_players x where x.room_id = p_room and x.user_id = p_user;
  if not found or me.place is not null or me.seat is distinct from g.turn_seat then raise exception 'domino_not_turn'; end if;
  if p_tile is null or not (p_tile = any (me.hand)) then raise exception 'domino_bad_move'; end if;
  select e.l, e.r into v_l, v_r from public.domino_ends(g.chain) e;
  v_a := p_tile / 10; v_b := p_tile % 10;
  v_side := coalesce(p_side, case when public.domino_has(p_tile, v_r) then 'r' else 'l' end);
  if v_side = 'r' and public.domino_has(p_tile, v_r) then
    v_o := case when v_a = v_r then v_a * 10 + v_b else v_b * 10 + v_a end;          -- к правому концу: совпадающее число слева
    g.chain := g.chain || v_o;
  elsif v_side = 'l' and public.domino_has(p_tile, v_l) then
    v_o := case when v_b = v_l then v_a * 10 + v_b else v_b * 10 + v_a end;          -- к левому концу: совпадающее число справа
    g.chain := v_o || g.chain;
    g.left_n := g.left_n + 1;
  else
    raise exception 'domino_bad_move';
  end if;
  update public.domino_players x
     set hand = array_remove(x.hand, p_tile), misses = case when coalesce(p_auto, false) then x.misses else 0 end
   where x.room_id = p_room and x.user_id = p_user;
  update public.domino_rooms x set chain = g.chain, left_n = g.left_n, passes = 0 where x.id = p_room;
  perform public.domino_log(p_room, jsonb_build_object('kind', 'play', 'seat', me.seat, 't', v_o, 'side', v_side, 'auto', coalesce(p_auto, false)));
  if cardinality(me.hand) = 1 then                        -- это была последняя кость — победа
    perform public.domino_finish(p_room, false);
    return;
  end if;
  v_next := public.domino_next(p_room, me.seat);
  if v_next is null then perform public.domino_end_check(p_room); return; end if;
  perform public.domino_turn(p_room, v_next);
end $function$;
revoke all on function public.domino_move(bigint, uuid, integer, text, boolean) from public, anon, authenticated;

create or replace function public.domino_play(p_room bigint, p_tile integer, p_side text default null)
returns void
language plpgsql security definer set search_path to ''
as $function$
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  if p_side is not null and p_side not in ('l', 'r') then raise exception 'domino_bad_move'; end if;
  perform public.domino_tick(p_room);
  perform public.domino_move(p_room, auth.uid(), p_tile, p_side, false);
end $function$;
revoke all on function public.domino_play(bigint, integer, text) from public, anon;
grant execute on function public.domino_play(bigint, integer, text) to authenticated;

-- Самая тяжёлая подходящая кость (так ходит бот и база за опоздавшего): дубль первым при равных очках
create or replace function public.domino_best(p_room bigint, p_user uuid, out tile integer, out side text)
language plpgsql stable security definer set search_path to ''
as $function$
declare g public.domino_rooms%rowtype; v_l integer; v_r integer; v_hand integer[];
begin
  select * into g from public.domino_rooms x where x.id = p_room;
  select x.hand into v_hand from public.domino_players x where x.room_id = p_room and x.user_id = p_user;
  select e.l, e.r into v_l, v_r from public.domino_ends(g.chain) e;
  select t, case when public.domino_has(t, v_r) then 'r' else 'l' end into tile, side
    from unnest(v_hand) t
   where public.domino_has(t, v_l) or public.domino_has(t, v_r)
   order by public.domino_pips(t) desc, (t / 10 = t % 10) desc, t desc
   limit 1;
end $function$;
revoke all on function public.domino_best(bigint, uuid) from public, anon, authenticated;

-- 11. Часы комнаты: «Готов» вышел, время хода вышло, ход бота, один в комнате, 3 минуты без старта, сутки
create or replace function public.domino_tick(p_room bigint)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare
  g public.domino_rooms%rowtype;
  p public.domino_players%rowtype;
  b record;
begin
  select * into g from public.domino_rooms x where x.id = p_room for update;
  if not found then return; end if;

  if g.status = 'open' then
    if g.created_at < now() - interval '24 hours'
       or not exists (select 1 from public.domino_players x where x.room_id = g.id and x.bot_name is null) then
      perform public.domino_cancel_room(g.id);
    elsif public.domino_alone_at(g.id) <= now() then
      perform public.domino_log(g.id, jsonb_build_object('kind',            -- телефону: почему закрыта
        case when g.alone_since is not null and g.alone_since + interval '1 minute' <= now() then 'alone' else 'expired' end));
      perform public.domino_cancel_room(g.id);
    end if;

  elsif g.status = 'ready' and g.deadline < now() - interval '2 seconds' then
    delete from public.domino_players x where x.room_id = g.id and not x.ready;   -- не успели — ставка возвращается
    if (select count(*) from public.domino_players x where x.room_id = g.id) >= 2 then
      perform public.domino_deal(g.id);
    elsif exists (select 1 from public.domino_players x where x.room_id = g.id and x.bot_name is null) then
      update public.domino_players x set ready = x.bot_name is not null where x.room_id = g.id;
      update public.domino_rooms x set status = 'open', deadline = null, version = x.version + 1 where x.id = g.id;
    else
      perform public.domino_cancel_room(g.id);
    end if;

  elsif g.status = 'play' then
    select * into p from public.domino_players x where x.room_id = g.id and x.seat = g.turn_seat and x.place is null;
    -- ход бота: через 1,5 секунды после начала хода (ход длится 30 секунд, срок = начало + 30)
    if found and p.bot_name is not null then
      if g.deadline - interval '28.5 seconds' <= now() then
        select * into b from public.domino_best(g.id, p.user_id);
        perform public.domino_move(g.id, p.user_id, b.tile, b.side, false);
      end if;
      return;
    end if;
    if g.deadline >= now() - interval '2 seconds' then return; end if;
    if p.user_id is null then                               -- ход у того, кого уже нет, — следующему
      perform public.domino_turn(g.id, public.domino_next(g.id, coalesce(g.turn_seat, 0)));
      return;
    end if;
    update public.domino_players x set misses = x.misses + 1 where x.room_id = g.id and x.user_id = p.user_id;
    if p.misses + 1 >= 2 then
      -- второй пропуск подряд: вне игры, последнее свободное место
      perform public.domino_log(g.id, jsonb_build_object('kind', 'afk', 'seat', p.seat, 'out', public.domino_out(g.id, p.user_id, 'afk')));
      if public.domino_end_check(g.id) then return; end if;
      perform public.domino_turn(g.id, public.domino_next(g.id, p.seat));
      return;
    end if;
    -- первый пропуск: база ходит за игрока самой тяжёлой подходящей костью
    select * into b from public.domino_best(g.id, p.user_id);
    if b.tile is null then                                 -- (так не бывает: ход дают, только когда есть чем ходить)
      perform public.domino_turn(g.id, p.seat);
      return;
    end if;
    perform public.domino_move(g.id, p.user_id, b.tile, b.side, true);
  end if;
end $function$;
revoke all on function public.domino_tick(bigint) from public, anon, authenticated;

-- Пора ли трогать часы комнаты (зовут вид и список)
create or replace function public.domino_due(p_room bigint)
returns boolean
language sql stable security definer set search_path to ''
as $function$
  select exists (select 1 from public.domino_rooms g where g.id = p_room and (
           (g.status in ('ready', 'play') and g.deadline < now() - interval '2 seconds')
        or (g.status = 'open' and (g.created_at < now() - interval '24 hours' or public.domino_alone_at(g.id) <= now()
              or not exists (select 1 from public.domino_players x where x.room_id = g.id and x.bot_name is null)))
        or (g.status = 'play' and g.deadline - interval '28.5 seconds' <= now()
              and exists (select 1 from public.domino_players x where x.room_id = g.id and x.seat = g.turn_seat
                          and x.place is null and x.bot_name is not null))))
$function$;
revoke all on function public.domino_due(bigint) from public, anon, authenticated;

-- 12. Выйти: до старта — ставка возвращается; во время игры — поражение
create or replace function public.domino_leave(p_room bigint)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare
  uid uuid := auth.uid();
  g public.domino_rooms%rowtype;
  p public.domino_players%rowtype;
  v_next uuid;
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  perform public.domino_tick(p_room);
  select * into g from public.domino_rooms x where x.id = p_room for update;
  if not found then raise exception 'domino_gone'; end if;
  select * into p from public.domino_players x where x.room_id = p_room and x.user_id = uid;
  if not found then raise exception 'domino_gone'; end if;

  if g.status = 'play' then
    if p.place is not null then raise exception 'domino_gone'; end if;
    perform public.domino_log(p_room, jsonb_build_object('kind', 'left', 'seat', p.seat, 'out', public.domino_out(p_room, uid, 'left')));
    if public.domino_end_check(p_room) then return; end if;
    if g.turn_seat = p.seat then perform public.domino_turn(p_room, public.domino_next(p_room, p.seat)); end if;
    return;
  end if;

  if g.status not in ('open', 'ready') then raise exception 'domino_gone'; end if;
  delete from public.domino_players x where x.room_id = p_room and x.user_id = uid;
  select x.user_id into v_next from public.domino_players x where x.room_id = p_room and x.bot_name is null order by x.joined_at limit 1;
  if v_next is null then
    perform public.domino_cancel_room(p_room);
    return;
  end if;
  update public.domino_players x set ready = x.bot_name is not null where x.room_id = p_room;
  update public.domino_rooms x
     set creator = case when x.creator = uid then v_next else x.creator end,
         status = 'open', deadline = null, version = x.version + 1
   where x.id = p_room;
end $function$;
revoke all on function public.domino_leave(bigint) from public, anon;
grant execute on function public.domino_leave(bigint) to authenticated;

-- 13. «Ещё раз»: новая комната с той же ставкой (тестовая — с теми же ботами); остальные заходят в неё
create or replace function public.domino_rematch_core(p_room bigint)
returns bigint
language plpgsql security definer set search_path to ''
as $function$
declare
  uid uuid := auth.uid();
  g public.domino_rooms%rowtype;
  v_id bigint;
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  select * into g from public.domino_rooms x where x.id = p_room for update;
  if not found or g.status <> 'finished'
     or not exists (select 1 from public.domino_players x where x.room_id = p_room and x.user_id = uid) then
    raise exception 'domino_gone';
  end if;
  if g.rematch_id is not null then
    perform public.domino_tick(g.rematch_id);
    if exists (select 1 from public.domino_players x where x.room_id = g.rematch_id and x.user_id = uid) then
      return g.rematch_id;
    end if;
    if exists (select 1 from public.domino_rooms x where x.id = g.rematch_id and x.status = 'open') then
      perform public.domino_enter(g.rematch_id, uid);
      update public.domino_rooms x set version = x.version + 1 where x.id = p_room;
      return g.rematch_id;
    end if;
  end if;
  v_id := public.domino_new(uid, g.stake, g.id, g.test);
  if g.test then
    insert into public.domino_players (room_id, user_id, seat, stake, bot_name, ready)
    select v_id, x.user_id, row_number() over (order by x.seat)::integer, 0, x.bot_name, true
      from public.domino_players x where x.room_id = p_room and x.bot_name is not null;
  end if;
  update public.domino_rooms x set rematch_id = v_id, version = x.version + 1 where x.id = p_room;
  return v_id;
end $function$;
revoke all on function public.domino_rematch_core(bigint) from public, anon, authenticated;

create or replace function public.domino_rematch(p_room bigint)
returns bigint
language plpgsql security definer set search_path to ''
as $function$
begin
  if public.room_blocked('domino', p_room, 'rematch') then raise exception 'room_unavailable'; end if;
  return public.domino_rematch_core(p_room);
end $function$;
revoke all on function public.domino_rematch(bigint) from public, anon;
grant execute on function public.domino_rematch(bigint) to authenticated;

-- 14. Вид комнаты для телефона: цепочка, сколько у кого костей, базар (только число), своя рука и чем можно ходить;
-- после партии — кости, оставшиеся у всех
create or replace function public.domino_view_core(p_room bigint)
returns jsonb
language plpgsql security definer set search_path to ''
as $function$
declare
  uid uuid := auth.uid();
  g public.domino_rooms%rowtype;
  me public.domino_players%rowtype;
  v_turn boolean;
  v_players jsonb; v_rematch jsonb; v_moves jsonb;
  v_l integer; v_r integer;
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  if public.domino_due(p_room) then perform public.domino_tick(p_room); end if;
  select * into g from public.domino_rooms x where x.id = p_room;
  if not found then raise exception 'domino_gone'; end if;
  select * into me from public.domino_players x where x.room_id = p_room and x.user_id = uid;
  if not found then
    -- не игрок: можно посмотреть любую комнату и наблюдать за игрой; тестовую (с ботами) — нет
    if g.test then raise exception 'domino_gone'; end if;
  end if;
  -- создатель: кто на месте (смотрит комнату), тот и создатель — изначальный первым
  if g.status = 'open' then
    if public.domino_host_sync(p_room, me.user_id) then
      select * into g from public.domino_rooms x where x.id = p_room;
    end if;
  end if;
  if me.user_id is not null and g.status in ('open', 'ready') then perform public.card_seen_mark('domino', p_room, uid); end if;
  v_turn := g.status = 'play' and me.user_id is not null and me.place is null and me.seat = g.turn_seat;
  if v_turn then
    select e.l, e.r into v_l, v_r from public.domino_ends(g.chain) e;
    select coalesce(jsonb_agg(jsonb_build_object('t', t, 'l', public.domino_has(t, v_l), 'r', public.domino_has(t, v_r)) order by t), '[]')
      into v_moves from unnest(me.hand) t where public.domino_has(t, v_l) or public.domino_has(t, v_r);
  end if;

  select jsonb_agg(jsonb_build_object(
           'seat', x.seat, 'id', x.user_id, 'name', coalesce(x.bot_name, pr.display_name, 'Без имени'),
           'color', case when x.bot_name is not null then '#5F6B7A' else pr.color end,
           'avatar', case when x.bot_name is not null then '🤖' else pr.avatar end, 'bot', x.bot_name is not null,
           'me', x.user_id = uid, 'creator', x.user_id = g.creator, 'ready', x.ready,
           'n', cardinality(x.hand), 'misses', x.misses, 'place', x.place, 'out', x.out_kind, 'payout', x.payout, 'points', x.points,
           'hand', case when g.status = 'finished' then (select coalesce(jsonb_agg(t order by t), '[]') from unnest(x.hand) t) end
         ) order by x.seat)
    into v_players
    from public.domino_players x left join public.profiles pr on pr.id = x.user_id
   where x.room_id = p_room;

  if g.rematch_id is not null then
    select jsonb_build_object('id', r.id, 'status', r.status,
             'in', exists (select 1 from public.domino_players y where y.room_id = r.id and y.user_id = uid),
             'n', (select count(*) from public.domino_players y where y.room_id = r.id))
      into v_rematch from public.domino_rooms r where r.id = g.rematch_id and r.status in ('open', 'ready');
  end if;

  return jsonb_build_object(
    'id', g.id, 'status', g.status, 'stake', g.stake, 'version', g.version, 'test', g.test, 'max_seats', 4,
    'creator', g.creator = uid,
    'server_ms', (extract(epoch from clock_timestamp()) * 1000)::bigint,
    'deadline_ms', (extract(epoch from g.deadline) * 1000)::bigint,
    'alone_ms', (extract(epoch from public.domino_alone_at(g.id)) * 1000)::bigint,
    'turn', g.turn_seat, 'chain', to_jsonb(g.chain), 'left_n', g.left_n, 'bazaar_n', cardinality(g.bazaar), 'fish', g.fish,
    'log', g.log,
    'players', coalesce(v_players, '[]'),
    'rematch', v_rematch,
    'my', case when me.user_id is null then null else jsonb_build_object(
      'seat', me.seat, 'ready', me.ready, 'place', me.place, 'payout', me.payout, 'stake', me.stake,
      'hand', coalesce((select jsonb_agg(t order by t) from unnest(me.hand) t), '[]'),
      'turn', v_turn, 'moves', coalesce(v_moves, '[]')) end
  );
end $function$;
revoke all on function public.domino_view_core(bigint) from public, anon, authenticated;

create or replace function public.domino_view(p_room bigint)
returns jsonb
language plpgsql security definer set search_path to ''
as $function$
begin
  if public.room_blocked('domino', p_room, 'view') then raise exception 'room_unavailable'; end if;
  return public.domino_view_core(p_room);
end $function$;
revoke all on function public.domino_view(bigint) from public, anon;
grant execute on function public.domino_view(bigint) to authenticated;

create or replace function public.domino_join(p_room bigint)
returns void
language plpgsql security definer set search_path to ''
as $function$
begin
  if public.room_blocked('domino', p_room, 'join') then raise exception 'room_unavailable'; end if;
  perform public.domino_join_core(p_room);
end $function$;
revoke all on function public.domino_join(bigint) from public, anon;
grant execute on function public.domino_join(bigint) to authenticated;

-- 15. Список комнат: открытые, идущие (наблюдать) и свои текущие, плюс свои законченные за 3 дня (история)
create or replace function public.domino_list_core()
returns jsonb
language plpgsql security definer set search_path to ''
as $function$
declare
  uid uuid := auth.uid();
  r record;
  v jsonb;
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  for r in select g.id from public.domino_rooms g where g.status in ('open', 'ready', 'play') and public.domino_due(g.id) loop
    perform public.domino_tick(r.id);
  end loop;
  select coalesce(jsonb_agg(row_to_json(t)::jsonb order by t.active desc, t.created_at desc), '[]') into v from (
    select g.id, g.status, g.stake, g.test, g.fish, g.created_at, g.finished_at, 4 as max_seats,
           g.status in ('open', 'ready', 'play') as active,
           exists (select 1 from public.domino_players x where x.room_id = g.id and x.user_id = uid) as mine,
           g.creator = uid as is_creator,
           -- «Наблюдать»: идёт игра, а я в ней не играю (или уже вышел)
           g.status = 'play' and not exists (select 1 from public.domino_players x where x.room_id = g.id and x.user_id = uid
                                               and coalesce(x.out_kind, '') not in ('afk', 'left')) as watch,
           (select pr.display_name from public.profiles pr where pr.id = g.creator) as creator_name,
           (select jsonb_agg(jsonb_build_object('id', x.user_id, 'name', coalesce(x.bot_name, pr.display_name, 'Без имени'),
                                                'color', case when x.bot_name is not null then '#5F6B7A' else pr.color end,
                                                'avatar', case when x.bot_name is not null then '🤖' else pr.avatar end,
                                                'place', x.place, 'payout', x.payout) order by x.seat)
              from public.domino_players x left join public.profiles pr on pr.id = x.user_id where x.room_id = g.id) as players,
           (select x.place from public.domino_players x where x.room_id = g.id and x.user_id = uid) as my_place,
           (select x.payout from public.domino_players x where x.room_id = g.id and x.user_id = uid) as my_payout
      from public.domino_rooms g
     where (g.status in ('open', 'ready') and (not g.test or exists (select 1 from public.domino_players x where x.room_id = g.id and x.user_id = uid)))
        or (g.status = 'play' and not g.test)
        or (g.status = 'play' and exists (select 1 from public.domino_players x where x.room_id = g.id and x.user_id = uid
                                           and coalesce(x.out_kind, '') not in ('afk', 'left')))
        or (g.status = 'finished' and g.finished_at > now() - interval '3 days'
            and exists (select 1 from public.domino_players x where x.room_id = g.id and x.user_id = uid))
     order by g.created_at desc
     limit 20
  ) t;
  return v;
end $function$;
revoke all on function public.domino_list_core() from public, anon, authenticated;

create or replace function public.domino_list()
returns jsonb
language plpgsql security definer set search_path to ''
as $function$
begin
  return public.rooms_visible(public.domino_list_core());
end $function$;
revoke all on function public.domino_list() from public, anon;
grant execute on function public.domino_list() to authenticated;
