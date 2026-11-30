-- Миграция friends_01: друзья, номер #, видимость ответов, лента «Другие ответы» (шаг 3, этап 1; 30.11.2026).
-- Экономику не трогает: монеты, серии, карточки — как были. Старые строки не перезаписываются
-- (новые колонки добавляются со значением по умолчанию; номер # — новая колонка профиля).
--
-- ВИДИМОСТЬ ОТВЕТА (answers.visibility):
--   all      — все участники;
--   friends  — друзья автора;
--   private  — только автор (и модератор — только через страницу жалоб);
--   legacy   — ответы, написанные до этого обновления: их видят аккаунты, вступившие до legacy_cutoff (app_settings).
--              Выбрать legacy для нового ответа нельзя. На этапе 2 эти аккаунты станут первой компанией.
--   (этап 2: company — участники компании; дописать в can_see_answer и в check).
-- ЕДИНАЯ ПРОВЕРКА: can_see_answer(автор, видимость) поверх can_see (блокировки). Профили — profile_visible.

-- ===== 1. Настройки и дата раздела «старые / новые» =====
create table if not exists public.app_settings (key text primary key, value text not null, updated_at timestamptz not null default now());
alter table public.app_settings enable row level security;
revoke all on public.app_settings from anon, authenticated;
insert into public.app_settings (key, value) values ('legacy_cutoff', now()::text) on conflict (key) do nothing;

create or replace function public.legacy_cutoff()
 returns timestamptz language sql stable security definer set search_path to ''
as $$ select value::timestamptz from public.app_settings where key = 'legacy_cutoff' $$;
revoke all on function public.legacy_cutoff() from public, anon, authenticated;

-- Аккаунт вступил до обновления (видит старые ответы). Этап 2: «первая компания».
create or replace function public.is_legacy(p_user uuid)
 returns boolean language sql stable security definer set search_path to ''
as $$ select exists (select 1 from public.profiles p where p.id = p_user and p.created_at < public.legacy_cutoff()) $$;
revoke all on function public.is_legacy(uuid) from public, anon, authenticated;

-- ===== 2. Номер # и настройки видимости в профиле =====
create or replace function public.gen_member_tag()
 returns integer language plpgsql volatile security definer set search_path to ''
as $$
declare t integer;
begin
  loop
    t := 100000 + floor(random() * 900000)::integer;   -- случайный, не по порядку: всех не перебрать
    exit when not exists (select 1 from public.profiles p where p.tag = t);
  end loop;
  return t;
end $$;
revoke all on function public.gen_member_tag() from public, anon, authenticated;

alter table public.profiles add column if not exists tag integer;
alter table public.profiles add column if not exists answer_visibility text not null default 'all';
alter table public.profiles add column if not exists visibility_chosen boolean not null default false;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'profiles_answer_visibility_check') then
    alter table public.profiles add constraint profiles_answer_visibility_check check (answer_visibility in ('all', 'friends', 'private'));
  end if;
end $$;
update public.profiles set tag = public.gen_member_tag() where tag is null;
create unique index if not exists profiles_tag_key on public.profiles (tag);
alter table public.profiles alter column tag set not null;

create or replace function public.profiles_set_tag()
 returns trigger language plpgsql security definer set search_path to ''
as $$ begin if new.tag is null then new.tag := public.gen_member_tag(); end if; return new; end $$;
drop trigger if exists profiles_set_tag on public.profiles;
create trigger profiles_set_tag before insert on public.profiles for each row execute function public.profiles_set_tag();
revoke all on function public.profiles_set_tag() from public, anon, authenticated;

-- ===== 3. Видимость ответа =====
-- Старые ответы получают legacy через значение по умолчанию (строки не перезаписываются, триггеры не срабатывают).
alter table public.answers add column if not exists visibility text not null default 'legacy';
alter table public.answers alter column visibility drop default;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'answers_visibility_check') then
    alter table public.answers add constraint answers_visibility_check check (visibility in ('all', 'friends', 'private', 'legacy'));
  end if;
end $$;
create index if not exists answers_day_kind on public.answers (day, kind, created_at desc);

