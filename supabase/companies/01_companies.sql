-- Миграция companies_01: компании и видимость «Компания» (шаг 3, этап 2; 01.12.2026).
-- Экономику не трогает. Старые строки не перезаписываются; отметка «для старых» (legacy_cutoff) — как была.
--
-- КОМПАНИЯ — закрытая группа: один человек — не больше одной компании, до 20 участников. Создают люди сами.
-- Вход: по ссылке (код знает только владелец) или по приглашению владельца из списка его друзей.
-- Владелец: переименовать, исключить, поменять ссылку, пригласить. Ушёл владелец — владельцем становится следующий
-- по времени вступления; ушёл последний — компания удаляется.
-- Ушёл или исключён — его ответы «Компания» становятся «Только я», настройка «Компания» по умолчанию — «Только я».
-- ВИДИМОСТЬ answers.visibility = 'company': видят участники компании автора (сейчас, а не на момент ответа).
-- Проверки — те же единые: can_see_answer (ответы) и profile_visible (люди), поверх can_see (блокировки).

-- ===== 1. Таблицы =====
create table if not exists public.companies (
  id bigserial primary key,
  name text not null check (char_length(name) between 2 and 40),
  owner uuid not null,
  join_code text not null unique,
  created_by uuid,
  created_at timestamptz not null default now()
);
alter table public.companies enable row level security;
revoke all on public.companies from anon, authenticated;
revoke all on sequence public.companies_id_seq from anon, authenticated;

create table if not exists public.company_members (
  company_id bigint not null references public.companies(id) on delete cascade,
  user_id uuid not null unique references auth.users(id) on delete cascade,   -- unique: одна компания на человека
  joined_at timestamptz not null default clock_timestamp(),
  primary key (company_id, user_id)
);
create index if not exists company_members_order on public.company_members (company_id, joined_at);
alter table public.company_members enable row level security;
revoke all on public.company_members from anon, authenticated;

