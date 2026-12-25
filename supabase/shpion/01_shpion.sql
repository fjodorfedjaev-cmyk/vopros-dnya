-- «ШПИОН» (раздел «Настольные игры»): комнаты на 3–10 человек, игра голосом (рядом или на звонке), без монет и опыта.
-- Миграция shpion_01_shpion.
--
-- Как устроено (простыми словами):
-- * Хозяин открывает комнату — у неё есть код из 6 знаков (и ссылка с ним); открытая комната видна и в общем списке.
--   Входят по тем же правилам, что в другие комнаты: участник сайта, нет блокировки ни с кем в комнате (room_blocked).
--   Ограниченный аккаунт комнат не открывает. Открыть можно не больше shpion_rooms_per_hour комнат в час.
-- * Хозяин выбирает число раундов (1–10, обычно 3) и поправку ко времени раунда (−2…+2 мин) и нажимает «Начать» (от 3 человек).
-- * Раунд: база выбирает случайное место из 30 (shpion_places) и раздаёт роли. Шпион (при 9–10 игроках — два шпиона) видит
--   только «Ты шпион». Остальные — место и свою роль. Время раунда: 3–4 игрока — 6 мин, 5–6 — 7, 7–8 — 8, 9–10 — 9 (+ поправка).
-- * Вопросы задают голосом. База помнит, чья очередь спрашивать (первый — случайно; кого спросили, тот спрашивает следующего,
--   но не того, кто спросил его) — это подсказка на экране, не обязаловка.
-- * Обвинение: каждый один раз за раунд может остановить время и назвать подозреваемого. Остальные (кроме подозреваемого)
--   голосуют «да / нет» 30 секунд. Проходит, если «да» у всех (при двух шпионах — у всех, кроме одного). Не прошло — время идёт дальше.
-- * Шпион в любой момент (и во время обвинения) может остановить время и назвать место (40 секунд). При двух шпионах
--   раскрываются оба, каждый называет место; шпионы выигрывают, если угадано хотя бы одно.
-- * Время вышло: все тайно выбирают подозреваемого (60 секунд). Пойман, если за одного проголосовали все, кроме него
--   (при двух шпионах — все, кроме него и ещё одного).
-- * Очки: выиграл шпион — каждому шпиону +2; шпион угадал место сам или все обвинили невиновного — ещё +2.
--   Выиграли остальные — каждому не-шпиону +1, кто успешно обвинил — ещё +1; при двух шпионах непойманный получает +1, как не-шпион.
-- * Кто без связи больше 20 секунд — голос не ждём; вернулся — играет дальше. Вышел сам — выбыл из партии; вышел шпион —
--   раунд не засчитан; осталось меньше 3 игроков — партия закончена. У каждого этапа свой срок — игра не зависает.
-- * Чистка: лобби без людей на месте shpion_lobby_idle_min минут (или старше shpion_lobby_max_min) — закрывается;
--   партия без людей на месте shpion_idle_min минут — заканчивается; законченные и закрытые удаляются через shpion_keep_days дней.
--   Сроки проверяет база при каждом запросе к комнате и раз в 5 минут (расписание shpion-cleanup).
-- * Выключатель app_settings.shpion_enabled ('true' / 'false', сначала 'false'): выключено — комнату не открыть и не войти
--   (админу можно — для проверки). Идущие партии доигрываются.
-- * Роли, место и выбор игроков видит только база; таблицы закрыты (RLS без политик), телефон получает свой вид (shpion_view).

-- 0. Настройки
insert into public.app_settings (key, value) values
  ('shpion_enabled', 'false'),
  ('shpion_rooms_per_hour', '5'),
  ('shpion_lobby_idle_min', '10'),
  ('shpion_lobby_max_min', '60'),
  ('shpion_idle_min', '10'),
  ('shpion_keep_days', '7')
on conflict (key) do nothing;

create or replace function public.shpion_cfg(p_key text, p_def integer)
returns integer
language sql stable security definer set search_path to ''
as $function$
  select coalesce((select case when s.value ~ '^-?[0-9]+$' then s.value::integer end from public.app_settings s where s.key = p_key), p_def)
$function$;
revoke all on function public.shpion_cfg(text, integer) from public, anon, authenticated;

-- Игра включена? Админу — всегда (чтобы проверить до включения).
create or replace function public.shpion_on()
returns boolean
language sql stable security definer set search_path to ''
as $function$
  select coalesce((select s.value = 'true' from public.app_settings s where s.key = 'shpion_enabled'), false) or public.is_admin()
$function$;
revoke all on function public.shpion_on() from public, anon, authenticated;

-- Сайту: какие новые настольные игры показывать (пока только «Шпион»)
create or replace function public.board_flags()
returns jsonb
language sql stable security definer set search_path to ''
as $function$
  select jsonb_build_object('shpion', public.shpion_on())
$function$;
revoke all on function public.board_flags() from public, anon;
grant execute on function public.board_flags() to authenticated;

-- 1. Места и роли (свои; список мест виден всем, роль — только своя)
create table public.shpion_places (
  id integer primary key,
  name text not null unique,
  roles text[] not null check (array_length(roles, 1) between 6 and 8)
);
alter table public.shpion_places enable row level security;
revoke all on public.shpion_places from anon, authenticated;

