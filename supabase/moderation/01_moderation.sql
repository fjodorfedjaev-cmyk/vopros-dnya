-- Миграция moderation_01: жалобы, блокировки, модерация (шаг 2 плана, 30.11.2026).
-- Экономику не трогает: монеты, серии, карточки, сделки — как были. Все правила — в базе (RLS и функции).
--
-- ЕДИНАЯ ПРОВЕРКА ВИДИМОСТИ:
--   is_blocked(a, b) — заблокированы ли эти двое (в любую сторону). Служебная, с сайта не вызвать.
--   can_see(автор)   — может ли вошедший видеть этого человека. Её используют правила таблиц и функции.
--   Друзья и компании позже добавляются ВНУТРЬ can_see (and …) — все места уже вызывают её.

-- ===== 1. Модераторы =====
create table if not exists public.moderators (
  user_id uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.moderators enable row level security;
revoke all on public.moderators from anon, authenticated;
insert into public.moderators (user_id) select a.user_id from public.admins a on conflict do nothing;

create or replace function public.is_moderator()
 returns boolean language sql stable security definer set search_path to ''
as $$ select exists (select 1 from public.moderators m where m.user_id = auth.uid()) $$;
revoke all on function public.is_moderator() from public, anon;
grant execute on function public.is_moderator() to authenticated;

-- ===== 2. Блокировки =====
create table if not exists public.user_blocks (
  blocker uuid not null references auth.users(id) on delete cascade,
  blocked uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker, blocked),
  check (blocker <> blocked)
);
create index if not exists user_blocks_blocked on public.user_blocks (blocked, blocker);
alter table public.user_blocks enable row level security;
revoke all on public.user_blocks from anon, authenticated;

create or replace function public.is_blocked(a uuid, b uuid)
 returns boolean language sql stable security definer set search_path to ''
as $$
  select a is not null and b is not null and a <> b
     and exists (select 1 from public.user_blocks x
                  where (x.blocker = a and x.blocked = b) or (x.blocker = b and x.blocked = a))
$$;
revoke all on function public.is_blocked(uuid, uuid) from public, anon, authenticated;

create or replace function public.can_see(p_author uuid)
 returns boolean language sql stable security definer set search_path to ''
as $$
  -- Сейчас — только блокировки. Друзья/компании: добавить сюда «and …».
  select p_author is null or p_author = auth.uid() or not public.is_blocked(auth.uid(), p_author)
$$;
revoke all on function public.can_see(uuid) from public, anon;
grant execute on function public.can_see(uuid) to authenticated;

-- ===== 3. Ограничение аккаунта =====
create table if not exists public.user_restrictions (
  user_id uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  created_by uuid,
  note text
);
alter table public.user_restrictions enable row level security;
revoke all on public.user_restrictions from anon, authenticated;

create or replace function public.user_is_restricted(p_user uuid)
 returns boolean language sql stable security definer set search_path to ''
as $$ select exists (select 1 from public.user_restrictions r where r.user_id = p_user) $$;
revoke all on function public.user_is_restricted(uuid) from public, anon, authenticated;

-- Только про себя (чужой статус узнать нельзя).
create or replace function public.is_restricted()
 returns boolean language sql stable security definer set search_path to ''
as $$ select public.user_is_restricted(auth.uid()) $$;
revoke all on function public.is_restricted() from public, anon;
grant execute on function public.is_restricted() to authenticated;

-- ===== 4. Скрытые ответы и комментарии =====
-- Колонки сайт менять не может (их нет в правах на колонки), только функции модератора и триггер.
alter table public.answers add column if not exists hidden_at timestamptz, add column if not exists hidden_reason text;
alter table public.comments add column if not exists hidden_at timestamptz, add column if not exists hidden_reason text;

-- Ограниченный пишет ответ (серия и монеты идут как обычно), но ответ сразу скрыт ото всех, кроме него и модератора.
create or replace function public.answers_restricted_hide()
 returns trigger language plpgsql security definer set search_path to ''
as $$
begin
  if new.user_id = auth.uid() and public.user_is_restricted(new.user_id) then
    new.hidden_at := coalesce(new.hidden_at, now());
    new.hidden_reason := coalesce(new.hidden_reason, 'restricted');
  end if;
  return new;
end $$;
drop trigger if exists answers_restricted_hide on public.answers;
create trigger answers_restricted_hide before insert or update on public.answers
  for each row execute function public.answers_restricted_hide();