create table if not exists public.company_invites (
  company_id bigint not null references public.companies(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  inviter uuid,
  created_at timestamptz not null default now(),
  primary key (company_id, user_id)
);
create index if not exists company_invites_user on public.company_invites (user_id, created_at desc);
alter table public.company_invites enable row level security;
revoke all on public.company_invites from anon, authenticated;

-- Лимиты: создать компанию — 3 в сутки, приглашения — 20 в сутки, проверка ссылки — 30 в час.
do $$ declare c text; begin
  for c in select conname from pg_constraint where conrelid = 'public.rate_log'::regclass and contype = 'c' loop
    execute format('alter table public.rate_log drop constraint %I', c);
  end loop;
end $$;
alter table public.rate_log add constraint rate_log_kind_check
  check (kind in ('friend_request', 'member_search', 'company_create', 'company_invite', 'company_code'));

-- ===== 2. Помощники (с сайта не вызвать) =====
create or replace function public.company_of(p_user uuid)
 returns bigint language sql stable security definer set search_path to ''
as $$ select m.company_id from public.company_members m where m.user_id = p_user $$;
revoke all on function public.company_of(uuid) from public, anon, authenticated;

create or replace function public.same_company(a uuid, b uuid)
 returns boolean language sql stable security definer set search_path to ''
as $$ select a is not null and b is not null and exists (
  select 1 from public.company_members x join public.company_members y on y.company_id = x.company_id
   where x.user_id = a and y.user_id = b) $$;
revoke all on function public.same_company(uuid, uuid) from public, anon, authenticated;

create or replace function public.company_gen_code()
 returns text language plpgsql volatile security definer set search_path to ''
as $$
declare c text;
begin
  loop   -- 16 случайных знаков (64 бита): ссылку не подобрать
    c := left(replace(gen_random_uuid()::text, '-', ''), 12) || left(replace(gen_random_uuid()::text, '-', ''), 4);
    exit when not exists (select 1 from public.companies x where x.join_code = c);
  end loop;
  return c;
end $$;
revoke all on function public.company_gen_code() from public, anon, authenticated;

create or replace function public.company_clean_name(p_name text)
 returns text language plpgsql immutable set search_path to ''
as $$
declare v text := regexp_replace(trim(coalesce(p_name, '')), '\s+', ' ', 'g');
begin
  if char_length(v) < 2 or char_length(v) > 40 then raise exception 'company_name'; end if;
  return v;
end $$;
revoke all on function public.company_clean_name(text) from public, anon, authenticated;

-- Человек уходит из компании (сам, исключён, удалил аккаунт): ответы «Компания» → «Только я»,
-- настройка «Компания» → «Только я»; ушёл владелец — владелец следующий по вступлению; ушёл последний — компании нет.
create or replace function public.company_drop_member(p_user uuid)
 returns void language plpgsql security definer set search_path to ''
as $$
declare cid bigint; nxt uuid;
begin
  delete from public.company_members m where m.user_id = p_user returning m.company_id into cid;
  if cid is null then return; end if;
  update public.answers a set visibility = 'private' where a.user_id = p_user and a.visibility = 'company';
  update public.profiles p set answer_visibility = 'private' where p.id = p_user and p.answer_visibility = 'company';
  select m.user_id into nxt from public.company_members m where m.company_id = cid order by m.joined_at, m.user_id limit 1;
  if nxt is null then
    delete from public.companies c where c.id = cid;
  else
    update public.companies c set owner = nxt where c.id = cid and c.owner = p_user;
  end if;
end $$;
revoke all on function public.company_drop_member(uuid) from public, anon, authenticated;

-- ===== 3. Видимость «Компания» =====
do $$ begin
  alter table public.answers drop constraint if exists answers_visibility_check;
  alter table public.answers add constraint answers_visibility_check check (visibility in ('all', 'friends', 'company', 'private', 'legacy'));
  alter table public.profiles drop constraint if exists profiles_answer_visibility_check;
  alter table public.profiles add constraint profiles_answer_visibility_check check (answer_visibility in ('all', 'friends', 'company', 'private'));
end $$;

create or replace function public.answers_visibility_guard()
 returns trigger language plpgsql security definer set search_path to ''
as $$
begin
  if tg_op = 'INSERT' then
    if new.visibility is null then
      new.visibility := coalesce((select p.answer_visibility from public.profiles p where p.id = new.user_id), 'all');
      if new.visibility = 'company' and public.company_of(new.user_id) is null then new.visibility := 'private'; end if;
    end if;
    if new.visibility = 'legacy' then raise exception 'bad_visibility'; end if;
    if new.visibility = 'company' and public.company_of(new.user_id) is null then raise exception 'no_company'; end if;
  else
    if new.visibility is null then new.visibility := old.visibility; end if;
    if new.visibility = 'legacy' and old.visibility <> 'legacy' then raise exception 'bad_visibility'; end if;
    if new.visibility = 'company' and old.visibility <> 'company' and public.company_of(new.user_id) is null then raise exception 'no_company'; end if;
  end if;
  return new;
end $$;

-- ЕДИНАЯ ПРОВЕРКА ВИДИМОСТИ ОТВЕТА.
create or replace function public.can_see_answer(p_author uuid, p_visibility text)
 returns boolean language sql stable security definer set search_path to ''
as $$
  select p_author = auth.uid() or (public.can_see(p_author) and case p_visibility
    when 'all' then true
    when 'friends' then public.are_friends(auth.uid(), p_author)
    when 'company' then public.same_company(auth.uid(), p_author)
    when 'legacy' then public.is_legacy(auth.uid())
    else false end)
$$;

-- Чей профиль виден в списках: свой, друзья, заявки, своя компания, старые участники — старым.
create or replace function public.profile_visible(p_user uuid)
 returns boolean language sql stable security definer set search_path to ''
as $$
  select p_user = auth.uid() or (public.can_see(p_user) and (
    public.are_friends(auth.uid(), p_user)
    or public.same_company(auth.uid(), p_user)
    or exists (select 1 from public.friend_requests r where (r.sender = auth.uid() and r.receiver = p_user) or (r.sender = p_user and r.receiver = auth.uid()))
    or (public.is_legacy(auth.uid()) and public.is_legacy(p_user))))
$$;

create or replace function public.set_default_visibility(p_visibility text)
 returns void language plpgsql security definer set search_path to '' as $$
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  if p_visibility is null or p_visibility not in ('all', 'friends', 'company', 'private') then raise exception 'bad_visibility'; end if;
  if p_visibility = 'company' and public.company_of(auth.uid()) is null then raise exception 'no_company'; end if;
  update public.profiles set answer_visibility = p_visibility, visibility_chosen = true where id = auth.uid();
end $$;

create or replace function public.set_answer_visibility(p_answer bigint, p_visibility text)
 returns void language plpgsql security definer set search_path to '' as $$
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  if p_visibility is null or p_visibility not in ('all', 'friends', 'company', 'private') then raise exception 'bad_visibility'; end if;
  if p_visibility = 'company' and public.company_of(auth.uid()) is null then raise exception 'no_company'; end if;
  update public.answers a set visibility = p_visibility where a.id = p_answer and a.user_id = auth.uid();
  if not found then raise exception 'answer_not_found'; end if;
end $$;

-- Удаление аккаунта: ещё и выход из компании, приглашения — прочь.
create or replace function public.profiles_deleted_cleanup()
 returns trigger language plpgsql security definer set search_path to ''
as $$
begin
  if new.deleted_at is not null and old.deleted_at is null then
    delete from public.friendships f where f.user_a = new.id or f.user_b = new.id;
    delete from public.friend_requests r where r.sender = new.id or r.receiver = new.id;
    perform public.company_drop_member(new.id);
    delete from public.company_invites i where i.user_id = new.id or i.inviter = new.id;
  end if;
  return new;
end $$;

-- ===== 4. Лента: первая группа — друзья и моя компания =====
create or replace function public.feed_answers(p_day date, p_kind text, p_limit integer default 20, p_cursor jsonb default null)
 returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare me uuid := auth.uid(); v jsonb; lim integer := greatest(1, least(coalesce(p_limit, 20), 50)); n integer; last jsonb;
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  if p_day >= public.today_tallinn() and not public.has_answered_kind(p_day, p_kind) then
    return jsonb_build_object('items', '[]'::jsonb, 'next', null, 'locked', true);
  end if;
  select coalesce(jsonb_agg(x.j order by x.f desc, x.t desc, x.id desc), '[]'::jsonb), count(*) into v, n from (
    select a.id, a.created_at as t, (public.are_friends(me, a.user_id) or public.same_company(me, a.user_id)) as f,
           jsonb_build_object('id', a.id, 'user_id', a.user_id, 'body', a.body, 'created_at', a.created_at,
             'updated_at', a.updated_at, 'visibility', a.visibility,
             'is_friend', public.are_friends(me, a.user_id) or public.same_company(me, a.user_id),   -- «свои»: друг или компания
             'in_company', public.same_company(me, a.user_id),
             'profiles', jsonb_build_object('display_name', p.display_name, 'color', p.color, 'avatar', p.avatar)) as j
      from public.answers a join public.profiles p on p.id = a.user_id
     where a.day = p_day and a.kind = p_kind and a.user_id <> me and a.hidden_at is null
       and public.can_see_answer(a.user_id, a.visibility)
       and (p_cursor is null
            or ((public.are_friends(me, a.user_id) or public.same_company(me, a.user_id))::integer, a.created_at, a.id)
               < (((p_cursor->>'f')::boolean)::integer, (p_cursor->>'t')::timestamptz, (p_cursor->>'id')::bigint))
     order by 3 desc, 2 desc, 1 desc
     limit lim + 1
  ) x;
  if n > lim then
    v := v - lim;
    last := v -> (lim - 1);
    return jsonb_build_object('items', v, 'locked', false,
      'next', jsonb_build_object('f', (last->>'is_friend')::boolean, 't', last->>'created_at', 'id', (last->>'id')::bigint));
  end if;
  return jsonb_build_object('items', v, 'next', null, 'locked', false);
end $$;

-- ===== 5. Компания: создать, переименовать, ссылка, вступить, выйти, исключить =====
create or replace function public.company_create(p_name text)
 returns bigint language plpgsql security definer set search_path to '' as $$
declare me uuid := auth.uid(); v text; n integer; cid bigint;
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  if public.is_restricted() then raise exception 'restricted'; end if;
  v := public.company_clean_name(p_name);
  perform pg_advisory_xact_lock(hashtext('company-user:' || me::text));
  if public.company_of(me) is not null then raise exception 'already_in_company'; end if;
  select count(*) into n from public.rate_log l where l.user_id = me and l.kind = 'company_create' and l.created_at > now() - interval '24 hours';
  if n >= 3 then raise exception 'company_create_limit'; end if;
  insert into public.companies (name, owner, join_code, created_by) values (v, me, public.company_gen_code(), me) returning id into cid;
  insert into public.company_members (company_id, user_id) values (cid, me);
  delete from public.company_invites i where i.user_id = me and i.company_id = cid;
  insert into public.rate_log (user_id, kind) values (me, 'company_create');
  return cid;
end $$;

create or replace function public.company_rename(p_name text)
 returns void language plpgsql security definer set search_path to '' as $$
declare me uuid := auth.uid(); v text;
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  if public.is_restricted() then raise exception 'restricted'; end if;
  v := public.company_clean_name(p_name);
  update public.companies c set name = v where c.id = public.company_of(me) and c.owner = me;
  if not found then raise exception 'not_owner'; end if;
end $$;

create or replace function public.company_new_link()
 returns text language plpgsql security definer set search_path to '' as $$
declare me uuid := auth.uid(); c text := public.company_gen_code();
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  update public.companies x set join_code = c where x.id = public.company_of(me) and x.owner = me;
  if not found then raise exception 'not_owner'; end if;
  return c;
end $$;

-- Экран вступления по ссылке: название, сколько участников, владелец. Не чаще 30 проверок в час.
create or replace function public.company_preview(p_code text)
 returns jsonb language plpgsql security definer set search_path to '' as $$
declare me uuid := auth.uid(); c public.companies%rowtype; n integer;
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  select count(*) into n from public.rate_log l where l.user_id = me and l.kind = 'company_code' and l.created_at > now() - interval '1 hour';
  if n >= 30 then raise exception 'code_limit'; end if;
  insert into public.rate_log (user_id, kind) values (me, 'company_code');
  select * into c from public.companies x where x.join_code = trim(coalesce(p_code, ''));
  if c.id is null then raise exception 'company_not_found'; end if;
  return jsonb_build_object('id', c.id, 'name', c.name,
    'members', (select count(*) from public.company_members m where m.company_id = c.id),
    'owner_name', case when public.can_see(c.owner) then (select p.display_name from public.profiles p where p.id = c.owner) end,
    'is_member', public.company_of(me) = c.id,
    'in_other', public.company_of(me) is not null and public.company_of(me) <> c.id);
end $$;

-- Вступить (внутреннее): проверки и запись. p_cid — какая компания.
create or replace function public.company_enter(p_cid bigint)
 returns void language plpgsql security definer set search_path to '' as $$
declare me uuid := auth.uid();
begin
  if public.is_restricted() then raise exception 'restricted'; end if;
  perform pg_advisory_xact_lock(hashtext('company-user:' || me::text));
  perform pg_advisory_xact_lock(hashtext('company:' || p_cid::text));
  if not exists (select 1 from public.companies c where c.id = p_cid) then raise exception 'company_not_found'; end if;
  if public.company_of(me) = p_cid then raise exception 'already_member'; end if;
  if public.company_of(me) is not null then raise exception 'already_in_company'; end if;
  if (select count(*) from public.company_members m where m.company_id = p_cid) >= 20 then raise exception 'company_full'; end if;
  insert into public.company_members (company_id, user_id) values (p_cid, me);
  delete from public.company_invites i where i.user_id = me and i.company_id = p_cid;
end $$;
revoke all on function public.company_enter(bigint) from public, anon, authenticated;

create or replace function public.company_join(p_code text)
 returns bigint language plpgsql security definer set search_path to '' as $$
declare cid bigint;
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  select c.id into cid from public.companies c where c.join_code = trim(coalesce(p_code, ''));
  if cid is null then raise exception 'company_not_found'; end if;
  perform public.company_enter(cid);
  return cid;
end $$;

create or replace function public.company_leave()
 returns void language plpgsql security definer set search_path to '' as $$
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  if public.company_of(auth.uid()) is null then raise exception 'no_company'; end if;
  perform pg_advisory_xact_lock(hashtext('company:' || public.company_of(auth.uid())::text));
  perform public.company_drop_member(auth.uid());
end $$;

create or replace function public.company_kick(p_user uuid)
 returns void language plpgsql security definer set search_path to '' as $$
declare me uuid := auth.uid(); cid bigint := public.company_of(auth.uid());
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  if cid is null or not exists (select 1 from public.companies c where c.id = cid and c.owner = me) then raise exception 'not_owner'; end if;
  if p_user is null or p_user = me then raise exception 'company_self'; end if;
  if public.company_of(p_user) is distinct from cid then raise exception 'not_in_company'; end if;
  perform pg_advisory_xact_lock(hashtext('company:' || cid::text));
  perform public.company_drop_member(p_user);
end $$;

-- ===== 6. Приглашения из списка друзей =====
create or replace function public.company_invite(p_user uuid)
 returns text language plpgsql security definer set search_path to '' as $$
declare me uuid := auth.uid(); cid bigint := public.company_of(auth.uid()); n integer;
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  if public.is_restricted() then raise exception 'restricted'; end if;
  if cid is null or not exists (select 1 from public.companies c where c.id = cid and c.owner = me) then raise exception 'not_owner'; end if;
  if p_user is null or p_user = me then raise exception 'company_self'; end if;
  if not public.are_friends(me, p_user) or public.is_blocked(me, p_user)
     or not exists (select 1 from public.profiles p where p.id = p_user and p.deleted_at is null) then raise exception 'not_friends'; end if;
  if public.company_of(p_user) = cid then raise exception 'already_member'; end if;
  if exists (select 1 from public.company_invites i where i.company_id = cid and i.user_id = p_user) then return 'invited'; end if;
  if (select count(*) from public.company_members m where m.company_id = cid) >= 20 then raise exception 'company_full'; end if;
  select count(*) into n from public.rate_log l where l.user_id = me and l.kind = 'company_invite' and l.created_at > now() - interval '24 hours';
  if n >= 20 then raise exception 'company_invite_limit'; end if;
  insert into public.company_invites (company_id, user_id, inviter) values (cid, p_user, me);
  insert into public.rate_log (user_id, kind) values (me, 'company_invite');
  return 'invited';
end $$;

create or replace function public.company_invite_cancel(p_user uuid)
 returns void language sql security definer set search_path to '' as $$
  delete from public.company_invites i where i.user_id = p_user and i.company_id = public.company_of(auth.uid())
     and exists (select 1 from public.companies c where c.id = i.company_id and c.owner = auth.uid())
$$;

create or replace function public.my_company_invites()
 returns jsonb language sql stable security definer set search_path to '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('company_id', c.id, 'name', c.name, 'created_at', i.created_at,
           'members', (select count(*) from public.company_members m where m.company_id = c.id),
           'owner_name', case when public.can_see(c.owner) then (select p.display_name from public.profiles p where p.id = c.owner) end,
           'inviter_name', (select p.display_name from public.profiles p where p.id = i.inviter)) order by i.created_at desc), '[]'::jsonb)
    from public.company_invites i join public.companies c on c.id = i.company_id
   where i.user_id = auth.uid() and public.is_member() and (i.inviter is null or not public.is_blocked(auth.uid(), i.inviter))