insert into public.shpion_places (id, name, roles) values
  (1, 'Больница', '{Хирург,Фельдшер,Пациент,Санитар,Терапевт,Посетитель,Регистратор}'),
  (2, 'Школа', '{Учитель,Ученик,Директор,Завуч,Охранник,Повар столовой,Родитель}'),
  (3, 'Пляж', '{Спасатель,Отдыхающий,Продавец мороженого,Фотограф,Ребёнок с ведёрком,Сёрфер,Инструктор по плаванию}'),
  (4, 'Аэропорт', '{Пилот,Бортпроводник,Пассажир,Диспетчер,Таможенник,Носильщик,Уборщик}'),
  (5, 'Кинотеатр', '{Кассир,Киномеханик,Зритель,Продавец попкорна,Билетёр,Кинокритик,Уборщик}'),
  (6, 'Цирк', '{Клоун,Акробат,Дрессировщик,Фокусник,Жонглёр,Зритель,Конферансье}'),
  (7, 'Ресторан', '{Шеф-повар,Официант,Гость,Администратор,Бармен,Посудомойщик,Музыкант}'),
  (8, 'Банк', '{Кассир,Охранник,Управляющий,Клиент,Консультант,Инкассатор,Бухгалтер}'),
  (9, 'Ярмарка', '{Продавец мёда,Покупатель,Фокусник,Музыкант,Организатор,Пекарь,Ребёнок с шариком}'),
  (10, 'Обсерватория', '{Астроном,Экскурсовод,Посетитель,Инженер,Фотограф,Студент,Охранник}'),
  (11, 'Аквапарк', '{Спасатель,Посетитель,Кассир,Инструктор,Ребёнок,Продавец полотенец,Аниматор}'),
  (12, 'Музей', '{Экскурсовод,Смотритель зала,Посетитель,Реставратор,Директор,Охранник,Художник}'),
  (13, 'Зоопарк', '{Смотритель,Ветеринар,Посетитель,Экскурсовод,Фотограф,Продавец билетов,Кормилец животных}'),
  (14, 'Супермаркет', '{Кассир,Покупатель,Охранник,Грузчик,Мерчендайзер,Администратор,Пекарь}'),
  (15, 'Стадион', '{Вратарь,Нападающий,Судья,Тренер,Болельщик,Комментатор,Продавец хот-догов}'),
  (16, 'Маяк', '{Смотритель маяка,Рыбак,Турист,Фотограф,Капитан катера,Метеоролог,Художник}'),
  (17, 'Палаточный лагерь', '{Вожатый,Турист,Повар,Инструктор,Рыбак,Гитарист,Фотограф}'),
  (18, 'Горнолыжный курорт', '{Инструктор,Лыжник,Сноубордист,Спасатель,Работник подъёмника,Повар,Турист}'),
  (19, 'Театр', '{Актёр,Режиссёр,Суфлёр,Гримёр,Зритель,Гардеробщик,Осветитель}'),
  (20, 'Библиотека', '{Библиотекарь,Читатель,Студент,Писатель,Уборщик,Охранник,Архивариус}'),
  (21, 'Отель', '{Портье,Консьерж,Гость,Швейцар,Повар,Управляющий,Носильщик}'),
  (22, 'Почта', '{Почтальон,Оператор,Посетитель,Курьер,Сортировщик,Начальник отделения}'),
  (23, 'Парикмахерская', '{Мастер,Клиент,Администратор,Стажёр,Мастер маникюра,Уборщик}'),
  (24, 'Ферма', '{Фермер,Тракторист,Пасечник,Ветеринар,Агроном,Пастух,Покупатель}'),
  (25, 'Пожарная часть', '{Командир,Пожарный,Водитель,Диспетчер,Новичок,Повар,Гость на экскурсии}'),
  (26, 'Каток', '{Фигурист,Хоккеист,Тренер,Посетитель,Работник проката,Заливщик льда,Продавец чая}'),
  (27, 'Свадьба', '{Ведущий,Фотограф,Гость,Свидетель,Молодожён,Музыкант,Официант}'),
  (28, 'Карнавал', '{Танцор,Музыкант,Зритель,Костюмер,Продавец масок,Барабанщик,Организатор}'),
  (29, 'Университет', '{Профессор,Студент,Декан,Лаборант,Аспирант,Библиотекарь,Вахтёр}'),
  (30, 'Ботанический сад', '{Садовник,Экскурсовод,Посетитель,Биолог,Фотограф,Художник,Охранник}');

-- 2. Комнаты
create table public.shpion_rooms (
  id bigint generated always as identity primary key,
  code text not null unique,                   -- код для входа (6 знаков, без похожих букв и цифр)
  creator uuid not null references public.profiles (id) on delete cascade,   -- хозяин сейчас (у него «Начать», настройки)
  opened_by uuid not null,                     -- кто открыл (для ограничения «комнат в час»)
  test boolean not null default false,         -- тестовая комната админа с ботами
  status text not null default 'open' check (status in ('open', 'play', 'finished', 'cancelled')),
  rounds integer not null default 3 check (rounds between 1 and 10),
  adj integer not null default 0 check (adj between -2 and 2),   -- поправка ко времени раунда, минут
  round_no integer not null default 0,
  phase text check (phase in ('talk', 'accuse', 'guess', 'vote', 'result')),
  phase_at timestamptz,                        -- когда начался этап
  deadline timestamptz,                        -- срок этапа (talk — конец раунда)
  left_ms integer,                             -- сколько оставалось времени раунда, когда его остановили
  place_id integer references public.shpion_places (id),
  asker integer,                               -- место того, кто сейчас спрашивает
  asked_by integer,                            -- место того, кто спросил его (его спрашивать нельзя)
  asker_at timestamptz,
  accuser integer,                             -- обвинение: кто обвиняет
  suspect integer,                             -- и кого
  stopper integer,                             -- шпион, остановивший время
  outcome jsonb,                               -- итог последнего раунда
  end_reason text,                             -- почему закончилась / закрылась: done, few, idle, alone, left
  version integer not null default 0,
  log jsonb not null default '[]',
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz
);
create index shpion_rooms_status_idx on public.shpion_rooms (status, created_at);
create index shpion_rooms_opened_idx on public.shpion_rooms (opened_by, created_at);
alter table public.shpion_rooms enable row level security;
revoke all on public.shpion_rooms from anon, authenticated;

-- 3. Игроки. У ботов профиля нет.
create table public.shpion_players (
  room_id bigint not null references public.shpion_rooms (id) on delete cascade,
  user_id uuid not null,
  bot_name text,
  seat integer not null,
  joined_at timestamptz not null default clock_timestamp(),
  seen_at timestamptz not null default now(),  -- последний запрос к комнате (на месте / без связи)
  spy boolean not null default false,
  role text,                                   -- роль в этом раунде (у шпиона пусто)
  score integer not null default 0,
  accused boolean not null default false,      -- уже обвинял в этом раунде
  vote text,                                   -- голос: 'yes' / 'no' (обвинение) или номер места (в конце раунда)
  guess integer,                               -- место, которое назвал шпион
  left_at timestamptz,                         -- вышел из партии
  primary key (room_id, user_id),
  constraint shpion_players_seat_key unique (room_id, seat) deferrable initially deferred
);
create index shpion_players_user_idx on public.shpion_players (user_id);
alter table public.shpion_players enable row level security;
revoke all on public.shpion_players from anon, authenticated;

-- 4. Блокировки: все прежние части + шпион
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
  elsif p_kind = 'poker' then
    if p_mode = 'view' and exists (select 1 from public.poker_seats x where x.table_id = p_id and x.user_id = me and x.left_at is null) then return false; end if;
    return exists (select 1 from public.poker_seats x where x.table_id = p_id and x.bot_name is null and x.left_at is null
                    and x.user_id <> me and public.is_blocked(me, x.user_id));
  end if;
  return false;
end $function$;

-- 5. Мелочи
create or replace function public.shpion_bot_list()
returns table (i integer, id uuid, name text)
language sql immutable set search_path to ''
as $function$
  select k, md5('shpion-bot-' || k)::uuid,
         (array['Бот Альфа', 'Бот Бета', 'Бот Гамма', 'Бот Дельта', 'Бот Эпсилон', 'Бот Дзета', 'Бот Эта', 'Бот Тета', 'Бот Йота'])[k]
    from generate_series(1, 9) k
$function$;
revoke all on function public.shpion_bot_list() from public, anon, authenticated;

create or replace function public.shpion_log(p_room bigint, p_entry jsonb)
returns void
language sql security definer set search_path to ''
as $function$
  update public.shpion_rooms g
     set log = (select coalesce(jsonb_agg(e order by (e ->> 'i')::integer), '[]'::jsonb)
                  from (select e from jsonb_array_elements(g.log || jsonb_build_array(p_entry || jsonb_build_object('i',
                          coalesce((select max((x ->> 'i')::integer) from jsonb_array_elements(g.log) x), 0) + 1))) e
                         order by (e ->> 'i')::integer desc limit 12) t),
         version = g.version + 1
   where g.id = p_room
$function$;
revoke all on function public.shpion_log(bigint, jsonb) from public, anon, authenticated;

create or replace function public.shpion_new_code()
returns text
language plpgsql volatile security definer set search_path to ''
as $function$
declare abc text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; c text; k integer;
begin
  loop
    c := '';
    for k in 1..6 loop c := c || substr(abc, 1 + floor(random() * length(abc))::integer, 1); end loop;
    exit when not exists (select 1 from public.shpion_rooms r where r.code = c);
  end loop;
  return c;