-- ===== 5. Правила таблиц (RLS) =====
drop policy if exists "read answers" on public.answers;
create policy "read answers" on public.answers for select to authenticated using (
  public.is_member() and (
    user_id = auth.uid()
    or ((day < public.today_tallinn() or public.has_answered_kind(day, kind)) and hidden_at is null and public.can_see(user_id))
  ));

drop policy if exists "read comments" on public.comments;
create policy "read comments" on public.comments for select to authenticated using (
  public.is_member()
  and (user_id = auth.uid() or (hidden_at is null and public.can_see(user_id)))
  and exists (select 1 from public.answers a where a.id = comments.answer_id));

drop policy if exists "add own comment" on public.comments;
create policy "add own comment" on public.comments for insert to authenticated with check (
  public.is_member() and user_id = auth.uid() and not public.is_restricted()
  and exists (select 1 from public.answers a where a.id = comments.answer_id));

drop policy if exists "read reactions" on public.reactions;
create policy "read reactions" on public.reactions for select to authenticated using (
  public.is_member() and public.can_see(user_id)
  and exists (select 1 from public.answers a where a.id = reactions.answer_id));

drop policy if exists "read comment reactions" on public.comment_reactions;
create policy "read comment reactions" on public.comment_reactions for select to authenticated using (
  public.is_member() and public.can_see(user_id)
  and exists (select 1 from public.comments c where c.id = comment_reactions.comment_id));

drop policy if exists "members read profiles" on public.profiles;
create policy "members read profiles" on public.profiles for select to authenticated using (
  public.is_member() and public.can_see(id));

drop policy if exists "update own profile" on public.profiles;
create policy "update own profile" on public.profiles for update to authenticated
  using (id = auth.uid() and not public.is_restricted())
  with check (id = auth.uid() and not public.is_restricted());

-- ===== 6. Списки людей: «Уже ответили», рейтинги, уведомления о комнатах =====
create or replace function public.who_answered(p_day date, p_kind text default 'question'::text)
 returns table(user_id uuid, display_name text, color text, avatar text)
 language sql stable security definer set search_path to 'public'
as $function$
  select a.user_id, p.display_name, p.color, p.avatar
  from public.answers a
  join public.profiles p on p.id = a.user_id
  where a.day = p_day and a.kind = coalesce(p_kind, 'question') and public.is_member() and public.can_see(a.user_id)
  order by a.created_at
$function$;

create or replace function public.game_leaderboard(p_period text default 'week'::text)
 returns table(rank bigint, user_id uuid, display_name text, color text, avatar text, best integer, perfects integer)
 language sql stable security definer set search_path to 'public'
as $function$
  with best as (
    select distinct on (g.user_id) g.user_id, g.score, g.perfects, g.finished_at
    from public.game_sessions g
    where g.game = 'sector' and g.valid
      and (coalesce(p_period, 'week') = 'all' or g.finished_at >= public.game_week_start())
    order by g.user_id, g.score desc, g.finished_at asc
  )
  select rank() over (order by b.score desc), b.user_id, p.display_name, p.color, p.avatar, b.score, b.perfects
  from best b join public.profiles p on p.id = b.user_id
  where public.is_member() and public.can_see(b.user_id)
  order by b.score desc, b.finished_at asc
$function$;

create or replace function public.zz_leaderboard(p_period text default 'week'::text)
 returns table(rank bigint, user_id uuid, display_name text, color text, avatar text, best integer, coins integer)
 language sql stable security definer set search_path to ''
as $function$
  with best as (
    select distinct on (z.user_id) z.user_id, z.score, z.coins, z.finished_at
    from public.zigzag_sessions z
    where z.valid
      and (coalesce(p_period, 'week') = 'all' or z.finished_at >= public.game_week_start())
    order by z.user_id, z.score desc, z.finished_at asc
  )
  select rank() over (order by b.score desc), b.user_id, p.display_name, p.color, p.avatar, b.score, coalesce(b.coins, 0)
  from best b join public.profiles p on p.id = b.user_id
  where public.is_member() and public.can_see(b.user_id)
  order by b.score desc, b.finished_at asc
$function$;

-- Уведомление «Новая комната в Секторе» не уходит тем, кто заблокирован с создателем.
create or replace function public.push_room_targets(p_id bigint)
 returns table(user_id uuid)
 language sql stable security definer set search_path to ''
as $function$
  select distinct ps.user_id from public.push_subscriptions ps
  join public.sector_duels x on x.id = p_id
  where ps.active and ps.user_id <> x.p1 and x.status = 'open' and not public.is_blocked(ps.user_id, x.p1)
$function$;

