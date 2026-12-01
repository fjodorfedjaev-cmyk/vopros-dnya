-- Миграция xp_01: опыт, уровни и рейтинг (01.12.2026).
-- Опыт (XP) — отдельно от монет: только растёт, не тратится. Всё считает база (триггеры на настоящих событиях), сайт только показывает.
-- Монеты не меняются, кроме: монетные бонусы серии выключены (app_settings.streak_bonus_enabled = 'false'),
-- за новый уровень — монеты (10 × номер уровня, книга монет reason 'level', ref 'level:N' — строго один раз).
--
-- ИСТОЧНИКИ ОПЫТА (xp_events.source, ref — уникален вместе с человеком: повтор ничего не даёт):
--   question / fill / poll — ежедневные задания (основной Выбор, без дополнительных), × множитель серии; ref = день.
--       День серии = (дней подряд с Вопросом или Словом по вчера) + 1; множители — app_settings.xp_streak_mult.
--   suggest      — одобренный «Свой вопрос»; ref = номер предложения.
--   card_open    — открытие карточки из колоды (за монеты); pack_open — открытие пака; ref = номер события карточек.
--   market_sale  — продажа в Лавке (только продавцу): цена × xp_market_per_coin; ref = номер лота.
--   game_sector / game_zigzag — монеты, заработанные в Секторе (1 за 5 очков) и Зигзаге, × xp_game_per_coin; ref = запись книги монет.
--   duel         — дуэль в Секторе: очки × xp_duel_per_point (обоим игрокам); ref = <дуэль>:p1 / :p2.
--   Дурак, Покер, «Верю — не верю», казино, комментарии, реакции — опыта не дают.
-- УРОВЕНЬ: с N на N+1 нужно level_step × N опыта (всего до уровня L: level_step·L·(L−1)/2). Максимума нет, не понижается.
-- РЕЙТИНГ: xp_rating('friends' | 'company', 'week' | 'all'); неделя — с понедельника по Таллину.

-- ===== 1. Настройки =====
insert into public.app_settings (key, value) values
  ('xp_question', '50'), ('xp_fill', '50'), ('xp_poll', '30'), ('xp_streak_mult', '1.0,1.1,1.2,1.3,1.5'),
  ('xp_suggest', '20'), ('xp_card_open', '30'), ('xp_pack_open', '10'), ('xp_market_per_coin', '0.02'),
  ('xp_game_per_coin', '0.1'), ('xp_duel_per_point', '0.02'), ('level_step', '100'), ('level_reward_per_level', '10'),
  ('streak_bonus_enabled', 'false')
on conflict (key) do nothing;

create or replace function public.setting_num(p_key text, p_default numeric)
 returns numeric language sql stable security definer set search_path to ''
as $$ select coalesce((select nullif(trim(s.value), '')::numeric from public.app_settings s where s.key = p_key), p_default) $$;
revoke all on function public.setting_num(text, numeric) from public, anon, authenticated;

-- Множитель серии для дня серии k: k-е число из списка (дальше — последнее).
create or replace function public.xp_streak_mult(p_k integer)
 returns numeric language sql stable security definer set search_path to ''
as $$
  select coalesce(m[least(greatest(p_k, 1), array_length(m, 1))]::numeric, 1)
    from (select string_to_array(regexp_replace(coalesce((select s.value from public.app_settings s where s.key = 'xp_streak_mult'), '1'), '\s', '', 'g'), ',') m) x
$$;
revoke all on function public.xp_streak_mult(integer) from public, anon, authenticated;

create or replace function public.level_of(p_xp numeric)
 returns integer language sql stable security definer set search_path to ''
as $$ select greatest(1, floor((1 + sqrt(1 + 8 * greatest(coalesce(p_xp, 0), 0) / public.setting_num('level_step', 100))) / 2)::integer) $$;
revoke all on function public.level_of(numeric) from public, anon, authenticated;

create or replace function public.level_floor(p_level integer)
 returns numeric language sql stable security definer set search_path to ''
as $$ select public.setting_num('level_step', 100) * p_level * (p_level - 1) / 2 $$;
revoke all on function public.level_floor(integer) from public, anon, authenticated;

create or replace function public.xp_week_start()
 returns timestamptz language sql stable security definer set search_path to ''
as $$ select (date_trunc('week', now() at time zone 'Europe/Tallinn')) at time zone 'Europe/Tallinn' $$;
revoke all on function public.xp_week_start() from public, anon, authenticated;