end $function$;
revoke all on function public.shpion_new_code() from public, anon, authenticated;

-- Минут на раунд по числу игроков
create or replace function public.shpion_minutes(p_n integer)
returns integer
language sql immutable set search_path to ''
as $function$ select case when p_n <= 4 then 6 when p_n <= 6 then 7 when p_n <= 8 then 8 else 9 end $function$;
revoke all on function public.shpion_minutes(integer) from public, anon, authenticated;

-- На месте: бот или запрашивал комнату за последние 20 секунд
create or replace function public.shpion_online(p public.shpion_players)
returns boolean
language sql stable set search_path to ''
as $function$ select p.bot_name is not null or p.seen_at > now() - interval '20 seconds' $function$;
revoke all on function public.shpion_online(public.shpion_players) from public, anon, authenticated;

-- Хозяин ушёл — хозяином становится следующий (человек, пришедший раньше всех)
create or replace function public.shpion_pass_host(p_room bigint)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare v uuid;
begin
  select x.user_id into v from public.shpion_players x
   where x.room_id = p_room and x.bot_name is null and x.left_at is null order by x.joined_at limit 1;
  if v is not null then update public.shpion_rooms g set creator = v where g.id = p_room; end if;
end $function$;
revoke all on function public.shpion_pass_host(bigint) from public, anon, authenticated;

-- 6. Комната: открыть, войти, найти по коду, настройки, боты
create or replace function public.shpion_busy(p_user uuid)
returns boolean
language sql stable security definer set search_path to ''
as $function$
  select exists (select 1 from public.shpion_players x join public.shpion_rooms r on r.id = x.room_id
                  where x.user_id = p_user and x.left_at is null and r.status in ('open', 'play'))
$function$;
revoke all on function public.shpion_busy(uuid) from public, anon, authenticated;

create or replace function public.shpion_create_core(p_rounds integer default 3, p_adj integer default 0, p_test boolean default false)
returns bigint
language plpgsql security definer set search_path to ''
as $function$
declare uid uuid := auth.uid(); v_id bigint;
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  if not public.shpion_on() then raise exception 'shpion_off'; end if;
  p_test := coalesce(p_test, false);
  if p_test and not public.is_admin() then raise exception 'not_admin'; end if;
  if p_rounds is null or p_rounds not between 1 and 10 then raise exception 'shpion_bad_settings'; end if;
  if p_adj is null or p_adj not between -2 and 2 then raise exception 'shpion_bad_settings'; end if;
  perform pg_advisory_xact_lock(hashtext('shpion:user:' || uid::text));
  if public.shpion_busy(uid) then raise exception 'shpion_busy'; end if;
  if not p_test and (select count(*) from public.shpion_rooms r where r.opened_by = uid and not r.test
                       and r.created_at > now() - interval '1 hour') >= public.shpion_cfg('shpion_rooms_per_hour', 5) then
    raise exception 'shpion_limit';
  end if;
  insert into public.shpion_rooms (code, creator, opened_by, test, rounds, adj)
  values (public.shpion_new_code(), uid, uid, p_test, p_rounds, p_adj) returning id into v_id;
  insert into public.shpion_players (room_id, user_id, seat) values (v_id, uid, 0);
  return v_id;
end $function$;
revoke all on function public.shpion_create_core(integer, integer, boolean) from public, anon, authenticated;

create or replace function public.shpion_create(p_rounds integer default 3, p_adj integer default 0, p_test boolean default false)
returns bigint
language plpgsql security definer set search_path to ''
as $function$
begin
  if public.is_restricted() then raise exception 'restricted'; end if;
  return public.shpion_create_core(p_rounds, p_adj, p_test);
end $function$;
revoke all on function public.shpion_create(integer, integer, boolean) from public, anon;
grant execute on function public.shpion_create(integer, integer, boolean) to authenticated;

create or replace function public.shpion_join_core(p_room bigint)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare uid uuid := auth.uid(); g public.shpion_rooms%rowtype; v_seat integer;
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  perform public.shpion_tick(p_room);
  select * into g from public.shpion_rooms x where x.id = p_room for update;
  if not found or g.status <> 'open' then raise exception 'shpion_gone'; end if;
  if exists (select 1 from public.shpion_players x where x.room_id = p_room and x.user_id = uid and x.left_at is null) then return; end if;
  if g.test then raise exception 'shpion_gone'; end if;
  if not public.shpion_on() then raise exception 'shpion_off'; end if;
  perform pg_advisory_xact_lock(hashtext('shpion:user:' || uid::text));
  if public.shpion_busy(uid) then raise exception 'shpion_busy'; end if;
  if (select count(*) from public.shpion_players x where x.room_id = p_room) >= 10 then raise exception 'shpion_full'; end if;
  select min(s) into v_seat from generate_series(0, 9) s where s not in (select x.seat from public.shpion_players x where x.room_id = p_room);
  insert into public.shpion_players (room_id, user_id, seat) values (p_room, uid, v_seat);
  update public.shpion_rooms x set version = x.version + 1 where x.id = p_room;
end $function$;
revoke all on function public.shpion_join_core(bigint) from public, anon, authenticated;

create or replace function public.shpion_join(p_room bigint)
returns void
language plpgsql security definer set search_path to ''
as $function$
begin
  if public.room_blocked('shpion', p_room, 'join') then raise exception 'room_unavailable'; end if;
  perform public.shpion_join_core(p_room);
end $function$;
revoke all on function public.shpion_join(bigint) from public, anon;
grant execute on function public.shpion_join(bigint) to authenticated;

-- По коду: войти (если ещё не в комнате) и вернуть номер комнаты
create or replace function public.shpion_join_code(p_code text)
returns bigint
language plpgsql security definer set search_path to ''
as $function$
declare v_id bigint;
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  select r.id into v_id from public.shpion_rooms r where r.code = upper(btrim(coalesce(p_code, ''))) and not r.test;
  if v_id is null then raise exception 'shpion_no_code'; end if;
  if exists (select 1 from public.shpion_players x where x.room_id = v_id and x.user_id = auth.uid() and x.left_at is null) then return v_id; end if;
  perform public.shpion_join(v_id);
  return v_id;
end $function$;
revoke all on function public.shpion_join_code(text) from public, anon;
grant execute on function public.shpion_join_code(text) to authenticated;

create or replace function public.shpion_settings(p_room bigint, p_rounds integer, p_adj integer)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare g public.shpion_rooms%rowtype;
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  select * into g from public.shpion_rooms x where x.id = p_room for update;
  if not found or g.status <> 'open' then raise exception 'shpion_gone'; end if;
  if g.creator is distinct from auth.uid() then raise exception 'shpion_not_host'; end if;
  if p_rounds is null or p_rounds not between 1 and 10 or p_adj is null or p_adj not between -2 and 2 then raise exception 'shpion_bad_settings'; end if;
  update public.shpion_rooms x set rounds = p_rounds, adj = p_adj, version = x.version + 1 where x.id = p_room;
end $function$;
revoke all on function public.shpion_settings(bigint, integer, integer) from public, anon;
grant execute on function public.shpion_settings(bigint, integer, integer) to authenticated;