-- Новый ответ без видимости — по настройке автора; legacy для нового ответа выбрать нельзя.
create or replace function public.answers_visibility_guard()
 returns trigger language plpgsql security definer set search_path to ''
as $$
begin
  if tg_op = 'INSERT' then
    if new.visibility is null then
      new.visibility := coalesce((select p.answer_visibility from public.profiles p where p.id = new.user_id), 'all');
    end if;
    if new.visibility = 'legacy' then raise exception 'bad_visibility'; end if;
  else
    if new.visibility is null then new.visibility := old.visibility; end if;
    if new.visibility = 'legacy' and old.visibility <> 'legacy' then raise exception 'bad_visibility'; end if;
  end if;
  return new;
end $$;
drop trigger if exists answers_visibility_guard on public.answers;
create trigger answers_visibility_guard before insert or update on public.answers
  for each row execute function public.answers_visibility_guard();
revoke all on function public.answers_visibility_guard() from public, anon, authenticated;

-- Сайт сохраняет ответ через upsert — теперь и с видимостью.
grant insert (visibility) on public.answers to authenticated;
grant update (visibility) on public.answers to authenticated;

-- ===== 4. Друзья и заявки =====
create table if not exists public.friendships (
  user_a uuid not null references auth.users(id) on delete cascade,
  user_b uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_a, user_b),
  check (user_a < user_b)
);
create index if not exists friendships_b on public.friendships (user_b, user_a);
alter table public.friendships enable row level security;
revoke all on public.friendships from anon, authenticated;

create table if not exists public.friend_requests (
  sender uuid not null references auth.users(id) on delete cascade,
  receiver uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (sender, receiver),
  check (sender <> receiver)
);
create index if not exists friend_requests_receiver on public.friend_requests (receiver, created_at desc);
alter table public.friend_requests enable row level security;
revoke all on public.friend_requests from anon, authenticated;

-- Журнал действий для лимитов (заявки — 20 в сутки, поиск — 30 в час): отменённая заявка лимит не возвращает.
create table if not exists public.rate_log (
  id bigserial primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in ('friend_request', 'member_search')),
  created_at timestamptz not null default now()
);
create index if not exists rate_log_user on public.rate_log (user_id, kind, created_at desc);
alter table public.rate_log enable row level security;
revoke all on public.rate_log from anon, authenticated;
revoke all on sequence public.rate_log_id_seq from anon, authenticated;

create or replace function public.are_friends(a uuid, b uuid)
 returns boolean language sql stable security definer set search_path to ''
as $$ select a is not null and b is not null and exists (select 1 from public.friendships f where f.user_a = least(a, b) and f.user_b = greatest(a, b)) $$;
revoke all on function public.are_friends(uuid, uuid) from public, anon, authenticated;

-- ЕДИНАЯ ПРОВЕРКА ВИДИМОСТИ ОТВЕТА. Этап 2: when 'company' then <вошедший в компании ответа>.
create or replace function public.can_see_answer(p_author uuid, p_visibility text)
 returns boolean language sql stable security definer set search_path to ''
as $$
  select p_author = auth.uid() or (public.can_see(p_author) and case p_visibility
    when 'all' then true
    when 'friends' then public.are_friends(auth.uid(), p_author)
    when 'legacy' then public.is_legacy(auth.uid())
    else false end)
$$;
revoke all on function public.can_see_answer(uuid, text) from public, anon;
grant execute on function public.can_see_answer(uuid, text) to authenticated;

-- Ответ виден вошедшему целиком: правило дня (сегодняшние — после своего ответа), не скрыт модератором, видимость.
create or replace function public.answer_visible(p_author uuid, p_day date, p_kind text, p_hidden timestamptz, p_visibility text)
 returns boolean language sql stable security definer set search_path to ''
as $$
  select p_author = auth.uid()
      or ((p_day < public.today_tallinn() or public.has_answered_kind(p_day, p_kind))
          and p_hidden is null and public.can_see_answer(p_author, p_visibility))
$$;
revoke all on function public.answer_visible(uuid, date, text, timestamptz, text) from public, anon;
grant execute on function public.answer_visible(uuid, date, text, timestamptz, text) to authenticated;   -- нужна правилу таблицы ответов