$$;

create or replace function public.company_invite_accept(p_company bigint)
 returns bigint language plpgsql security definer set search_path to '' as $$
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  if not exists (select 1 from public.company_invites i where i.company_id = p_company and i.user_id = auth.uid()) then raise exception 'invite_gone'; end if;
  perform public.company_enter(p_company);
  return p_company;
end $$;

create or replace function public.company_invite_decline(p_company bigint)
 returns void language sql security definer set search_path to '' as $$
  delete from public.company_invites i where i.company_id = p_company and i.user_id = auth.uid()
$$;

-- ===== 7. Моя компания и ответы её участников =====
create or replace function public.my_company()
 returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare me uuid := auth.uid(); c public.companies%rowtype;
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  select * into c from public.companies x where x.id = public.company_of(me);
  if c.id is null then return null; end if;
  return jsonb_build_object('id', c.id, 'name', c.name, 'is_owner', c.owner = me, 'owner', c.owner, 'created_at', c.created_at,
    'join_code', case when c.owner = me then c.join_code end,
    'size', (select count(*) from public.company_members m where m.company_id = c.id),
    'members', (select coalesce(jsonb_agg(jsonb_build_object('user_id', m.user_id, 'name', p.display_name, 'color', p.color, 'avatar', p.avatar,
                   'tag', p.tag, 'joined_at', m.joined_at, 'is_owner', m.user_id = c.owner) order by m.joined_at, m.user_id), '[]'::jsonb)
                  from public.company_members m join public.profiles p on p.id = m.user_id
                 where m.company_id = c.id and (m.user_id = me or public.can_see(m.user_id))),
    'invited', case when c.owner = me then (select coalesce(jsonb_agg(jsonb_build_object('user_id', i.user_id, 'name', p.display_name,
                   'color', p.color, 'avatar', p.avatar, 'tag', p.tag) order by i.created_at desc), '[]'::jsonb)
                  from public.company_invites i join public.profiles p on p.id = i.user_id where i.company_id = c.id) end);