create or replace function public.shpion_add_bot(p_room bigint)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare g public.shpion_rooms%rowtype; b record; v_seat integer;
begin
  if not public.is_admin() then raise exception 'not_admin'; end if;
  select * into g from public.shpion_rooms x where x.id = p_room for update;
  if not found or g.status <> 'open' or not g.test or g.creator <> auth.uid() then raise exception 'shpion_gone'; end if;
  if (select count(*) from public.shpion_players x where x.room_id = p_room) >= 10 then raise exception 'shpion_full'; end if;
  select * into b from public.shpion_bot_list() l where l.id not in (select x.user_id from public.shpion_players x where x.room_id = p_room) order by l.i limit 1;
  select min(s) into v_seat from generate_series(0, 9) s where s not in (select x.seat from public.shpion_players x where x.room_id = p_room);
  insert into public.shpion_players (room_id, user_id, bot_name, seat) values (p_room, b.id, b.name, v_seat);
  update public.shpion_rooms x set version = x.version + 1 where x.id = p_room;
end $function$;
revoke all on function public.shpion_add_bot(bigint) from public, anon;
grant execute on function public.shpion_add_bot(bigint) to authenticated;

create or replace function public.shpion_remove_bot(p_room bigint, p_bot uuid)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare g public.shpion_rooms%rowtype;
begin
  if not public.is_admin() then raise exception 'not_admin'; end if;
  select * into g from public.shpion_rooms x where x.id = p_room for update;
  if not found or g.status <> 'open' or not g.test or g.creator <> auth.uid() then raise exception 'shpion_gone'; end if;
  delete from public.shpion_players x where x.room_id = p_room and x.user_id = p_bot and x.bot_name is not null;
  update public.shpion_rooms x set version = x.version + 1 where x.id = p_room;
end $function$;
revoke all on function public.shpion_remove_bot(bigint, uuid) from public, anon;
grant execute on function public.shpion_remove_bot(bigint, uuid) to authenticated;

-- 7. Раунд
create or replace function public.shpion_round(p_room bigint)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare
  g public.shpion_rooms%rowtype;
  v_place public.shpion_places%rowtype;
  v_n integer; v_spies integer; v_roles text[]; k integer := 0; p record; v_first integer;
begin
  select * into g from public.shpion_rooms x where x.id = p_room for update;
  select count(*) into v_n from public.shpion_players x where x.room_id = p_room and x.left_at is null;
  v_spies := case when v_n >= 9 then 2 else 1 end;
  -- место — случайное, не то, что было в прошлом раунде
  select * into v_place from public.shpion_places l where l.id is distinct from g.place_id order by random() limit 1;
  select array_agg(r order by random()) into v_roles from unnest(v_place.roles) r;
  update public.shpion_players x set spy = false, role = null, accused = false, vote = null, guess = null where x.room_id = p_room;
  update public.shpion_players x set spy = true where x.room_id = p_room and x.user_id in
    (select y.user_id from public.shpion_players y where y.room_id = p_room and y.left_at is null order by random() limit v_spies);
  for p in select x.user_id from public.shpion_players x where x.room_id = p_room and x.left_at is null and not x.spy order by random() loop
    update public.shpion_players x set role = v_roles[1 + k % array_length(v_roles, 1)] where x.room_id = p_room and x.user_id = p.user_id;
    k := k + 1;
  end loop;
  select x.seat into v_first from public.shpion_players x where x.room_id = p_room and x.left_at is null order by random() limit 1;
  update public.shpion_rooms x
     set round_no = x.round_no + 1, phase = 'talk', phase_at = now(),
         deadline = now() + make_interval(mins => greatest(1, public.shpion_minutes(v_n) + x.adj)),
         left_ms = null, place_id = v_place.id, asker = v_first, asked_by = null, asker_at = now(),
         accuser = null, suspect = null, stopper = null, outcome = null, version = x.version + 1
   where x.id = p_room;
  perform public.shpion_log(p_room, jsonb_build_object('kind', 'round', 'n', g.round_no + 1));
end $function$;
revoke all on function public.shpion_round(bigint) from public, anon, authenticated;

create or replace function public.shpion_start(p_room bigint)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare g public.shpion_rooms%rowtype; v_n integer;
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  select * into g from public.shpion_rooms x where x.id = p_room for update;
  if not found or g.status <> 'open' then raise exception 'shpion_gone'; end if;
  if g.creator is distinct from auth.uid() then raise exception 'shpion_not_host'; end if;
  select count(*) into v_n from public.shpion_players x where x.room_id = p_room and x.left_at is null;
  if v_n < 3 then raise exception 'shpion_few'; end if;
  update public.shpion_players x set score = 0 where x.room_id = p_room;
  update public.shpion_rooms x set status = 'play', started_at = now(), round_no = 0, place_id = null where x.id = p_room;
  perform public.shpion_round(p_room);
end $function$;
revoke all on function public.shpion_start(bigint) from public, anon;
grant execute on function public.shpion_start(bigint) to authenticated;

-- Конец раунда. p_kind: accuse_spy, accuse_innocent, guess_right, guess_wrong, vote_spy, vote_innocent, vote_none, spy_left, few.
-- p_caught — место пойманного (или обвинённого невиновного), p_accuser — кто успешно обвинил.
create or replace function public.shpion_end_round(p_room bigint, p_kind text, p_caught integer default null, p_accuser integer default null)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare
  g public.shpion_rooms%rowtype;
  v_town boolean; v_bonus boolean; v_delta jsonb := '{}'; p record; d integer; v_last boolean;
begin
  select * into g from public.shpion_rooms x where x.id = p_room for update;
  v_town := p_kind in ('accuse_spy', 'guess_wrong', 'vote_spy');
  v_bonus := p_kind in ('guess_right', 'accuse_innocent', 'vote_innocent');
  for p in select * from public.shpion_players x where x.room_id = p_room and x.left_at is null loop
    d := 0;
    if p_kind in ('accuse_spy', 'vote_spy') then
      -- поймали шпиона: не-шпионам +1 (и непойманному второму шпиону — как не-шпиону), успешно обвинившему ещё +1
      if not p.spy or p.seat <> p_caught then d := 1; end if;
      if p_kind = 'accuse_spy' and p.seat = p_accuser then d := d + 1; end if;
    elsif p_kind = 'guess_wrong' then
      if not p.spy then d := 1; end if;
    elsif p_kind in ('guess_right', 'accuse_innocent', 'vote_innocent', 'vote_none') then
      if p.spy then d := 2 + case when v_bonus then 2 else 0 end; end if;
    end if;
    if d <> 0 then update public.shpion_players x set score = x.score + d where x.room_id = p_room and x.user_id = p.user_id; end if;
    v_delta := v_delta || jsonb_build_object(p.seat::text, d);
  end loop;
  v_last := g.round_no >= g.rounds or p_kind = 'few';
  update public.shpion_rooms x
     set phase = 'result', phase_at = now(), deadline = case when v_last then null else now() + interval '90 seconds' end, left_ms = null,
         outcome = jsonb_build_object(
           'kind', p_kind, 'town', v_town, 'place_id', g.place_id,
           'place', (select l.name from public.shpion_places l where l.id = g.place_id),
           'spies', (select coalesce(jsonb_agg(y.seat order by y.seat), '[]') from public.shpion_players y where y.room_id = p_room and y.spy),
           'roles', (select coalesce(jsonb_object_agg(y.seat::text, y.role), '{}') from public.shpion_players y where y.room_id = p_room and y.role is not null),
           'guesses', (select coalesce(jsonb_object_agg(y.seat::text, y.guess), '{}') from public.shpion_players y where y.room_id = p_room and y.spy and y.guess is not null),
           'caught', p_caught, 'accuser', p_accuser, 'stopper', g.stopper, 'delta', v_delta, 'round', g.round_no),
         status = case when v_last then 'finished' else x.status end,
         finished_at = case when v_last then now() else x.finished_at end,
         end_reason = case when v_last then case when p_kind = 'few' then 'few' else 'done' end else x.end_reason end,
         version = x.version + 1
   where x.id = p_room;
  perform public.shpion_log(p_room, jsonb_build_object('kind', 'end', 'how', p_kind));