-- Чей профиль виден в списках (таблица профилей, «Участники»): свой, друзья, заявки, старые участники — старым.
-- Этап 2: «… or <в общей компании>».
create or replace function public.profile_visible(p_user uuid)
 returns boolean language sql stable security definer set search_path to ''
as $$
  select p_user = auth.uid() or (public.can_see(p_user) and (
    public.are_friends(auth.uid(), p_user)
    or exists (select 1 from public.friend_requests r where (r.sender = auth.uid() and r.receiver = p_user) or (r.sender = p_user and r.receiver = auth.uid()))
    or (public.is_legacy(auth.uid()) and public.is_legacy(p_user))))
$$;
revoke all on function public.profile_visible(uuid) from public, anon;
grant execute on function public.profile_visible(uuid) to authenticated;   -- нужна правилу таблицы профилей

-- Блокировка удаляет дружбу и заявки между ними; удаление аккаунта — все его дружбы и заявки.
create or replace function public.blocks_drop_friendship()
 returns trigger language plpgsql security definer set search_path to ''
as $$
begin
  delete from public.friendships f where f.user_a = least(new.blocker, new.blocked) and f.user_b = greatest(new.blocker, new.blocked);
  delete from public.friend_requests r where (r.sender = new.blocker and r.receiver = new.blocked) or (r.sender = new.blocked and r.receiver = new.blocker);
  return new;
end $$;
drop trigger if exists blocks_drop_friendship on public.user_blocks;
create trigger blocks_drop_friendship after insert on public.user_blocks for each row execute function public.blocks_drop_friendship();
revoke all on function public.blocks_drop_friendship() from public, anon, authenticated;

create or replace function public.profiles_deleted_cleanup()
 returns trigger language plpgsql security definer set search_path to ''
as $$
begin
  if new.deleted_at is not null and old.deleted_at is null then
    delete from public.friendships f where f.user_a = new.id or f.user_b = new.id;
    delete from public.friend_requests r where r.sender = new.id or r.receiver = new.id;
  end if;
  return new;
end $$;
drop trigger if exists profiles_deleted_cleanup on public.profiles;
create trigger profiles_deleted_cleanup after update of deleted_at on public.profiles for each row execute function public.profiles_deleted_cleanup();
revoke all on function public.profiles_deleted_cleanup() from public, anon, authenticated;

-- ===== 5. Правила таблиц (RLS) =====
drop policy if exists "read answers" on public.answers;
create policy "read answers" on public.answers for select to authenticated using (
  public.is_member() and public.answer_visible(user_id, day, kind, hidden_at, visibility));

drop policy if exists "members read profiles" on public.profiles;
create policy "members read profiles" on public.profiles for select to authenticated using (
  public.is_member() and public.profile_visible(id));
-- Комментарии и реакции уже проверяют «виден ли ответ» (подзапрос к answers идёт через правило выше).

-- ===== 6. «Уже ответили», серии и счётчики не выдают ответ «Только я» =====
-- «Уже ответили» — только те, чей ответ ты сможешь увидеть (после своего ответа).
create or replace function public.who_answered(p_day date, p_kind text default 'question'::text)
 returns table(user_id uuid, display_name text, color text, avatar text)
 language sql stable security definer set search_path to 'public'
as $function$
  select a.user_id, p.display_name, p.color, p.avatar
  from public.answers a
  join public.profiles p on p.id = a.user_id
  where a.day = p_day and a.kind = coalesce(p_kind, 'question') and public.is_member()
    and a.hidden_at is null and public.can_see_answer(a.user_id, a.visibility)
  order by a.created_at
$function$;

-- Статистика участника глазами вошедшего: сегодняшний ответ другого человека считается, только если он виден
-- (серия другого — по вчерашний день, если сегодняшний ответ не виден). Своя — полностью.
create or replace function public.member_stats_all()
 returns table(user_id uuid, display_name text, color text, avatar text, total_answers integer, current_streak integer,
               best_streak integer, answered_today boolean, reactions_received integer, comments_written integer)
 language sql stable security definer set search_path to 'public'