-- ===== 2. Таблицы =====
create table if not exists public.xp_events (
  id bigserial primary key,
  user_id uuid not null,
  source text not null check (source in ('question', 'fill', 'poll', 'suggest', 'card_open', 'pack_open', 'market_sale', 'game_sector', 'game_zigzag', 'duel')),
  ref text not null,
  amount numeric(12, 2) not null check (amount > 0),
  mult numeric(4, 2),
  backfill boolean not null default false,       -- пересчёт истории при выкладке
  created_at timestamptz not null default now(),
  unique (user_id, source, ref)                   -- одно событие — один раз
);
create index if not exists xp_events_time on public.xp_events (created_at);
create index if not exists xp_events_user on public.xp_events (user_id, created_at);
alter table public.xp_events enable row level security;
revoke all on public.xp_events from anon, authenticated;
revoke all on sequence public.xp_events_id_seq from anon, authenticated;

create or replace function public.xp_events_readonly() returns trigger
 language plpgsql set search_path to '' as $$ begin raise exception 'xp_log_readonly'; end $$;
drop trigger if exists xp_events_readonly on public.xp_events;
create trigger xp_events_readonly before update or delete on public.xp_events for each row execute function public.xp_events_readonly();

create table if not exists public.xp_state (
  user_id uuid primary key,
  xp numeric(14, 2) not null default 0,
  level integer not null default 1,
  level_paid integer not null default 1,          -- до какого уровня монеты уже выданы
  level_seen integer not null default 1,          -- до какого уровня человек видел окно «Уровень N!»
  updated_at timestamptz not null default now()
);
alter table public.xp_state enable row level security;
revoke all on public.xp_state from anon, authenticated;

-- Книга монет: причина 'level', один раз на человека и уровень.
do $$ declare d text; begin
  select pg_get_constraintdef(oid) into d from pg_constraint where conrelid = 'public.points_ledger'::regclass and conname = 'points_ledger_reason_check';
  if d is not null and position('''level''' in d) = 0 then
    execute 'alter table public.points_ledger drop constraint points_ledger_reason_check';
    execute 'alter table public.points_ledger add constraint points_ledger_reason_check ' || replace(d, 'ARRAY[', 'ARRAY[''level''::text, ');
  end if;
end $$;
create unique index if not exists points_ledger_level_once on public.points_ledger (user_id, ref) where reason = 'level';

-- ===== 3. Начисление: только база, строго один раз =====
create or replace function public.xp_add(p_user uuid, p_source text, p_ref text, p_amount numeric, p_mult numeric default null, p_at timestamptz default now())
 returns numeric language plpgsql security definer set search_path to '' as $$
declare amt numeric := round(coalesce(p_amount, 0), 2); eid bigint; st public.xp_state%rowtype; lv integer; k integer; rw numeric;
begin
  if p_user is null or amt <= 0 then return 0; end if;
  if not exists (select 1 from public.profiles p where p.id = p_user and p.deleted_at is null) then return 0; end if;
  insert into public.xp_events (user_id, source, ref, amount, mult, created_at) values (p_user, p_source, p_ref, amt, p_mult, coalesce(p_at, now()))
  on conflict (user_id, source, ref) do nothing returning id into eid;
  if eid is null then return 0; end if;
  perform pg_advisory_xact_lock(hashtext('xp:' || p_user::text));
  insert into public.xp_state (user_id, xp) values (p_user, amt)
  on conflict (user_id) do update set xp = public.xp_state.xp + excluded.xp, updated_at = now()
  returning * into st;
  lv := public.level_of(st.xp);
  if lv > st.level then update public.xp_state x set level = lv where x.user_id = p_user; end if;
  if lv > st.level_paid then
    rw := public.setting_num('level_reward_per_level', 10);
    for k in st.level_paid + 1 .. lv loop
      if rw * k >= 1 then
        insert into public.points_ledger (user_id, amount, reason, ref) values (p_user, floor(rw * k)::integer, 'level', 'level:' || k) on conflict do nothing;
      end if;
    end loop;
    update public.xp_state x set level_paid = lv where x.user_id = p_user;
  end if;
  return amt;
end $$;
revoke all on function public.xp_add(uuid, text, text, numeric, numeric, timestamptz) from public, anon, authenticated;

-- Безопасная обёртка для триггеров: ошибка опыта не мешает основному действию.
create or replace function public.xp_try(p_user uuid, p_source text, p_ref text, p_amount numeric, p_mult numeric default null, p_at timestamptz default now())
 returns void language plpgsql security definer set search_path to '' as $$