-- ===== 7. Игры: обёртки с проверкой (сами игры не меняются) =====
-- Старые функции переименованы в *_core и закрыты для сайта; под старыми именами — обёртки:
-- проверка (ограничение / блокировка) → вызов *_core. Сайт вызывает те же имена с теми же параметрами.
do $$
declare n text;
begin
  foreach n in array array[
    'duel_create(uuid,integer)', 'duel_join(bigint)', 'duel_respond(bigint,boolean)', 'duel_list()',
    'durak_create(integer,boolean)', 'durak_join(bigint)', 'durak_list()', 'durak_rematch(bigint)', 'durak_view(bigint)',
    'bluff_create(integer,integer,integer,boolean,integer)', 'bluff_join(bigint)', 'bluff_list()', 'bluff_rematch(bigint)', 'bluff_view(bigint)',
    'poker_create(integer,numeric,boolean)', 'poker_sit(bigint,numeric)', 'poker_list()', 'poker_view(bigint)',
    'member_profile(uuid)', 'suggest_question(text,text,jsonb,boolean)'] loop
    if to_regprocedure('public.' || replace(n, '(', '_core(')) is null then
      execute format('alter function public.%s rename to %I', n, split_part(n, '(', 1) || '_core');
    end if;
    execute format('revoke all on function public.%s from public, anon, authenticated', replace(n, '(', '_core('));
  end loop;
end $$;

-- Есть ли в комнате (столе) заблокированный со мной человек.
--   join    — среди тех, кто сейчас в комнате;
--   rematch — среди всех людей прошлой партии («Ещё раз» вместе — нельзя);
--   view    — если я сам не игрок этой комнаты (идущая общая игра доигрывается).
create or replace function public.room_blocked(p_kind text, p_id bigint, p_mode text)
 returns boolean language plpgsql stable security definer set search_path to ''
as $$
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
  elsif p_kind = 'poker' then
    if p_mode = 'view' and exists (select 1 from public.poker_seats x where x.table_id = p_id and x.user_id = me and x.left_at is null) then return false; end if;
    return exists (select 1 from public.poker_seats x where x.table_id = p_id and x.bot_name is null and x.left_at is null
                    and x.user_id <> me and public.is_blocked(me, x.user_id));
  end if;
  return false;
end $$;
revoke all on function public.room_blocked(text, bigint, text) from public, anon, authenticated;

-- Список комнат без тех, где сидит заблокированный (свои — остаются: общая игра доигрывается, история — как была).
create or replace function public.rooms_visible(p_list jsonb)
 returns jsonb language sql stable security definer set search_path to ''
as $$
  select coalesce(jsonb_agg(e order by ord), '[]'::jsonb)
  from jsonb_array_elements(coalesce(p_list, '[]'::jsonb)) with ordinality t(e, ord)
  where coalesce((e->>'mine')::boolean, false)
     or not exists (select 1 from jsonb_array_elements(coalesce(e->'players', '[]'::jsonb)) p
                     where p->>'id' is not null and public.is_blocked(auth.uid(), (p->>'id')::uuid))
$$;
revoke all on function public.rooms_visible(jsonb) from public, anon, authenticated;

create or replace function public.duel_create(p_opponent uuid, p_stake integer) returns bigint
 language plpgsql security definer set search_path to '' as $$
begin
  if public.is_restricted() then raise exception 'restricted'; end if;
  if p_opponent is not null and public.is_blocked(auth.uid(), p_opponent) then raise exception 'user_unavailable'; end if;
  return public.duel_create_core(p_opponent, p_stake);
end $$;

create or replace function public.duel_join(p_id bigint) returns void
 language plpgsql security definer set search_path to '' as $$
begin
  if exists (select 1 from public.sector_duels d where d.id = p_id and public.is_blocked(auth.uid(), d.p1)) then raise exception 'room_unavailable'; end if;
  perform public.duel_join_core(p_id);
end $$;

create or replace function public.duel_respond(p_id bigint, p_accept boolean) returns void
 language plpgsql security definer set search_path to '' as $$
begin
  if p_accept and exists (select 1 from public.sector_duels d where d.id = p_id and public.is_blocked(auth.uid(), d.p1)) then raise exception 'room_unavailable'; end if;
  perform public.duel_respond_core(p_id, p_accept);
end $$;

create or replace function public.duel_list()
 returns table(id bigint, status text, stake integer, i_am_p1 boolean, opp_id uuid, opp_name text, opp_color text, opp_avatar text,
               my_ready boolean, my_score integer, opp_score integer, outcome text, created_at timestamp with time zone, room boolean, joinable boolean)
 language plpgsql security definer set search_path to '' as $$