end $$;

-- Ответы участников моей компании, которые мне разрешено видеть (свежие сверху, по страницам). Курсор {t, id}.
create or replace function public.company_answers(p_limit integer default 20, p_cursor jsonb default null)
 returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare me uuid := auth.uid(); cid bigint := public.company_of(auth.uid()); v jsonb; n integer; lim integer := greatest(1, least(coalesce(p_limit, 20), 50)); last jsonb;
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  if cid is null then return jsonb_build_object('items', '[]'::jsonb, 'next', null); end if;
  select coalesce(jsonb_agg(x.j order by x.t desc, x.id desc), '[]'::jsonb), count(*) into v, n from (
    select a.id, a.created_at as t,
           jsonb_build_object('id', a.id, 'user_id', a.user_id, 'body', a.body, 'day', a.day, 'kind', a.kind, 'created_at', a.created_at,
             'visibility', a.visibility,
             'question', case a.kind
               when 'question' then (select q.text from public.daily_questions d join public.questions q on q.id = d.question_id where d.day = a.day)
               when 'fill' then (select q.text from public.daily_fills d join public.fill_prompts q on q.id = d.prompt_id where d.day = a.day) end,
             'profiles', jsonb_build_object('display_name', p.display_name, 'color', p.color, 'avatar', p.avatar)) as j
      from public.company_members m
      join public.answers a on a.user_id = m.user_id
      join public.profiles p on p.id = a.user_id
     where m.company_id = cid and a.user_id <> me and a.kind <> 'poll'
       and public.answer_visible(a.user_id, a.day, a.kind, a.hidden_at, a.visibility)
       and (p_cursor is null or (a.created_at, a.id) < ((p_cursor->>'t')::timestamptz, (p_cursor->>'id')::bigint))
     order by a.created_at desc, a.id desc
     limit lim + 1
  ) x;
  if n > lim then
    v := v - lim; last := v -> (lim - 1);
    return jsonb_build_object('items', v, 'next', jsonb_build_object('t', last->>'created_at', 'id', (last->>'id')::bigint));
  end if;
  return jsonb_build_object('items', v, 'next', null);