as $function$
  with seen as (
    select a.user_id, a.day from public.answers a
     where a.kind <> 'poll'
       and (a.user_id = auth.uid() or a.day < public.today_tallinn()
            or (a.hidden_at is null and public.can_see_answer(a.user_id, a.visibility)))
  ),
  days as (select distinct seen.user_id, seen.day from seen),
  d as (
    select days.user_id, days.day, days.day - (row_number() over (partition by days.user_id order by days.day))::integer as grp
    from days
  ),
  islands as (select d.user_id, max(d.day) as e, count(*)::integer as len from d group by d.user_id, d.grp)
  select p.id, p.display_name, p.color, p.avatar,
    (select count(*)::integer from seen s where s.user_id = p.id),
    coalesce((select i.len from islands i where i.user_id = p.id and i.e >= public.today_tallinn() - 1 order by i.e desc limit 1), 0),
    coalesce((select max(i.len) from islands i where i.user_id = p.id), 0),
    exists (select 1 from seen s where s.user_id = p.id and s.day = public.today_tallinn()),
    (select count(*)::integer from public.reactions r join public.answers a on a.id = r.answer_id where a.user_id = p.id),
    (select count(*)::integer from public.comments c where c.user_id = p.id)
  from public.profiles p
  where public.is_member()
  order by 6 desc, 5 desc, p.created_at
$function$;
revoke all on function public.member_stats_all() from public, anon, authenticated;

-- «Участники»: только те, чей профиль виден.
create or replace function public.member_stats()
 returns table(user_id uuid, display_name text, color text, avatar text, total_answers integer, current_streak integer,
               best_streak integer, answered_today boolean, reactions_received integer, comments_written integer)
 language sql stable security definer set search_path to 'public'
as $function$ select s.* from public.member_stats_all() s where public.profile_visible(s.user_id) $function$;

-- Мини-профиль считает серию и «сегодня» глазами вошедшего.
do $$
declare d text;
begin
  select pg_get_functiondef('public.member_profile_core(uuid)'::regprocedure) into d;
  if position('member_stats_all()' in d) = 0 then
    execute replace(d, 'public.member_stats() s', 'public.member_stats_all() s');
  end if;
end $$;

-- Остальные списки людей (монеты, коллекции, витрины) — только видимые профили.
do $$
declare n text;
begin
  foreach n in array array['member_coins()', 'member_points()', 'cards_members()', 'cards_showcases()'] loop
    if to_regprocedure('public.' || replace(n, '(', '_core(')) is null then
      execute format('alter function public.%s rename to %I', n, split_part(n, '(', 1) || '_core');
    end if;
    execute format('revoke all on function public.%s from public, anon, authenticated', replace(n, '(', '_core('));
  end loop;
end $$;
create or replace function public.member_coins() returns table(user_id uuid, coins numeric)
 language sql stable security definer set search_path to '' as $$ select x.* from public.member_coins_core() x where public.profile_visible(x.user_id) $$;
create or replace function public.member_points() returns table(user_id uuid, balance integer)
 language sql stable security definer set search_path to '' as $$ select x.* from public.member_points_core() x where public.profile_visible(x.user_id) $$;
create or replace function public.cards_members() returns table(user_id uuid, distinct_cards integer, total_copies integer)
 language sql stable security definer set search_path to '' as $$ select x.* from public.cards_members_core() x where public.profile_visible(x.user_id) $$;
create or replace function public.cards_showcases() returns table(user_id uuid, slot integer, copy_id bigint, card_id integer, serial integer)
 language sql stable security definer set search_path to '' as $$ select x.* from public.cards_showcases_core() x where public.profile_visible(x.user_id) $$;