end $function$;
revoke all on function public.shpion_end_round(bigint, text, integer, integer) from public, anon, authenticated;

-- Сколько шпионов в игре сейчас
create or replace function public.shpion_spies(p_room bigint)
returns integer
language sql stable security definer set search_path to ''
as $function$ select count(*)::integer from public.shpion_players x where x.room_id = p_room and x.left_at is null and x.spy $function$;
revoke all on function public.shpion_spies(bigint) from public, anon, authenticated;

-- Обвинение: прошло / не прошло / ещё ждём. p_final — срок вышел.
create or replace function public.shpion_accuse_check(p_room bigint, p_final boolean)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare
  g public.shpion_rooms%rowtype;
  v_all integer; v_elig integer; v_yes integer; v_no integer; v_need integer; v_extra integer; v_spy boolean;
begin
  select * into g from public.shpion_rooms x where x.id = p_room for update;
  if g.phase <> 'accuse' then return; end if;
  v_extra := greatest(public.shpion_spies(p_room) - 1, 0);
  -- голосуют все, кроме подозреваемого (обвинитель — «да» сразу); без связи — не ждём (только когда срок вышел)
  select count(*) filter (where true),
         count(*) filter (where x.seat = g.accuser or public.shpion_online(x) or x.vote is not null),
         count(*) filter (where x.vote = 'yes'),
         count(*) filter (where x.vote = 'no')
    into v_all, v_elig, v_yes, v_no
    from public.shpion_players x where x.room_id = p_room and x.left_at is null and x.seat <> g.suspect;
  v_need := (case when p_final then v_elig else v_all end) - v_extra;
  if v_yes >= greatest(v_need, 1) then
    select x.spy into v_spy from public.shpion_players x where x.room_id = p_room and x.seat = g.suspect;
    if v_spy then perform public.shpion_end_round(p_room, 'accuse_spy', g.suspect, g.accuser);
    else perform public.shpion_end_round(p_room, 'accuse_innocent', g.suspect, g.accuser); end if;
    return;
  end if;
  if p_final or v_no > v_extra then
    update public.shpion_rooms x
       set phase = 'talk', phase_at = now(), deadline = now() + make_interval(secs => greatest(coalesce(x.left_ms, 0), 1000) / 1000.0),
           left_ms = null, accuser = null, suspect = null, version = x.version + 1
     where x.id = p_room;
    update public.shpion_players x set vote = null where x.room_id = p_room;
    perform public.shpion_log(p_room, jsonb_build_object('kind', 'accuse_fail', 'suspect', g.suspect, 'accuser', g.accuser));
  end if;
end $function$;
revoke all on function public.shpion_accuse_check(bigint, boolean) from public, anon, authenticated;

-- Шпионы называют место: все назвали или срок вышел
create or replace function public.shpion_guess_check(p_room bigint, p_final boolean)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare g public.shpion_rooms%rowtype; v_left integer; v_right boolean;
begin
  select * into g from public.shpion_rooms x where x.id = p_room for update;
  if g.phase <> 'guess' then return; end if;
  select count(*) filter (where x.guess is null), coalesce(bool_or(x.guess = g.place_id), false) into v_left, v_right
    from public.shpion_players x where x.room_id = p_room and x.left_at is null and x.spy;
  if v_right then perform public.shpion_end_round(p_room, 'guess_right'); return; end if;
  if v_left = 0 or p_final then perform public.shpion_end_round(p_room, 'guess_wrong'); end if;
end $function$;
revoke all on function public.shpion_guess_check(bigint, boolean) from public, anon, authenticated;

-- Голосование в конце раунда: все на месте проголосовали или срок вышел
create or replace function public.shpion_vote_check(p_room bigint, p_final boolean)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare
  g public.shpion_rooms%rowtype;
  v_wait integer; v_top integer; v_cnt integer; v_tie boolean; v_elig integer; v_extra integer; v_spy boolean;
begin
  select * into g from public.shpion_rooms x where x.id = p_room for update;
  if g.phase <> 'vote' then return; end if;
  select count(*) into v_wait from public.shpion_players x
   where x.room_id = p_room and x.left_at is null and x.vote is null and public.shpion_online(x);
  if v_wait > 0 and not p_final then return; end if;
  select max(t.c) into v_cnt from (select count(*)::integer c from public.shpion_players x
     where x.room_id = p_room and x.left_at is null and x.vote is not null group by x.vote) t;
  select min(t.s), count(*) > 1 into v_top, v_tie from (select x.vote::integer s from public.shpion_players x
     where x.room_id = p_room and x.left_at is null and x.vote is not null group by x.vote having count(*) = v_cnt) t;
  if v_top is null or v_tie then perform public.shpion_end_round(p_room, 'vote_none'); return; end if;
  v_extra := greatest(public.shpion_spies(p_room) - 1, 0);
  select count(*) into v_elig from public.shpion_players x
   where x.room_id = p_room and x.left_at is null and x.seat <> v_top and (public.shpion_online(x) or x.vote is not null);
  if v_cnt >= greatest(v_elig - v_extra, 1) then
    select x.spy into v_spy from public.shpion_players x where x.room_id = p_room and x.seat = v_top;
    perform public.shpion_end_round(p_room, case when v_spy then 'vote_spy' else 'vote_innocent' end, v_top);
  else
    perform public.shpion_end_round(p_room, 'vote_none');
  end if;
end $function$;
revoke all on function public.shpion_vote_check(bigint, boolean) from public, anon, authenticated;

-- 8. Сроки, боты, чистка — при каждом запросе к комнате
create or replace function public.shpion_tick(p_room bigint)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare
  g public.shpion_rooms%rowtype; b record; v_seen timestamptz; v_t integer; v_n integer;