begin
  perform public.xp_add(p_user, p_source, p_ref, p_amount, p_mult, p_at);
exception when others then
  raise warning 'xp_add %/%: %', p_source, p_ref, sqlerrm;
end $$;
revoke all on function public.xp_try(uuid, text, text, numeric, numeric, timestamptz) from public, anon, authenticated;

-- ===== 4. Где возникает опыт (триггеры) =====
-- Книга монет: ежедневные задания (основные, ref = день) и монеты за Сектор / Зигзаг.
create or replace function public.xp_on_ledger() returns trigger
 language plpgsql security definer set search_path to '' as $$
declare k integer; m numeric;
begin
  if new.reason in ('question', 'fill', 'poll') and new.ref = new.day::text then
    k := public.streak_on(new.user_id, new.day - 1) + 1;
    m := public.xp_streak_mult(k);
    perform public.xp_try(new.user_id, new.reason, new.ref, public.setting_num('xp_' || new.reason, 0) * m, m, new.created_at);
  elsif new.reason = 'game' and new.amount > 0 then
    if new.ref like 'zigzag:%' then
      perform public.xp_try(new.user_id, 'game_zigzag', new.ref, new.amount * public.setting_num('xp_game_per_coin', 0.1), null, new.created_at);
    elsif new.ref ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      perform public.xp_try(new.user_id, 'game_sector', new.ref, new.amount * public.setting_num('xp_game_per_coin', 0.1), null, new.created_at);
    end if;
  end if;
  return new;
end $$;
revoke all on function public.xp_on_ledger() from public, anon, authenticated;

-- Карточки: открытие из колоды и открытие пака.
create or replace function public.xp_on_card_event() returns trigger
 language plpgsql security definer set search_path to '' as $$
begin
  if new.kind = 'open' then
    perform public.xp_try(new.to_user, 'card_open', new.id::text, public.setting_num('xp_card_open', 30), null, new.created_at);
  elsif new.kind = 'unpack' then
    perform public.xp_try(new.from_user, 'pack_open', new.id::text, public.setting_num('xp_pack_open', 10), null, new.created_at);
  end if;
  return new;
end $$;
revoke all on function public.xp_on_card_event() from public, anon, authenticated;

-- Лавка: сделка состоялась — опыт продавцу.
create or replace function public.xp_on_listing() returns trigger
 language plpgsql security definer set search_path to '' as $$
begin
  if new.status = 'sold' and (tg_op = 'INSERT' or old.status is distinct from 'sold') then
    perform public.xp_try(new.seller_id, 'market_sale', new.id::text, new.price * public.setting_num('xp_market_per_coin', 0.02), null, coalesce(new.closed_at, now()));
  end if;
  return new;
end $$;
revoke all on function public.xp_on_listing() from public, anon, authenticated;

-- «Свой вопрос» одобрен.
create or replace function public.xp_on_suggestion() returns trigger
 language plpgsql security definer set search_path to '' as $$
begin
  if new.status = 'approved' and old.status is distinct from 'approved' then
    perform public.xp_try(new.user_id, 'suggest', new.id::text, public.setting_num('xp_suggest', 20), null, coalesce(new.reviewed_at, now()));
  end if;
  return new;
end $$;
revoke all on function public.xp_on_suggestion() from public, anon, authenticated;

-- Дуэль в Секторе закончилась: опыт обоим по очкам.
create or replace function public.xp_on_duel() returns trigger
 language plpgsql security definer set search_path to '' as $$
declare r numeric := public.setting_num('xp_duel_per_point', 0.02);
begin
  if new.status = 'finished' and old.status is distinct from 'finished' then
    perform public.xp_try(new.p1, 'duel', new.id || ':p1', coalesce(new.p1_score, 0) * r, null, coalesce(new.finished_at, now()));
    perform public.xp_try(new.p2, 'duel', new.id || ':p2', coalesce(new.p2_score, 0) * r, null, coalesce(new.finished_at, now()));
  end if;
  return new;
end $$;
revoke all on function public.xp_on_duel() from public, anon, authenticated;

-- Монетный бонус серии — только если включён в настройках (сейчас выключен). Остальное — как было.
create or replace function public.award_answer_points()
 returns trigger language plpgsql security definer set search_path to ''