begin
  return query select d.* from public.duel_list_core() d
    where d.status in ('playing', 'finished') or d.opp_id is null or not public.is_blocked(auth.uid(), d.opp_id);
end $$;

create or replace function public.durak_create(p_stake integer, p_test boolean default false) returns bigint
 language plpgsql security definer set search_path to '' as $$
begin
  if public.is_restricted() then raise exception 'restricted'; end if;
  return public.durak_create_core(p_stake, p_test);
end $$;

create or replace function public.durak_join(p_room bigint) returns void
 language plpgsql security definer set search_path to '' as $$
begin
  if public.room_blocked('durak', p_room, 'join') then raise exception 'room_unavailable'; end if;
  perform public.durak_join_core(p_room);
end $$;

create or replace function public.durak_rematch(p_room bigint) returns bigint
 language plpgsql security definer set search_path to '' as $$
begin
  if public.room_blocked('durak', p_room, 'rematch') then raise exception 'room_unavailable'; end if;
  return public.durak_rematch_core(p_room);
end $$;

create or replace function public.durak_view(p_room bigint) returns jsonb
 language plpgsql security definer set search_path to '' as $$
begin
  if public.room_blocked('durak', p_room, 'view') then raise exception 'room_unavailable'; end if;
  return public.durak_view_core(p_room);
end $$;

create or replace function public.durak_list() returns jsonb
 language plpgsql security definer set search_path to '' as $$
begin
  return public.rooms_visible(public.durak_list_core());
end $$;

create or replace function public.bluff_create(p_stake integer, p_low integer, p_jokers integer, p_test boolean default false, p_high integer default 14) returns bigint
 language plpgsql security definer set search_path to '' as $$
begin
  if public.is_restricted() then raise exception 'restricted'; end if;
  return public.bluff_create_core(p_stake, p_low, p_jokers, p_test, p_high);
end $$;

create or replace function public.bluff_join(p_room bigint) returns void
 language plpgsql security definer set search_path to '' as $$
begin
  if public.room_blocked('bluff', p_room, 'join') then raise exception 'room_unavailable'; end if;
  perform public.bluff_join_core(p_room);
end $$;

create or replace function public.bluff_rematch(p_room bigint) returns bigint
 language plpgsql security definer set search_path to '' as $$
begin
  if public.room_blocked('bluff', p_room, 'rematch') then raise exception 'room_unavailable'; end if;
  return public.bluff_rematch_core(p_room);
end $$;

create or replace function public.bluff_view(p_room bigint) returns jsonb
 language plpgsql security definer set search_path to '' as $$
begin
  if public.room_blocked('bluff', p_room, 'view') then raise exception 'room_unavailable'; end if;
  return public.bluff_view_core(p_room);
end $$;

create or replace function public.bluff_list() returns jsonb
 language plpgsql security definer set search_path to '' as $$
begin
  return public.rooms_visible(public.bluff_list_core());
end $$;

create or replace function public.poker_create(p_level integer, p_buyin numeric, p_test boolean default false) returns bigint
 language plpgsql security definer set search_path to '' as $$
begin
  if public.is_restricted() then raise exception 'restricted'; end if;
  return public.poker_create_core(p_level, p_buyin, p_test);
end $$;

create or replace function public.poker_sit(p_table bigint, p_buyin numeric) returns void
 language plpgsql security definer set search_path to '' as $$
begin
  if public.room_blocked('poker', p_table, 'join') then raise exception 'room_unavailable'; end if;
  perform public.poker_sit_core(p_table, p_buyin);
end $$;

create or replace function public.poker_view(p_table bigint) returns jsonb
 language plpgsql security definer set search_path to '' as $$
begin
  if public.room_blocked('poker', p_table, 'view') then raise exception 'room_unavailable'; end if;
  return public.poker_view_core(p_table);
end $$;

create or replace function public.poker_list() returns jsonb
 language plpgsql security definer set search_path to '' as $$
declare v jsonb;
begin
  v := public.poker_list_core();
  return jsonb_set(v, '{tables}', public.rooms_visible(v->'tables'));
end $$;

create or replace function public.member_profile(p_user uuid) returns jsonb
 language plpgsql stable security definer set search_path to '' as $$
begin
  if public.is_blocked(auth.uid(), p_user) then return null; end if;
  return public.member_profile_core(p_user)
      || jsonb_build_object('deleted', exists (select 1 from public.profiles x where x.id = p_user and x.deleted_at is not null));
end $$;

create or replace function public.suggest_question(p_kind text, p_text text, p_options jsonb default null::jsonb, p_show_author boolean default false)
 returns table(s_id bigint, s_balance numeric)
 language plpgsql security definer set search_path to '' as $$