-- ===== 7. Лента «Другие ответы»: сначала друзья, потом остальные, свежие сверху, по страницам =====
-- p_cursor: {"f": true|false, "t": "время", "id": номер} — последний показанный ответ.
create or replace function public.feed_answers(p_day date, p_kind text, p_limit integer default 20, p_cursor jsonb default null)
 returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare me uuid := auth.uid(); v jsonb; lim integer := greatest(1, least(coalesce(p_limit, 20), 50)); n integer; last jsonb;
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  if p_day >= public.today_tallinn() and not public.has_answered_kind(p_day, p_kind) then
    return jsonb_build_object('items', '[]'::jsonb, 'next', null, 'locked', true);
  end if;
  -- берём на одну запись больше: если она есть — есть и следующая страница
  select coalesce(jsonb_agg(x.j order by x.f desc, x.t desc, x.id desc), '[]'::jsonb), count(*) into v, n from (
    select a.id, a.created_at as t, public.are_friends(me, a.user_id) as f,
           jsonb_build_object('id', a.id, 'user_id', a.user_id, 'body', a.body, 'created_at', a.created_at,
             'updated_at', a.updated_at, 'visibility', a.visibility, 'is_friend', public.are_friends(me, a.user_id),
             'profiles', jsonb_build_object('display_name', p.display_name, 'color', p.color, 'avatar', p.avatar)) as j
      from public.answers a join public.profiles p on p.id = a.user_id
     where a.day = p_day and a.kind = p_kind and a.user_id <> me and a.hidden_at is null
       and public.can_see_answer(a.user_id, a.visibility)
       and (p_cursor is null
            or (public.are_friends(me, a.user_id)::integer, a.created_at, a.id)
               < (((p_cursor->>'f')::boolean)::integer, (p_cursor->>'t')::timestamptz, (p_cursor->>'id')::bigint))
     order by 3 desc, 2 desc, 1 desc
     limit lim + 1
  ) x;
  if n > lim then
    v := v - lim;                                  -- убрать лишнюю (последнюю) запись
    last := v -> (lim - 1);
    return jsonb_build_object('items', v, 'locked', false,
      'next', jsonb_build_object('f', (last->>'is_friend')::boolean, 't', last->>'created_at', 'id', (last->>'id')::bigint));
  end if;
  return jsonb_build_object('items', v, 'next', null, 'locked', false);
end $$;

-- Имена авторов комментариев и реакций, которых нет в твоём списке людей: только тех, чей текст или реакцию ты видишь.
create or replace function public.people_brief(p_ids uuid[])
 returns table(user_id uuid, display_name text, color text, avatar text)
 language sql stable security definer set search_path to '' as $$
  select p.id, p.display_name, p.color, p.avatar
    from public.profiles p
   where p.id = any(coalesce(p_ids, '{}'::uuid[])) and public.is_member() and public.can_see(p.id)
     and (public.profile_visible(p.id)
          or exists (select 1 from public.answers a where a.user_id = p.id
                      and public.answer_visible(a.user_id, a.day, a.kind, a.hidden_at, a.visibility))
          or exists (select 1 from public.comments c join public.answers a on a.id = c.answer_id
                      where c.user_id = p.id and c.hidden_at is null
                        and public.answer_visible(a.user_id, a.day, a.kind, a.hidden_at, a.visibility))
          or exists (select 1 from public.reactions r join public.answers a on a.id = r.answer_id
                      where r.user_id = p.id and public.answer_visible(a.user_id, a.day, a.kind, a.hidden_at, a.visibility)))
   limit 200
$$;

-- «Выбор дня»: проценты по всем голосам (только числа), аватарки — только видимых.
create or replace function public.poll_counts(p_day date)
 returns jsonb language sql stable security definer set search_path to '' as $$
  select case when not public.is_member() or (p_day >= public.today_tallinn() and not public.has_answered_kind(p_day, 'poll')) then null
    else coalesce((select jsonb_object_agg(x.body, x.n) from (select a.body, count(*) as n from public.answers a
                     where a.day = p_day and a.kind = 'poll' group by a.body) x), '{}'::jsonb) end
$$;

-- ===== 8. Видимость: настройка по умолчанию и смена у любого своего ответа =====
create or replace function public.set_default_visibility(p_visibility text)
 returns void language plpgsql security definer set search_path to '' as $$
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  if p_visibility is null or p_visibility not in ('all', 'friends', 'private') then raise exception 'bad_visibility'; end if;
  update public.profiles set answer_visibility = p_visibility, visibility_chosen = true where id = auth.uid();
end $$;