begin
  select * into g from public.shpion_rooms x where x.id = p_room for update;
  if not found or g.status in ('finished', 'cancelled') then return; end if;
  select max(x.seen_at) into v_seen from public.shpion_players x where x.room_id = p_room and x.bot_name is null and x.left_at is null;
  if g.status = 'open' then
    if v_seen is null or v_seen < now() - make_interval(mins => public.shpion_cfg('shpion_lobby_idle_min', 10))
       or g.created_at < now() - make_interval(mins => public.shpion_cfg('shpion_lobby_max_min', 60)) then
      update public.shpion_rooms x set status = 'cancelled', finished_at = now(), end_reason = 'idle', version = x.version + 1 where x.id = p_room;
    end if;
    return;
  end if;
  -- партия: никого на месте — заканчиваем
  if v_seen is null or v_seen < now() - make_interval(mins => public.shpion_cfg('shpion_idle_min', 10)) then
    update public.shpion_rooms x set status = 'finished', finished_at = now(), end_reason = 'idle', phase = 'result', deadline = null,
           version = x.version + 1 where x.id = p_room;
    return;
  end if;
  -- боты (только в тестовой комнате): через 2 секунды после начала этапа
  if g.test and g.phase_at < now() - interval '2 seconds' then
    if g.phase = 'talk' and g.asker_at < now() - interval '4 seconds'
       and exists (select 1 from public.shpion_players x where x.room_id = p_room and x.seat = g.asker and x.bot_name is not null) then
      select x.seat into v_t from public.shpion_players x where x.room_id = p_room and x.left_at is null and x.seat <> g.asker
         and x.seat is distinct from g.asked_by order by random() limit 1;
      if v_t is not null then
        update public.shpion_rooms x set asked_by = x.asker, asker = v_t, asker_at = now(), version = x.version + 1 where x.id = p_room;
      end if;
    elsif g.phase = 'accuse' then
      update public.shpion_players x set vote = case when random() < 0.7 then 'yes' else 'no' end
       where x.room_id = p_room and x.bot_name is not null and x.left_at is null and x.vote is null and x.seat <> g.suspect;
      perform public.shpion_accuse_check(p_room, false);
    elsif g.phase = 'guess' then
      update public.shpion_players x set guess = case when random() < 0.4 then g.place_id else (select l.id from public.shpion_places l order by random() limit 1) end
       where x.room_id = p_room and x.bot_name is not null and x.left_at is null and x.spy and x.guess is null;
      perform public.shpion_guess_check(p_room, false);
    elsif g.phase = 'vote' then
      update public.shpion_players x set vote = (select y.seat::text from public.shpion_players y where y.room_id = p_room and y.left_at is null and y.seat <> x.seat order by random() limit 1)
       where x.room_id = p_room and x.bot_name is not null and x.left_at is null and x.vote is null;
      perform public.shpion_vote_check(p_room, false);
    end if;
    select * into g from public.shpion_rooms x where x.id = p_room;
  end if;
  if g.status <> 'play' or g.deadline is null or g.deadline > now() then return; end if;
  if g.phase = 'talk' then
    update public.shpion_rooms x set phase = 'vote', phase_at = now(), deadline = now() + interval '60 seconds', version = x.version + 1 where x.id = p_room;
    update public.shpion_players x set vote = null where x.room_id = p_room;
    perform public.shpion_log(p_room, jsonb_build_object('kind', 'time_up'));
  elsif g.phase = 'accuse' then perform public.shpion_accuse_check(p_room, true);
  elsif g.phase = 'guess' then perform public.shpion_guess_check(p_room, true);
  elsif g.phase = 'vote' then perform public.shpion_vote_check(p_room, true);
  elsif g.phase = 'result' then
    select count(*) into v_n from public.shpion_players x where x.room_id = p_room and x.left_at is null;
    if v_n >= 3 then perform public.shpion_round(p_room); end if;
  end if;
end $function$;
revoke all on function public.shpion_tick(bigint) from public, anon, authenticated;

-- 9. Действия в раунде. Общая проверка: игрок в партии, этап нужный (комната заблокирована на время действия).
create or replace function public.shpion_me(p_room bigint, p_phases text[])
returns public.shpion_players
language plpgsql security definer set search_path to ''
as $function$
declare g public.shpion_rooms%rowtype; me public.shpion_players%rowtype;
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  perform public.shpion_tick(p_room);
  select * into g from public.shpion_rooms x where x.id = p_room for update;
  if not found then raise exception 'shpion_gone'; end if;
  select * into me from public.shpion_players x where x.room_id = p_room and x.user_id = auth.uid() and x.left_at is null;
  if not found then raise exception 'shpion_gone'; end if;
  if g.status <> 'play' or not (g.phase = any (p_phases)) then raise exception 'shpion_phase'; end if;
  update public.shpion_players x set seen_at = now() where x.room_id = p_room and x.user_id = me.user_id;
  return me;
end $function$;
revoke all on function public.shpion_me(bigint, text[]) from public, anon, authenticated;

-- «Я спросил(а) …»: кто спрашивает сейчас, отмечает, кого спросил — теперь спрашивает тот
create or replace function public.shpion_asked(p_room bigint, p_seat integer)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare me public.shpion_players%rowtype; g public.shpion_rooms%rowtype;
begin
  me := public.shpion_me(p_room, array['talk']);
  select * into g from public.shpion_rooms x where x.id = p_room;
  if g.asker is distinct from me.seat then raise exception 'shpion_not_asker'; end if;
  if p_seat = me.seat or p_seat is not distinct from g.asked_by
     or not exists (select 1 from public.shpion_players x where x.room_id = p_room and x.seat = p_seat and x.left_at is null) then
    raise exception 'shpion_bad_target';
  end if;
  update public.shpion_rooms x set asked_by = me.seat, asker = p_seat, asker_at = now(), version = x.version + 1 where x.id = p_room;
end $function$;
revoke all on function public.shpion_asked(bigint, integer) from public, anon;
grant execute on function public.shpion_asked(bigint, integer) to authenticated;

-- «Спрашиваю я»: если тот, чья очередь, без связи или вышел
create or replace function public.shpion_take_turn(p_room bigint)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare me public.shpion_players%rowtype; g public.shpion_rooms%rowtype;
begin
  me := public.shpion_me(p_room, array['talk']);
  select * into g from public.shpion_rooms x where x.id = p_room;
  if exists (select 1 from public.shpion_players x where x.room_id = p_room and x.seat = g.asker and x.left_at is null and public.shpion_online(x)) then
    raise exception 'shpion_not_asker';
  end if;
  update public.shpion_rooms x set asked_by = null, asker = me.seat, asker_at = now(), version = x.version + 1 where x.id = p_room;
end $function$;
revoke all on function public.shpion_take_turn(bigint) from public, anon;
grant execute on function public.shpion_take_turn(bigint) to authenticated;

-- Обвинить (один раз за раунд): время останавливается, остальные голосуют 30 секунд
create or replace function public.shpion_accuse(p_room bigint, p_seat integer)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare me public.shpion_players%rowtype;
begin
  me := public.shpion_me(p_room, array['talk']);
  if me.accused then raise exception 'shpion_accused'; end if;
  if p_seat = me.seat or not exists (select 1 from public.shpion_players x where x.room_id = p_room and x.seat = p_seat and x.left_at is null) then
    raise exception 'shpion_bad_target';
  end if;
  update public.shpion_players x set vote = null where x.room_id = p_room;
  update public.shpion_players x set accused = true, vote = 'yes' where x.room_id = p_room and x.user_id = me.user_id;
  update public.shpion_rooms x
     set phase = 'accuse', phase_at = now(), left_ms = greatest(0, floor(extract(epoch from (x.deadline - now())) * 1000))::integer,
         deadline = now() + interval '30 seconds', accuser = me.seat, suspect = p_seat, version = x.version + 1
   where x.id = p_room;
  perform public.shpion_log(p_room, jsonb_build_object('kind', 'accuse', 'accuser', me.seat, 'suspect', p_seat));
  perform public.shpion_accuse_check(p_room, false);