begin
  if public.is_restricted() then raise exception 'restricted'; end if;
  return query select * from public.suggest_question_core(p_kind, p_text, p_options, p_show_author);
end $$;

do $$
declare n text;
begin
  foreach n in array array[
    'duel_create(uuid,integer)', 'duel_join(bigint)', 'duel_respond(bigint,boolean)', 'duel_list()',
    'durak_create(integer,boolean)', 'durak_join(bigint)', 'durak_list()', 'durak_rematch(bigint)', 'durak_view(bigint)',
    'bluff_create(integer,integer,integer,boolean,integer)', 'bluff_join(bigint)', 'bluff_list()', 'bluff_rematch(bigint)', 'bluff_view(bigint)',
    'poker_create(integer,numeric,boolean)', 'poker_sit(bigint,numeric)', 'poker_list()', 'poker_view(bigint)',
    'member_profile(uuid)', 'suggest_question(text,text,jsonb,boolean)'] loop
    execute format('revoke all on function public.%s from public, anon', n);
    execute format('grant execute on function public.%s to authenticated', n);
  end loop;
end $$;

-- ===== 8. Блокировать / разблокировать =====
create or replace function public.block_user(p_user uuid) returns void
 language plpgsql security definer set search_path to '' as $$
declare me uuid := auth.uid(); d record;
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  if p_user is null or p_user = me then raise exception 'block_self'; end if;
  if not exists (select 1 from public.profiles p where p.id = p_user and p.deleted_at is null) then raise exception 'block_unavailable'; end if;
  insert into public.user_blocks (blocker, blocked) values (me, p_user) on conflict do nothing;
  -- Вызовы на дуэль между ними, которые ещё не начались, отменяются — ставки возвращаются.
  -- Идущая дуэль и идущие партии доигрываются как обычно.
  for d in select * from public.sector_duels x
            where x.status in ('invited', 'accepted') and ((x.p1 = me and x.p2 = p_user) or (x.p1 = p_user and x.p2 = me))
            for update loop
    update public.sector_duels x set status = 'cancelled' where x.id = d.id;
    insert into public.points_ledger (user_id, amount, reason, ref) values (d.p1, d.stake, 'duel', 'duel:' || d.id || ':back1')
    on conflict do nothing;
    if d.status = 'accepted' then
      insert into public.points_ledger (user_id, amount, reason, ref) values (d.p2, d.stake, 'duel', 'duel:' || d.id || ':back2')
      on conflict do nothing;
    end if;
  end loop;
end $$;

create or replace function public.unblock_user(p_user uuid) returns void
 language plpgsql security definer set search_path to '' as $$
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  delete from public.user_blocks b where b.blocker = auth.uid() and b.blocked = p_user;
end $$;

-- Кого заблокировал я (кто заблокировал меня — не видно).
create or replace function public.my_blocks()
 returns table(user_id uuid, name text, color text, avatar text, created_at timestamptz)
 language sql stable security definer set search_path to '' as $$
  select b.blocked, p.display_name, p.color, p.avatar, b.created_at
    from public.user_blocks b left join public.profiles p on p.id = b.blocked
   where b.blocker = auth.uid() and public.is_member()
   order by b.created_at desc
$$;

-- ===== 9. Жалобы =====
create table if not exists public.reports (
  id bigserial primary key,
  reporter uuid not null references auth.users(id) on delete cascade,
  target_kind text not null check (target_kind in ('answer', 'comment', 'profile')),
  target_id text not null,
  target_user uuid references auth.users(id) on delete set null,
  reason text not null check (reason in ('spam', 'abuse', 'nsfw', 'personal', 'other')),
  note text check (note is null or char_length(note) <= 300),
  snapshot jsonb not null default '{}'::jsonb,
  status text not null default 'open' check (status in ('open', 'dismissed', 'actioned')),
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by uuid,
  unique (reporter, target_kind, target_id)
);
create index if not exists reports_status on public.reports (status, created_at desc);
create index if not exists reports_target on public.reports (target_kind, target_id);
create index if not exists reports_reporter on public.reports (reporter, created_at desc);
alter table public.reports enable row level security;
revoke all on public.reports from anon, authenticated;
revoke all on sequence public.reports_id_seq from anon, authenticated;

-- Не больше 10 жалоб за сутки от одного человека.
create or replace function public.report_content(p_kind text, p_target text, p_reason text, p_note text default null)
 returns text language plpgsql security definer set search_path to '' as $$