create or replace function public.set_answer_visibility(p_answer bigint, p_visibility text)
 returns void language plpgsql security definer set search_path to '' as $$
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  if p_visibility is null or p_visibility not in ('all', 'friends', 'private') then raise exception 'bad_visibility'; end if;
  update public.answers a set visibility = p_visibility where a.id = p_answer and a.user_id = auth.uid();
  if not found then raise exception 'answer_not_found'; end if;
end $$;

-- ===== 9. Друзья: заявки, ответы на них, список, поиск по номеру =====
create or replace function public.friend_state(p_user uuid)
 returns text language sql stable security definer set search_path to '' as $$
  select case
    when p_user = auth.uid() then 'me'
    when public.is_blocked(auth.uid(), p_user) then 'unavailable'
    when public.are_friends(auth.uid(), p_user) then 'friends'
    when exists (select 1 from public.friend_requests r where r.sender = auth.uid() and r.receiver = p_user) then 'sent'
    when exists (select 1 from public.friend_requests r where r.sender = p_user and r.receiver = auth.uid()) then 'incoming'
    else 'none' end
$$;

create or replace function public.friend_count(p_user uuid)
 returns integer language sql stable security definer set search_path to '' as $$
  select count(*)::integer from public.friendships f where f.user_a = p_user or f.user_b = p_user
$$;
revoke all on function public.friend_count(uuid) from public, anon, authenticated;

create or replace function public.friend_make(a uuid, b uuid)
 returns void language plpgsql security definer set search_path to '' as $$
begin
  if public.friend_count(a) >= 200 then raise exception 'friends_limit'; end if;
  if public.friend_count(b) >= 200 then raise exception 'friends_limit_other'; end if;
  insert into public.friendships (user_a, user_b) values (least(a, b), greatest(a, b)) on conflict do nothing;
  delete from public.friend_requests r where (r.sender = a and r.receiver = b) or (r.sender = b and r.receiver = a);
end $$;
revoke all on function public.friend_make(uuid, uuid) from public, anon, authenticated;

-- Заявка. Если он уже звал тебя — сразу дружба. Не больше 20 заявок в сутки, не больше 200 друзей.
create or replace function public.friend_request(p_user uuid)
 returns text language plpgsql security definer set search_path to '' as $$
declare me uuid := auth.uid(); n integer;
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  if public.is_restricted() then raise exception 'restricted'; end if;
  if p_user is null or p_user = me then raise exception 'friend_self'; end if;
  if not exists (select 1 from public.profiles p where p.id = p_user and p.deleted_at is null) or public.is_blocked(me, p_user) then
    raise exception 'friend_unavailable';
  end if;
  perform pg_advisory_xact_lock(hashtext('friends:' || least(me, p_user)::text || greatest(me, p_user)::text));
  if public.are_friends(me, p_user) then return 'friends'; end if;
  if exists (select 1 from public.friend_requests r where r.sender = p_user and r.receiver = me) then
    perform public.friend_make(me, p_user);
    return 'friends';
  end if;
  if exists (select 1 from public.friend_requests r where r.sender = me and r.receiver = p_user) then return 'sent'; end if;
  select count(*) into n from public.rate_log l where l.user_id = me and l.kind = 'friend_request' and l.created_at > now() - interval '24 hours';
  if n >= 20 then raise exception 'friend_request_limit'; end if;
  if public.friend_count(me) >= 200 then raise exception 'friends_limit'; end if;
  insert into public.friend_requests (sender, receiver) values (me, p_user);
  insert into public.rate_log (user_id, kind) values (me, 'friend_request');
  return 'sent';
end $$;

create or replace function public.friend_accept(p_user uuid)
 returns text language plpgsql security definer set search_path to '' as $$
declare me uuid := auth.uid();
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  perform pg_advisory_xact_lock(hashtext('friends:' || least(me, p_user)::text || greatest(me, p_user)::text));
  if not exists (select 1 from public.friend_requests r where r.sender = p_user and r.receiver = me) then raise exception 'request_gone'; end if;
  if public.is_blocked(me, p_user) then raise exception 'friend_unavailable'; end if;
  perform public.friend_make(me, p_user);
  return 'friends';
end $$;

create or replace function public.friend_decline(p_user uuid) returns void
 language sql security definer set search_path to '' as $$
  delete from public.friend_requests r where r.sender = p_user and r.receiver = auth.uid()