end $function$;
revoke all on function public.shpion_accuse(bigint, integer) from public, anon;
grant execute on function public.shpion_accuse(bigint, integer) to authenticated;

create or replace function public.shpion_vote(p_room bigint, p_yes boolean)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare me public.shpion_players%rowtype; g public.shpion_rooms%rowtype;
begin
  me := public.shpion_me(p_room, array['accuse']);
  select * into g from public.shpion_rooms x where x.id = p_room;
  if me.seat = g.suspect or me.seat = g.accuser then raise exception 'shpion_no_vote'; end if;
  if me.vote is not null then raise exception 'shpion_voted'; end if;
  if p_yes is null then raise exception 'shpion_bad_target'; end if;
  update public.shpion_players x set vote = case when p_yes then 'yes' else 'no' end where x.room_id = p_room and x.user_id = me.user_id;
  update public.shpion_rooms x set version = x.version + 1 where x.id = p_room;
  perform public.shpion_accuse_check(p_room, false);
end $function$;
revoke all on function public.shpion_vote(bigint, boolean) from public, anon;
grant execute on function public.shpion_vote(bigint, boolean) to authenticated;

-- Шпион останавливает время и называет место (при двух шпионах раскрываются оба)
create or replace function public.shpion_stop(p_room bigint)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare me public.shpion_players%rowtype;
begin
  me := public.shpion_me(p_room, array['talk', 'accuse']);
  if not me.spy then raise exception 'shpion_not_spy'; end if;
  update public.shpion_players x set vote = null where x.room_id = p_room;
  update public.shpion_rooms x
     set phase = 'guess', phase_at = now(), deadline = now() + interval '40 seconds', stopper = me.seat,
         accuser = null, suspect = null, left_ms = null, version = x.version + 1
   where x.id = p_room;
  perform public.shpion_log(p_room, jsonb_build_object('kind', 'stop', 'seat', me.seat));
end $function$;
revoke all on function public.shpion_stop(bigint) from public, anon;
grant execute on function public.shpion_stop(bigint) to authenticated;

create or replace function public.shpion_guess(p_room bigint, p_place integer)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare me public.shpion_players%rowtype;
begin
  me := public.shpion_me(p_room, array['guess']);
  if not me.spy then raise exception 'shpion_not_spy'; end if;
  if me.guess is not null then raise exception 'shpion_voted'; end if;
  if not exists (select 1 from public.shpion_places l where l.id = p_place) then raise exception 'shpion_bad_target'; end if;
  update public.shpion_players x set guess = p_place where x.room_id = p_room and x.user_id = me.user_id;
  update public.shpion_rooms x set version = x.version + 1 where x.id = p_room;
  perform public.shpion_guess_check(p_room, false);
end $function$;
revoke all on function public.shpion_guess(bigint, integer) from public, anon;
grant execute on function public.shpion_guess(bigint, integer) to authenticated;

-- Время вышло: тайно выбрать подозреваемого (один раз)
create or replace function public.shpion_pick(p_room bigint, p_seat integer)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare me public.shpion_players%rowtype;
begin
  me := public.shpion_me(p_room, array['vote']);
  if me.vote is not null then raise exception 'shpion_voted'; end if;
  if p_seat = me.seat or not exists (select 1 from public.shpion_players x where x.room_id = p_room and x.seat = p_seat and x.left_at is null) then
    raise exception 'shpion_bad_target';
  end if;
  update public.shpion_players x set vote = p_seat::text where x.room_id = p_room and x.user_id = me.user_id;
  update public.shpion_rooms x set version = x.version + 1 where x.id = p_room;
  perform public.shpion_vote_check(p_room, false);
end $function$;
revoke all on function public.shpion_pick(bigint, integer) from public, anon;
grant execute on function public.shpion_pick(bigint, integer) to authenticated;

-- Следующий раунд (хозяин; иначе сам через 90 секунд)
create or replace function public.shpion_next(p_room bigint)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare me public.shpion_players%rowtype; g public.shpion_rooms%rowtype;
begin
  me := public.shpion_me(p_room, array['result']);
  select * into g from public.shpion_rooms x where x.id = p_room;
  if g.creator is distinct from me.user_id then raise exception 'shpion_not_host'; end if;
  perform public.shpion_round(p_room);
end $function$;
revoke all on function public.shpion_next(bigint) from public, anon;
grant execute on function public.shpion_next(bigint) to authenticated;

-- Выйти: из лобби — просто уйти; из партии — выбыл (вышел шпион — раунд не засчитан; меньше 3 — партия закончена)
create or replace function public.shpion_leave(p_room bigint)
returns void
language plpgsql security definer set search_path to ''
as $function$
declare uid uuid := auth.uid(); g public.shpion_rooms%rowtype; me public.shpion_players%rowtype; v_n integer; v_t integer;
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  perform public.shpion_tick(p_room);
  select * into g from public.shpion_rooms x where x.id = p_room for update;
  if not found then raise exception 'shpion_gone'; end if;
  select * into me from public.shpion_players x where x.room_id = p_room and x.user_id = uid and x.left_at is null;
  if not found then return; end if;
  if g.status = 'open' then
    delete from public.shpion_players x where x.room_id = p_room and x.user_id = uid;
    if g.creator = uid then perform public.shpion_pass_host(p_room); end if;
    if not exists (select 1 from public.shpion_players x where x.room_id = p_room and x.bot_name is null) then
      update public.shpion_rooms x set status = 'cancelled', finished_at = now(), end_reason = 'left', version = x.version + 1 where x.id = p_room;
    else
      update public.shpion_rooms x set version = x.version + 1 where x.id = p_room;
    end if;
    return;
  end if;
  if g.status <> 'play' then
    update public.shpion_players x set left_at = now() where x.room_id = p_room and x.user_id = uid;
    return;
  end if;
  update public.shpion_players x set left_at = now(), vote = null where x.room_id = p_room and x.user_id = uid;
  if g.creator = uid then perform public.shpion_pass_host(p_room); end if;
  perform public.shpion_log(p_room, jsonb_build_object('kind', 'left', 'seat', me.seat));
  select count(*) into v_n from public.shpion_players x where x.room_id = p_room and x.left_at is null;
  if v_n < 3 or not exists (select 1 from public.shpion_players x where x.room_id = p_room and x.left_at is null and x.bot_name is null) then
    if g.phase = 'result' then
      update public.shpion_rooms x set status = 'finished', finished_at = now(), end_reason = 'few', deadline = null, version = x.version + 1 where x.id = p_room;
    else
      perform public.shpion_end_round(p_room, 'few');
    end if;
    return;
  end if;
  if g.phase = 'result' then return; end if;
  if me.spy then perform public.shpion_end_round(p_room, 'spy_left'); return; end if;
  if g.asker = me.seat then
    select x.seat into v_t from public.shpion_players x where x.room_id = p_room and x.left_at is null
     order by (x.seat - me.seat + 10) % 10 limit 1;
    update public.shpion_rooms x set asker = v_t, asked_by = null, asker_at = now() where x.id = p_room;
  end if;
  if g.asked_by = me.seat then update public.shpion_rooms x set asked_by = null where x.id = p_room; end if;
  if g.phase = 'accuse' then
    if g.suspect = me.seat then
      update public.shpion_rooms x set phase = 'talk', phase_at = now(), deadline = now() + make_interval(secs => greatest(coalesce(x.left_ms, 0), 1000) / 1000.0),
             left_ms = null, accuser = null, suspect = null, version = x.version + 1 where x.id = p_room;
      update public.shpion_players x set vote = null where x.room_id = p_room;
    else perform public.shpion_accuse_check(p_room, false); end if;
  elsif g.phase = 'vote' then perform public.shpion_vote_check(p_room, false);
  end if;