declare
  me uuid := auth.uid(); v_note text := nullif(trim(coalesce(p_note, '')), '');
  v_user uuid; v_snap jsonb; a record; c record; p record; n integer;
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  if p_reason is null or p_reason not in ('spam', 'abuse', 'nsfw', 'personal', 'other') then raise exception 'report_bad_reason'; end if;
  if v_note is not null and char_length(v_note) > 300 then raise exception 'report_note_long'; end if;
  perform pg_advisory_xact_lock(hashtext('report:' || me::text));
  select count(*) into n from public.reports r where r.reporter = me and r.created_at > now() - interval '24 hours';
  if n >= 10 then raise exception 'report_limit'; end if;

  if p_kind = 'answer' then
    begin select * into a from public.answers x where x.id = p_target::bigint; exception when others then raise exception 'report_not_found'; end;
    if a.id is null then raise exception 'report_not_found'; end if;
    if a.user_id = me then raise exception 'report_self'; end if;
    if a.hidden_at is not null or not public.can_see(a.user_id)
       or not (a.day < public.today_tallinn() or public.has_answered_kind(a.day, a.kind)) then raise exception 'report_not_found'; end if;
    v_user := a.user_id;
    v_snap := jsonb_build_object('body', a.body, 'day', a.day, 'kind', a.kind,
                                 'author_name', (select x.display_name from public.profiles x where x.id = a.user_id));
  elsif p_kind = 'comment' then
    begin select * into c from public.comments x where x.id = p_target::bigint; exception when others then raise exception 'report_not_found'; end;
    if c.id is null then raise exception 'report_not_found'; end if;
    if c.user_id = me then raise exception 'report_self'; end if;
    select * into a from public.answers x where x.id = c.answer_id;
    if c.hidden_at is not null or not public.can_see(c.user_id) or a.id is null
       or not (a.user_id = me or (a.hidden_at is null and public.can_see(a.user_id)
               and (a.day < public.today_tallinn() or public.has_answered_kind(a.day, a.kind)))) then raise exception 'report_not_found'; end if;
    v_user := c.user_id;
    v_snap := jsonb_build_object('body', c.body, 'answer_id', c.answer_id, 'answer_body', a.body,
                                 'author_name', (select x.display_name from public.profiles x where x.id = c.user_id));
  elsif p_kind = 'profile' then
    begin select * into p from public.profiles x where x.id = p_target::uuid; exception when others then raise exception 'report_not_found'; end;
    if p.id is null then raise exception 'report_not_found'; end if;
    if p.id = me then raise exception 'report_self'; end if;
    if p.deleted_at is not null then raise exception 'report_deleted'; end if;
    if not public.can_see(p.id) then raise exception 'report_not_found'; end if;
    v_user := p.id;
    v_snap := jsonb_build_object('name', p.display_name, 'avatar', p.avatar, 'color', p.color);
  else
    raise exception 'report_bad_kind';
  end if;

  insert into public.reports (reporter, target_kind, target_id, target_user, reason, note, snapshot)
  values (me, p_kind, p_target, v_user, p_reason, v_note, v_snap)
  on conflict (reporter, target_kind, target_id) do nothing;
  if not found then raise exception 'report_duplicate'; end if;
  return 'ok';
end $$;

-- ===== 10. Предупреждения =====
create table if not exists public.user_warnings (
  id bigserial primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  message text not null check (char_length(message) between 1 and 500),
  report_id bigint,
  created_by uuid,
  created_at timestamptz not null default now(),
  seen_at timestamptz
);
create index if not exists user_warnings_user on public.user_warnings (user_id) where seen_at is null;
alter table public.user_warnings enable row level security;
revoke all on public.user_warnings from anon, authenticated;
revoke all on sequence public.user_warnings_id_seq from anon, authenticated;

create or replace function public.my_warnings()
 returns table(id bigint, message text, created_at timestamptz)
 language sql stable security definer set search_path to '' as $$
  select w.id, w.message, w.created_at from public.user_warnings w
   where w.user_id = auth.uid() and w.seen_at is null order by w.created_at
$$;

create or replace function public.warning_seen(p_id bigint) returns void
 language sql security definer set search_path to '' as $$
  update public.user_warnings w set seen_at = now() where w.id = p_id and w.user_id = auth.uid() and w.seen_at is null
$$;

-- Что показать на сайте: я модератор? мой аккаунт ограничен?
create or replace function public.my_moderation()
 returns jsonb language sql stable security definer set search_path to '' as $$
  select jsonb_build_object('moderator', public.is_moderator(), 'restricted', public.is_restricted())
$$;