$$;
create or replace function public.friend_cancel(p_user uuid) returns void
 language sql security definer set search_path to '' as $$
  delete from public.friend_requests r where r.sender = auth.uid() and r.receiver = p_user
$$;
create or replace function public.friend_remove(p_user uuid) returns void
 language sql security definer set search_path to '' as $$
  delete from public.friendships f where f.user_a = least(auth.uid(), p_user) and f.user_b = greatest(auth.uid(), p_user)
$$;

create or replace function public.my_friends()
 returns table(user_id uuid, name text, color text, avatar text, tag integer, since timestamptz)
 language sql stable security definer set search_path to '' as $$
  select p.id, p.display_name, p.color, p.avatar, p.tag, f.created_at
    from public.friendships f
    join public.profiles p on p.id = case when f.user_a = auth.uid() then f.user_b else f.user_a end
   where (f.user_a = auth.uid() or f.user_b = auth.uid()) and public.is_member()
   order by p.display_name
$$;

create or replace function public.my_friend_requests()
 returns table(direction text, user_id uuid, name text, color text, avatar text, tag integer, created_at timestamptz)
 language sql stable security definer set search_path to '' as $$
  select case when r.receiver = auth.uid() then 'in' else 'out' end, p.id, p.display_name, p.color, p.avatar, p.tag, r.created_at
    from public.friend_requests r
    join public.profiles p on p.id = case when r.receiver = auth.uid() then r.sender else r.receiver end
   where (r.sender = auth.uid() or r.receiver = auth.uid()) and public.is_member()
   order by r.created_at desc
$$;

-- Поиск: только по номеру «#123456» или «Имя#123456» (точно). По части имени не ищет. Не чаще 30 раз в час.
create or replace function public.find_member(p_query text)
 returns table(user_id uuid, name text, color text, avatar text, tag integer, state text)
 language plpgsql security definer set search_path to '' as $$
declare me uuid := auth.uid(); q text := trim(coalesce(p_query, '')); v_name text; v_tag integer; n integer;
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  select count(*) into n from public.rate_log l where l.user_id = me and l.kind = 'member_search' and l.created_at > now() - interval '1 hour';
  if n >= 30 then raise exception 'search_limit'; end if;
  insert into public.rate_log (user_id, kind) values (me, 'member_search');
  if q !~ '^.{0,40}#[0-9]{6}$' then raise exception 'search_format'; end if;
  v_tag := substring(q from '#([0-9]{6})$')::integer;
  v_name := nullif(trim(substring(q from '^(.*)#[0-9]{6}$')), '');
  return query
    select p.id, p.display_name, p.color, p.avatar, p.tag, public.friend_state(p.id)
      from public.profiles p
     where p.tag = v_tag and p.deleted_at is null and p.id <> me and not public.is_blocked(me, p.id)
       and (v_name is null or lower(p.display_name) = lower(v_name));
end $$;

-- ===== 10. Мой номер и настройки для сайта =====
create or replace function public.my_profile_extra()
 returns jsonb language sql stable security definer set search_path to '' as $$
  select jsonb_build_object('tag', p.tag, 'answer_visibility', p.answer_visibility, 'visibility_chosen', p.visibility_chosen,
                            'legacy', public.is_legacy(p.id))
    from public.profiles p where p.id = auth.uid()
$$;

-- ===== 11. Права =====
do $$
declare n text;
begin
  foreach n in array array['member_stats()', 'member_coins()', 'member_points()', 'cards_members()', 'cards_showcases()',
    'feed_answers(date,text,integer,jsonb)', 'people_brief(uuid[])', 'poll_counts(date)', 'set_default_visibility(text)',
    'set_answer_visibility(bigint,text)', 'friend_state(uuid)', 'friend_request(uuid)', 'friend_accept(uuid)', 'friend_decline(uuid)',
    'friend_cancel(uuid)', 'friend_remove(uuid)', 'my_friends()', 'my_friend_requests()', 'find_member(text)', 'my_profile_extra()'] loop
    execute format('revoke all on function public.%s from public, anon', n);
    execute format('grant execute on function public.%s to authenticated', n);
  end loop;
end $$;