end $$;

-- Мой номер, настройки и компания — для сайта.
create or replace function public.my_profile_extra()
 returns jsonb language sql stable security definer set search_path to '' as $$
  select jsonb_build_object('tag', p.tag, 'answer_visibility', p.answer_visibility, 'visibility_chosen', p.visibility_chosen,
                            'legacy', public.is_legacy(p.id),
                            'company', (select jsonb_build_object('id', c.id, 'name', c.name, 'is_owner', c.owner = p.id)
                                          from public.companies c where c.id = public.company_of(p.id)),
                            'company_invites', (select count(*) from public.company_invites i where i.user_id = p.id))
    from public.profiles p where p.id = auth.uid()
$$;

-- ===== 8. Жалоба на компанию и действия модератора =====
do $$ declare c text; begin
  for c in select conname from pg_constraint where conrelid = 'public.reports'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%target_kind%' loop
    execute format('alter table public.reports drop constraint %I', c);
  end loop;
  for c in select conname from pg_constraint where conrelid = 'public.moderation_log'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%action%' loop
    execute format('alter table public.moderation_log drop constraint %I', c);
  end loop;
end $$;
alter table public.reports add constraint reports_target_kind_check check (target_kind in ('answer', 'comment', 'profile', 'company'));
alter table public.moderation_log add constraint moderation_log_action_check
  check (action in ('dismiss', 'hide', 'unhide', 'warn', 'restrict', 'unrestrict', 'company_rename', 'company_dissolve'));