-- ===== 11. Журнал решений (нельзя править и удалять) =====
create table if not exists public.moderation_log (
  id bigserial primary key,
  moderator uuid not null,
  action text not null check (action in ('dismiss', 'hide', 'unhide', 'warn', 'restrict', 'unrestrict')),
  report_id bigint,
  target_user uuid,
  target_kind text,
  target_id text,
  note text check (note is null or char_length(note) <= 500),
  created_at timestamptz not null default now()
);
alter table public.moderation_log enable row level security;
revoke all on public.moderation_log from anon, authenticated;
revoke all on sequence public.moderation_log_id_seq from anon, authenticated;

create or replace function public.moderation_log_readonly() returns trigger
 language plpgsql set search_path to '' as $$ begin raise exception 'log_readonly'; end $$;
drop trigger if exists moderation_log_readonly on public.moderation_log;
create trigger moderation_log_readonly before update or delete on public.moderation_log
  for each row execute function public.moderation_log_readonly();
drop trigger if exists moderation_log_no_truncate on public.moderation_log;
create trigger moderation_log_no_truncate before truncate on public.moderation_log
  for each statement execute function public.moderation_log_readonly();

-- ===== 12. Страница модератора =====
create or replace function public.mod_reports(p_status text default 'open')
 returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare v jsonb;
begin
  if not public.is_moderator() then raise exception 'not_moderator'; end if;
  select coalesce(jsonb_agg(row_to_json(t)::jsonb order by t.created_at desc), '[]'::jsonb) into v from (
    select r.id, r.created_at, r.status, r.reason, r.note, r.target_kind, r.target_id, r.target_user, r.snapshot,
           r.reporter, (select p.display_name from public.profiles p where p.id = r.reporter) as reporter_name,
           tp.display_name as target_name, tp.avatar as target_avatar, tp.color as target_color,
           tp.deleted_at is not null as target_deleted,
           public.user_is_restricted(r.target_user) as target_restricted,
           case r.target_kind
             when 'answer' then (select jsonb_build_object('body', x.body, 'hidden', x.hidden_at is not null, 'hidden_reason', x.hidden_reason, 'day', x.day, 'kind', x.kind)
                                   from public.answers x where x.id::text = r.target_id)
             when 'comment' then (select jsonb_build_object('body', x.body, 'hidden', x.hidden_at is not null, 'hidden_reason', x.hidden_reason)
                                    from public.comments x where x.id::text = r.target_id)
             else jsonb_build_object('name', tp.display_name, 'avatar', tp.avatar)
           end as current,
           (select count(*) from public.reports o where o.target_kind = r.target_kind and o.target_id = r.target_id) as reports_on_target,
           r.resolved_at, (select p.display_name from public.profiles p where p.id = r.resolved_by) as resolved_by_name,
           (select jsonb_build_object('action', l.action, 'note', l.note, 'at', l.created_at)
              from public.moderation_log l where l.report_id = r.id order by l.id desc limit 1) as decision
      from public.reports r left join public.profiles tp on tp.id = r.target_user
     where (coalesce(p_status, 'open') = 'open' and r.status = 'open')
        or (p_status = 'closed' and r.status <> 'open')
     order by r.created_at desc
     limit 100
  ) t;
  return v;
end $$;

create or replace function public.mod_decide(p_report bigint, p_action text, p_note text default null, p_message text default null)
 returns text language plpgsql security definer set search_path to '' as $$
declare me uuid := auth.uid(); r public.reports%rowtype; v_note text := left(nullif(trim(coalesce(p_note, '')), ''), 500);
begin
  if not public.is_moderator() then raise exception 'not_moderator'; end if;
  if p_action is null or p_action not in ('dismiss', 'hide', 'warn', 'restrict') then raise exception 'bad_action'; end if;
  select * into r from public.reports x where x.id = p_report for update;
  if not found then raise exception 'report_not_found'; end if;
  if p_action in ('warn', 'restrict') then
    if r.target_user is null then raise exception 'user_deleted'; end if;
    if r.target_user = me then raise exception 'mod_self'; end if;
    if exists (select 1 from public.profiles p where p.id = r.target_user and p.deleted_at is not null) then raise exception 'user_deleted'; end if;
  end if;

  if p_action = 'hide' then
    if r.target_kind = 'answer' then
      update public.answers x set hidden_at = coalesce(x.hidden_at, now()), hidden_reason = 'moderator' where x.id::text = r.target_id;
    elsif r.target_kind = 'comment' then
      update public.comments x set hidden_at = coalesce(x.hidden_at, now()), hidden_reason = 'moderator' where x.id::text = r.target_id;
    else
      raise exception 'bad_action';
    end if;
  elsif p_action = 'warn' then
    insert into public.user_warnings (user_id, message, report_id, created_by)
    values (r.target_user, coalesce(left(nullif(trim(coalesce(p_message, '')), ''), 500),
                                    'Твой ответ или комментарий нарушает правила. Пожалуйста, будь аккуратнее.'), r.id, me);
  elsif p_action = 'restrict' then
    insert into public.user_restrictions (user_id, created_by, note) values (r.target_user, me, v_note)
    on conflict (user_id) do nothing;
  end if;

  update public.reports x set status = case when p_action = 'dismiss' then 'dismissed' else 'actioned' end,
         resolved_at = now(), resolved_by = me
   where x.id = r.id
      or (p_action = 'hide' and x.status = 'open' and x.target_kind = r.target_kind and x.target_id = r.target_id);
  insert into public.moderation_log (moderator, action, report_id, target_user, target_kind, target_id, note)
  values (me, p_action, r.id, r.target_user, r.target_kind, r.target_id, v_note);
  return 'ok';