end $function$;
revoke all on function public.shpion_leave(bigint) from public, anon;
grant execute on function public.shpion_leave(bigint) to authenticated;

-- 10. Вид комнаты для телефона: роль и место — только свои; шпионы раскрыты только когда назвали себя или раунд закончился
create or replace function public.shpion_view_core(p_room bigint)
returns jsonb
language plpgsql security definer set search_path to ''
as $function$
declare
  uid uuid := auth.uid(); g public.shpion_rooms%rowtype; me public.shpion_players%rowtype; v_n integer; v_players jsonb; v_my jsonb;
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  update public.shpion_players x set seen_at = now() where x.room_id = p_room and x.user_id = uid and x.left_at is null;
  perform public.shpion_tick(p_room);
  select * into g from public.shpion_rooms x where x.id = p_room;
  if not found then raise exception 'shpion_gone'; end if;
  select * into me from public.shpion_players x where x.room_id = p_room and x.user_id = uid and x.left_at is null;
  if not found then raise exception 'shpion_gone'; end if;
  select count(*) into v_n from public.shpion_players x where x.room_id = p_room and x.left_at is null;
  select coalesce(jsonb_agg(jsonb_build_object(
           'seat', x.seat, 'id', x.user_id, 'bot', x.bot_name is not null,
           'name', coalesce(x.bot_name, pr.display_name, 'Игрок'), 'color', pr.color, 'avatar', pr.avatar,
           'me', x.user_id = uid, 'creator', x.user_id = g.creator, 'score', x.score, 'out', x.left_at is not null,
           'online', public.shpion_online(x), 'accused', x.accused,
           'voted', g.phase in ('accuse', 'vote') and x.vote is not null and x.seat is distinct from g.accuser,
           'guessed', g.phase = 'guess' and x.spy and x.guess is not null,
           'spy', case when g.phase = 'guess' and x.spy then true end) order by x.seat), '[]')
    into v_players
    from public.shpion_players x left join public.profiles pr on pr.id = x.user_id and x.bot_name is null
   where x.room_id = p_room and (x.left_at is null or g.status = 'play' or g.status = 'finished');
  v_my := jsonb_build_object('seat', me.seat, 'accused', me.accused, 'vote', me.vote, 'guess', me.guess);
  if g.status = 'play' and g.phase <> 'result' then
    v_my := v_my || jsonb_build_object('spy', me.spy, 'role', me.role,
              'place', case when me.spy then null else (select l.name from public.shpion_places l where l.id = g.place_id) end);
  end if;
  return jsonb_build_object(
    'id', g.id, 'code', g.code, 'status', g.status, 'phase', g.phase, 'test', g.test, 'host', g.creator = uid,
    'rounds', g.rounds, 'round', g.round_no, 'adj', g.adj, 'minutes', public.shpion_minutes(greatest(v_n, 3)), 'n', v_n,
    'deadline_ms', case when g.deadline is null then null else floor(extract(epoch from g.deadline) * 1000) end,
    'left_ms', g.left_ms, 'server_ms', floor(extract(epoch from clock_timestamp()) * 1000),
    'asker', g.asker, 'asked_by', g.asked_by, 'accuser', g.accuser, 'suspect', g.suspect, 'stopper', g.stopper,
    'outcome', case when g.phase = 'result' then g.outcome end, 'end_reason', g.end_reason,
    'version', g.version, 'log', g.log, 'players', v_players, 'my', v_my,
    'places', (select jsonb_agg(jsonb_build_object('id', l.id, 'name', l.name) order by l.name) from public.shpion_places l));
end $function$;
revoke all on function public.shpion_view_core(bigint) from public, anon, authenticated;

create or replace function public.shpion_view(p_room bigint)
returns jsonb
language plpgsql security definer set search_path to ''
as $function$
begin
  if public.room_blocked('shpion', p_room, 'view') then raise exception 'room_unavailable'; end if;
  return public.shpion_view_core(p_room);
end $function$;
revoke all on function public.shpion_view(bigint) from public, anon;
grant execute on function public.shpion_view(bigint) to authenticated;

-- Список: открытые комнаты (кроме тестовых и тех, где кто-то в блокировке со мной) и моя текущая
create or replace function public.shpion_list()
returns jsonb
language plpgsql security definer set search_path to ''
as $function$
declare uid uuid := auth.uid(); r record; v jsonb := '[]';
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  for r in select g.id from public.shpion_rooms g
            where g.status in ('open', 'play')
              and (exists (select 1 from public.shpion_players x where x.room_id = g.id and x.user_id = uid and x.left_at is null)
                   or (g.status = 'open' and not g.test))
            order by g.created_at desc limit 40 loop
    perform public.shpion_tick(r.id);
  end loop;
  select coalesce(jsonb_agg(t.j order by t.mine desc, t.created_at desc), '[]') into v from (
    select g.created_at,
           exists (select 1 from public.shpion_players x where x.room_id = g.id and x.user_id = uid and x.left_at is null) mine,
           jsonb_build_object('id', g.id, 'status', g.status, 'test', g.test, 'rounds', g.rounds,
             'mine', exists (select 1 from public.shpion_players x where x.room_id = g.id and x.user_id = uid and x.left_at is null),
             'host_name', (select coalesce(p.display_name, 'Игрок') from public.profiles p where p.id = g.creator),
             'players', (select coalesce(jsonb_agg(jsonb_build_object('id', x.user_id, 'bot', x.bot_name is not null,
                            'name', coalesce(x.bot_name, p.display_name), 'color', p.color, 'avatar', p.avatar) order by x.seat), '[]')
                           from public.shpion_players x left join public.profiles p on p.id = x.user_id and x.bot_name is null
                          where x.room_id = g.id and x.left_at is null)) j
      from public.shpion_rooms g
     where g.status in ('open', 'play')
       and (exists (select 1 from public.shpion_players x where x.room_id = g.id and x.user_id = uid and x.left_at is null)
            or (g.status = 'open' and not g.test and not public.room_blocked('shpion', g.id, 'join')))
     limit 40) t;
  return v;
end $function$;
revoke all on function public.shpion_list() from public, anon;
grant execute on function public.shpion_list() to authenticated;

-- 11. Чистка (расписание раз в 5 минут): забытые комнаты закрываются, старые законченные удаляются
create or replace function public.shpion_cleanup()
returns integer
language plpgsql security definer set search_path to ''
as $function$
declare r record; n integer;
begin
  for r in select g.id from public.shpion_rooms g where g.status in ('open', 'play') loop
    perform public.shpion_tick(r.id);
  end loop;
  delete from public.shpion_rooms g where g.status in ('finished', 'cancelled')
     and coalesce(g.finished_at, g.created_at) < now() - make_interval(days => public.shpion_cfg('shpion_keep_days', 7));
  get diagnostics n = row_count;
  return n;
end $function$;
revoke all on function public.shpion_cleanup() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('shpion-cleanup', '*/5 * * * *', 'select public.shpion_cleanup()');
  end if;
end $$;