as $function$
declare s integer; bonus integer;
begin
  insert into public.points_ledger (user_id, amount, reason, ref, day)
  values (new.user_id, case when new.kind = 'poll' then 30 else 50 end, new.kind, new.day::text, new.day)
  on conflict do nothing;
  if new.kind <> 'poll'
     and coalesce((select x.value = 'true' from public.app_settings x where x.key = 'streak_bonus_enabled'), false)
     and (select count(*) from public.answers a where a.user_id = new.user_id and a.day = new.day and a.kind <> 'poll') = 1 then
    s := public.streak_on(new.user_id, new.day);
    bonus := case s when 3 then 40 when 7 then 100 when 30 then 300 when 100 then 1000 else 0 end;
    if bonus > 0 then
      insert into public.points_ledger (user_id, amount, reason, ref, day)
      values (new.user_id, bonus, 'streak', s || ':' || new.day, new.day)
      on conflict do nothing;
    end if;
  end if;
  return new;
end $function$;

-- ===== 5. История: пересчёт опыта по прошлым событиям (без множителя серии, без монет за уровни) =====
insert into public.xp_events (user_id, source, ref, amount, mult, backfill, created_at)
select a.user_id, a.kind, a.day::text, public.setting_num('xp_' || a.kind, 0), null, true, a.created_at
  from public.answers a where a.kind in ('question', 'fill', 'poll') and public.setting_num('xp_' || a.kind, 0) > 0
on conflict do nothing;
insert into public.xp_events (user_id, source, ref, amount, backfill, created_at)
select s.user_id, 'suggest', s.id::text, public.setting_num('xp_suggest', 20), true, coalesce(s.reviewed_at, s.created_at)
  from public.suggestions s where s.status = 'approved'
on conflict do nothing;
insert into public.xp_events (user_id, source, ref, amount, backfill, created_at)
select e.to_user, 'card_open', e.id::text, public.setting_num('xp_card_open', 30), true, e.created_at
  from public.card_events e where e.kind = 'open' and e.to_user is not null
on conflict do nothing;
insert into public.xp_events (user_id, source, ref, amount, backfill, created_at)
select e.from_user, 'pack_open', e.id::text, public.setting_num('xp_pack_open', 10), true, e.created_at
  from public.card_events e where e.kind = 'unpack' and e.from_user is not null
on conflict do nothing;
insert into public.xp_events (user_id, source, ref, amount, backfill, created_at)
select l.seller_id, 'market_sale', l.id::text, round(l.price * public.setting_num('xp_market_per_coin', 0.02), 2), true, coalesce(l.closed_at, l.updated_at, l.created_at)
  from public.card_listings l where l.status = 'sold' and l.seller_id is not null and l.price * public.setting_num('xp_market_per_coin', 0.02) >= 0.01