end $$;

create or replace function public.mod_unhide(p_kind text, p_id text, p_note text default null)
 returns text language plpgsql security definer set search_path to '' as $$
declare v_user uuid;
begin
  if not public.is_moderator() then raise exception 'not_moderator'; end if;
  if p_kind = 'answer' then
    update public.answers x set hidden_at = null, hidden_reason = null where x.id::text = p_id returning x.user_id into v_user;
  elsif p_kind = 'comment' then
    update public.comments x set hidden_at = null, hidden_reason = null where x.id::text = p_id returning x.user_id into v_user;
  else raise exception 'bad_action'; end if;
  if not found then raise exception 'report_not_found'; end if;
  insert into public.moderation_log (moderator, action, target_user, target_kind, target_id, note)
  values (auth.uid(), 'unhide', v_user, p_kind, p_id, left(nullif(trim(coalesce(p_note, '')), ''), 500));
  return 'ok';
end $$;

create or replace function public.mod_unrestrict(p_user uuid, p_note text default null)
 returns text language plpgsql security definer set search_path to '' as $$
begin
  if not public.is_moderator() then raise exception 'not_moderator'; end if;
  delete from public.user_restrictions r where r.user_id = p_user;
  if not found then raise exception 'not_restricted'; end if;
  insert into public.moderation_log (moderator, action, target_user, target_kind, target_id, note)
  values (auth.uid(), 'unrestrict', p_user, 'profile', p_user::text, left(nullif(trim(coalesce(p_note, '')), ''), 500));
  return 'ok';
end $$;

create or replace function public.mod_restricted()
 returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare v jsonb;
begin
  if not public.is_moderator() then raise exception 'not_moderator'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('user_id', r.user_id, 'name', p.display_name, 'avatar', p.avatar, 'color', p.color,
                                               'since', r.created_at, 'note', r.note) order by r.created_at desc), '[]'::jsonb)
    into v from public.user_restrictions r left join public.profiles p on p.id = r.user_id;
  return v;
end $$;

create or replace function public.mod_log(p_limit integer default 100)
 returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare v jsonb;
begin
  if not public.is_moderator() then raise exception 'not_moderator'; end if;
  select coalesce(jsonb_agg(row_to_json(t)::jsonb order by t.id desc), '[]'::jsonb) into v from (
    select l.id, l.created_at, l.action, l.note, l.report_id, l.target_kind, l.target_id, l.target_user,
           (select p.display_name from public.profiles p where p.id = l.moderator) as moderator_name,
           (select p.display_name from public.profiles p where p.id = l.target_user) as target_name
      from public.moderation_log l order by l.id desc limit greatest(1, least(coalesce(p_limit, 100), 500))
  ) t;
  return v;
end $$;

-- ===== 13. Права на новые функции =====
do $$
declare n text;
begin
  foreach n in array array['block_user(uuid)', 'unblock_user(uuid)', 'my_blocks()', 'report_content(text,text,text,text)',
    'my_warnings()', 'warning_seen(bigint)', 'my_moderation()', 'mod_reports(text)', 'mod_decide(bigint,text,text,text)',
    'mod_unhide(text,text,text)', 'mod_unrestrict(uuid,text)', 'mod_restricted()', 'mod_log(integer)'] loop
    execute format('revoke all on function public.%s from public, anon', n);
    execute format('grant execute on function public.%s to authenticated', n);
  end loop;
end $$;
revoke all on function public.answers_restricted_hide() from public, anon, authenticated;
revoke all on function public.moderation_log_readonly() from public, anon, authenticated;