-- Жалоба: на ответ — только если он тебе виден (с учётом видимости); на компанию — по её номеру (виден на экране вступления,
-- в приглашении и в самой компании). Не больше 10 жалоб в сутки.
create or replace function public.report_content(p_kind text, p_target text, p_reason text, p_note text default null)
 returns text language plpgsql security definer set search_path to '' as $$
declare
  me uuid := auth.uid(); v_note text := nullif(trim(coalesce(p_note, '')), '');
  v_user uuid; v_snap jsonb; a record; c record; p record; k record; n integer;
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
    if not public.answer_visible(a.user_id, a.day, a.kind, a.hidden_at, a.visibility) then raise exception 'report_not_found'; end if;
    v_user := a.user_id;
    v_snap := jsonb_build_object('body', a.body, 'day', a.day, 'kind', a.kind,
                                 'author_name', (select x.display_name from public.profiles x where x.id = a.user_id));
  elsif p_kind = 'comment' then
    begin select * into c from public.comments x where x.id = p_target::bigint; exception when others then raise exception 'report_not_found'; end;
    if c.id is null then raise exception 'report_not_found'; end if;
    if c.user_id = me then raise exception 'report_self'; end if;
    select * into a from public.answers x where x.id = c.answer_id;
    if c.hidden_at is not null or not public.can_see(c.user_id) or a.id is null
       or not public.answer_visible(a.user_id, a.day, a.kind, a.hidden_at, a.visibility) then raise exception 'report_not_found'; end if;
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
  elsif p_kind = 'company' then
    begin select * into k from public.companies x where x.id = p_target::bigint; exception when others then raise exception 'report_not_found'; end;
    if k.id is null then raise exception 'report_not_found'; end if;
    v_user := k.owner;
    v_snap := jsonb_build_object('name', k.name, 'members', (select count(*) from public.company_members m where m.company_id = k.id),
                                 'owner_name', (select x.display_name from public.profiles x where x.id = k.owner),
                                 'reporter_member', public.company_of(me) = k.id);
  else
    raise exception 'report_bad_kind';
  end if;

  insert into public.reports (reporter, target_kind, target_id, target_user, reason, note, snapshot)
  values (me, p_kind, p_target, v_user, p_reason, v_note, v_snap)
  on conflict (reporter, target_kind, target_id) do nothing;
  if not found then raise exception 'report_duplicate'; end if;
  return 'ok';