on conflict do nothing;
insert into public.xp_events (user_id, source, ref, amount, backfill, created_at)
select l.user_id, case when l.ref like 'zigzag:%' then 'game_zigzag' else 'game_sector' end, l.ref,
       round(l.amount * public.setting_num('xp_game_per_coin', 0.1), 2), true, l.created_at
  from public.points_ledger l
 where l.reason = 'game' and l.amount > 0
   and (l.ref like 'zigzag:%' or l.ref ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
on conflict do nothing;
insert into public.xp_events (user_id, source, ref, amount, backfill, created_at)
select x.u, 'duel', x.r, round(x.sc * public.setting_num('xp_duel_per_point', 0.02), 2), true, x.t
  from (select d.p1 as u, d.id || ':p1' as r, coalesce(d.p1_score, 0) as sc, coalesce(d.finished_at, d.created_at) as t from public.sector_duels d where d.status = 'finished'
        union all
        select d.p2, d.id || ':p2', coalesce(d.p2_score, 0), coalesce(d.finished_at, d.created_at) from public.sector_duels d where d.status = 'finished') x
 where x.u is not null and x.sc * public.setting_num('xp_duel_per_point', 0.02) >= 0.01
on conflict do nothing;

-- Итог по людям: уровень по пересчёту; монеты за эти уровни задним числом не выдаются (level_paid = level_seen = level).
insert into public.xp_state (user_id, xp, level, level_paid, level_seen)
select e.user_id, sum(e.amount), public.level_of(sum(e.amount)), public.level_of(sum(e.amount)), public.level_of(sum(e.amount))
  from public.xp_events e group by e.user_id
on conflict (user_id) do nothing;

-- Триггеры — после пересчёта.
drop trigger if exists xp_on_ledger on public.points_ledger;
create trigger xp_on_ledger after insert on public.points_ledger for each row execute function public.xp_on_ledger();
drop trigger if exists xp_on_card_event on public.card_events;
create trigger xp_on_card_event after insert on public.card_events for each row execute function public.xp_on_card_event();
drop trigger if exists xp_on_listing on public.card_listings;
create trigger xp_on_listing after insert or update of status on public.card_listings for each row execute function public.xp_on_listing();
drop trigger if exists xp_on_suggestion on public.suggestions;
create trigger xp_on_suggestion after update of status on public.suggestions for each row execute function public.xp_on_suggestion();
drop trigger if exists xp_on_duel on public.sector_duels;
create trigger xp_on_duel after update of status on public.sector_duels for each row execute function public.xp_on_duel();

-- ===== 6. Для сайта =====
-- Мой опыт и уровень; new_levels — уровни, о которых ещё не показано окно (и сколько монет за них).
create or replace function public.my_xp()
 returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare me uuid := auth.uid(); st public.xp_state%rowtype; rw numeric := public.setting_num('level_reward_per_level', 10);
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  select * into st from public.xp_state x where x.user_id = me;
  if st.user_id is null then st.xp := 0; st.level := 1; st.level_seen := 1; end if;
  return jsonb_build_object('xp', st.xp, 'level', st.level, 'floor', public.level_floor(st.level), 'next', public.level_floor(st.level + 1),
    'week_xp', coalesce((select sum(e.amount) from public.xp_events e where e.user_id = me and e.created_at >= public.xp_week_start()), 0),
    'next_reward', floor(rw * (st.level + 1)),
    'new_levels', case when st.level > st.level_seen then jsonb_build_object('from', st.level_seen, 'to', st.level,
                    'coins', (select coalesce(sum(floor(rw * k)), 0) from generate_series(st.level_seen + 1, st.level) k)) end);
end $$;

create or replace function public.xp_level_seen()
 returns void language sql security definer set search_path to '' as $$
  update public.xp_state x set level_seen = x.level where x.user_id = auth.uid() and public.is_member()
$$;

-- Рейтинг: среди друзей (и меня) или участников моей компании; за неделю (с понедельника, Таллин) или за всё время.
create or replace function public.xp_rating(p_scope text, p_period text default 'week')
 returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare me uuid := auth.uid(); ws timestamptz := public.xp_week_start(); v jsonb;
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  if p_scope not in ('friends', 'company') or p_period not in ('week', 'all') then raise exception 'bad_scope'; end if;
  with people as (
    select me as u
    union
    select case when f.user_a = me then f.user_b else f.user_a end from public.friendships f
     where p_scope = 'friends' and (f.user_a = me or f.user_b = me)
    union
    select m.user_id from public.company_members m
     where p_scope = 'company' and m.company_id = public.company_of(me)
  ), src as (
    select p.id, p.display_name, p.color, p.avatar,
           coalesce(s.level, 1) as level,
           case when p_period = 'all' then coalesce(s.xp, 0)
                else coalesce((select sum(e.amount) from public.xp_events e where e.user_id = p.id and e.created_at >= ws), 0) end as xp
      from people x join public.profiles p on p.id = x.u
      left join public.xp_state s on s.user_id = p.id
     where p.deleted_at is null and (p.id = me or public.can_see(p.id))
  )
  select coalesce(jsonb_agg(jsonb_build_object('rank', r.rn, 'user_id', r.id, 'name', r.display_name, 'color', r.color, 'avatar', r.avatar,
           'level', r.level, 'xp', floor(r.xp), 'me', r.id = me) order by r.rn), '[]'::jsonb) into v
    from (select src.*, row_number() over (order by src.xp desc, src.level desc, src.display_name, src.id) as rn from src) r;
  return jsonb_build_object('scope', p_scope, 'period', p_period, 'week_start', ws, 'items', v,
                            'in_company', public.company_of(me) is not null);
end $$;

-- Мини-профиль: ещё и уровень.
create or replace function public.member_profile(p_user uuid)
 returns jsonb language plpgsql stable security definer set search_path to ''
as $function$
begin
  if public.is_blocked(auth.uid(), p_user) then return null; end if;
  return public.member_profile_core(p_user)
      || jsonb_build_object('deleted', exists (select 1 from public.profiles x where x.id = p_user and x.deleted_at is not null),
                            'level', coalesce((select s.level from public.xp_state s where s.user_id = p_user), 1));
end $function$;

do $$
declare n text;
begin
  foreach n in array array['my_xp()', 'xp_level_seen()', 'xp_rating(text,text)', 'member_profile(uuid)'] loop
    execute format('revoke all on function public.%s from public, anon', n);
    execute format('grant execute on function public.%s to authenticated', n);
  end loop;
end $$;