end $$;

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
             when 'company' then coalesce((select jsonb_build_object('name', x.name, 'exists', true,
                                    'members', (select count(*) from public.company_members m where m.company_id = x.id),
                                    'owner_name', (select p.display_name from public.profiles p where p.id = x.owner))
                                    from public.companies x where x.id::text = r.target_id), jsonb_build_object('exists', false))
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

-- Модератор и компания: «Переименовать» (имя станет «Компания №N») и «Распустить» (все выходят, ответы «Компания» → «Только я»).
-- Предупредить / ограничить — владельца компании (как и раньше — автора).
create or replace function public.mod_decide(p_report bigint, p_action text, p_note text default null, p_message text default null)
 returns text language plpgsql security definer set search_path to '' as $$
declare me uuid := auth.uid(); r public.reports%rowtype; v_note text := left(nullif(trim(coalesce(p_note, '')), ''), 500); u uuid;
begin
  if not public.is_moderator() then raise exception 'not_moderator'; end if;
  if p_action is null or p_action not in ('dismiss', 'hide', 'warn', 'restrict', 'company_rename', 'company_dissolve') then raise exception 'bad_action'; end if;
  select * into r from public.reports x where x.id = p_report for update;
  if not found then raise exception 'report_not_found'; end if;
  if p_action in ('warn', 'restrict') then
    if r.target_user is null then raise exception 'user_deleted'; end if;
    if r.target_user = me then raise exception 'mod_self'; end if;
    if exists (select 1 from public.profiles p where p.id = r.target_user and p.deleted_at is not null) then raise exception 'user_deleted'; end if;
  end if;
  if p_action in ('company_rename', 'company_dissolve') then
    if r.target_kind <> 'company' then raise exception 'bad_action'; end if;
    if not exists (select 1 from public.companies c where c.id::text = r.target_id) then raise exception 'company_not_found'; end if;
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
                                    case when r.target_kind = 'company' then 'Название или поведение твоей компании нарушает правила. Пожалуйста, будь аккуратнее.'
                                         else 'Твой ответ или комментарий нарушает правила. Пожалуйста, будь аккуратнее.' end), r.id, me);
  elsif p_action = 'restrict' then
    insert into public.user_restrictions (user_id, created_by, note) values (r.target_user, me, v_note)
    on conflict (user_id) do nothing;
  elsif p_action = 'company_rename' then
    update public.companies c set name = 'Компания №' || c.id where c.id::text = r.target_id;
  elsif p_action = 'company_dissolve' then
    for u in select m.user_id from public.company_members m where m.company_id::text = r.target_id order by m.joined_at desc loop
      perform public.company_drop_member(u);
    end loop;
    delete from public.companies c where c.id::text = r.target_id;
  end if;

  update public.reports x set status = case when p_action = 'dismiss' then 'dismissed' else 'actioned' end,
         resolved_at = now(), resolved_by = me
   where x.id = r.id
      or (p_action in ('hide', 'company_rename', 'company_dissolve') and x.status = 'open' and x.target_kind = r.target_kind and x.target_id = r.target_id);
  insert into public.moderation_log (moderator, action, report_id, target_user, target_kind, target_id, note)
  values (me, p_action, r.id, r.target_user, r.target_kind, r.target_id, v_note);
  return 'ok';
end $$;

-- ===== 9. Права =====
do $$
declare n text;
begin
  foreach n in array array['company_create(text)', 'company_rename(text)', 'company_new_link()', 'company_preview(text)', 'company_join(text)',
    'company_leave()', 'company_kick(uuid)', 'company_invite(uuid)', 'company_invite_cancel(uuid)', 'my_company_invites()',
    'company_invite_accept(bigint)', 'company_invite_decline(bigint)', 'my_company()', 'company_answers(integer,jsonb)',
    'my_profile_extra()', 'feed_answers(date,text,integer,jsonb)', 'set_default_visibility(text)', 'set_answer_visibility(bigint,text)',
    'report_content(text,text,text,text)', 'mod_reports(text)', 'mod_decide(bigint,text,text,text)'] loop
    execute format('revoke all on function public.%s from public, anon', n);
    execute format('grant execute on function public.%s to authenticated', n);
  end loop;
end $$;
