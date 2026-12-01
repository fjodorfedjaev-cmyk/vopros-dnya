-- Миграция invites_01: личные ссылки-приглашения и награда за приглашённых (шаг 4; 01.12.2026).
-- Старые аккаунты и данные не меняются. Экономика меняется только наградами ниже.
--
-- КАК УСТРОЕНО:
-- * У каждого участника — личная ссылка SITE_URL?invite=<код> (invite_links, код создаётся при первом запросе,
--   новый — не чаще раза в сутки, старый перестаёт работать). Ссылка компании (?company=<код>) — тоже приглашение,
--   пригласивший — владелец компании в момент регистрации.
-- * При регистрации код кладётся в данные аккаунта на сервере (raw_user_meta_data: invite / company), поэтому
--   почту можно подтвердить в другом браузере. Профиль создаёт только join_site: без приглашения (или общего кода,
--   если он включён в app_settings) участником не стать. По личной ссылке — сразу заявка в друзья пригласившему.
-- * invites: у нового аккаунта один пригласивший (invitee — первичный ключ), задаётся один раз при создании профиля.
-- * Награды (invite_rewards, первичный ключ (invitee, kind) — каждая строго один раз): когда приглашённый с подтверждённой
--   почтой ответил на вопрос дня в 2 разных дня — пригласившему монеты (app_settings.invite_reward_coins, книга монет
--   reason 'invite', ref 'invite:<id>' — уникальный), новичку — паки (app_settings.invite_newbie_packs).
--   Лимит наград на одного пригласившего — app_settings.invite_reward_limit (пусто — без лимита).
-- * Модератор может отключить награды человеку (invite_reward_blocks), это пишется в журнал.
-- * Общий код: app_settings.invite_code_enabled ('true' / 'false'); сам код в invite_codes не удаляется.
-- * Одноразовые почты: disposable_domains; с такой почтой профиль не создать. hook_before_user_created — «сторож»
--   для Supabase Auth (Authentication → Hooks → Before User Created): отклоняет регистрацию без приглашения и с такой почтой
--   ещё до письма. Включается в панели Supabase.

-- ===== 1. Настройки =====
insert into public.app_settings (key, value) values
  ('invite_reward_coins', '300'), ('invite_newbie_packs', '1'), ('invite_reward_limit', ''), ('invite_code_enabled', 'true')
on conflict (key) do nothing;

create or replace function public.setting_int(p_key text, p_default integer)
 returns integer language sql stable security definer set search_path to ''
as $$ select coalesce((select nullif(trim(s.value), '')::integer from public.app_settings s where s.key = p_key), p_default) $$;
revoke all on function public.setting_int(text, integer) from public, anon, authenticated;

create or replace function public.invite_code_enabled()
 returns boolean language sql stable security definer set search_path to ''
as $$ select coalesce((select s.value = 'true' from public.app_settings s where s.key = 'invite_code_enabled'), false) $$;
revoke all on function public.invite_code_enabled() from public, anon, authenticated;

-- ===== 2. Таблицы =====
create table if not exists public.invite_links (
  user_id uuid primary key references auth.users(id) on delete cascade,
  code text not null unique,
  created_at timestamptz not null default now()
);
alter table public.invite_links enable row level security;
revoke all on public.invite_links from anon, authenticated;

create table if not exists public.invites (
  invitee uuid primary key references auth.users(id) on delete cascade,   -- один пригласивший на аккаунт
  inviter uuid not null references auth.users(id) on delete cascade,
  via text not null check (via in ('link', 'company')),
  company_id bigint,
  created_at timestamptz not null default now(),
  checked_at timestamptz,          -- когда условие выполнено и награды розданы (или не положены)
  result text,                     -- что вышло: 'rewarded' / 'blocked' / 'limit' / 'inviter_gone' (у пригласившего); новичок — в invite_rewards
  check (invitee <> inviter)
);
create index if not exists invites_inviter on public.invites (inviter, created_at desc);
alter table public.invites enable row level security;
revoke all on public.invites from anon, authenticated;

create table if not exists public.invite_rewards (
  invitee uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in ('inviter_coins', 'newbie_packs')),
  user_id uuid not null,           -- кому выдано
  amount integer not null,
  given_at timestamptz not null default now(),
  primary key (invitee, kind)      -- каждая награда — строго один раз
);
alter table public.invite_rewards enable row level security;
revoke all on public.invite_rewards from anon, authenticated;

create table if not exists public.invite_reward_blocks (
  user_id uuid primary key references auth.users(id) on delete cascade,
  created_by uuid,
  note text,
  created_at timestamptz not null default now()
);
alter table public.invite_reward_blocks enable row level security;
revoke all on public.invite_reward_blocks from anon, authenticated;

create table if not exists public.disposable_domains (domain text primary key);
alter table public.disposable_domains enable row level security;
revoke all on public.disposable_domains from anon, authenticated;
insert into public.disposable_domains (domain) values
  ('mailinator.com'), ('guerrillamail.com'), ('guerrillamail.net'), ('guerrillamail.org'), ('guerrillamail.biz'), ('guerrillamail.de'),
  ('sharklasers.com'), ('grr.la'), ('guerrillamailblock.com'), ('pokemail.net'), ('spam4.me'), ('10minutemail.com'), ('10minutemail.net'),
  ('10minemail.com'), ('20minutemail.com'), ('temp-mail.org'), ('temp-mail.io'), ('tempmail.com'), ('tempmail.net'), ('tempmail.dev'),
  ('tempmailo.com'), ('tempmail.plus'), ('tempr.email'), ('tempinbox.com'), ('throwawaymail.com'), ('trashmail.com'), ('trashmail.de'),
  ('trashmail.net'), ('yopmail.com'), ('yopmail.net'), ('yopmail.fr'), ('cool.fr.nf'), ('jetable.fr.nf'), ('nospam.ze.tc'),
  ('getnada.com'), ('nada.email'), ('dispostable.com'), ('maildrop.cc'), ('mailnesia.com'), ('mintemail.com'), ('mohmal.com'),
  ('mytemp.email'), ('fakeinbox.com'), ('fakemail.net'), ('emailondeck.com'), ('spambox.us'), ('spamgourmet.com'), ('mailcatch.com'),
  ('mailpoof.com'), ('moakt.com'), ('emailfake.com'), ('email-fake.com'), ('generator.email'), ('inboxkitten.com'), ('dropmail.me'),
  ('10mail.org'), ('minuteinbox.com'), ('burnermail.io'), ('33mail.com'), ('anonbox.net'), ('mail.tm'), ('mail.gw'), ('tmail.ws'),
  ('tmpmail.org'), ('tmpmail.net'), ('tmpeml.com'), ('linshiyouxiang.net'), ('mailinator.net'), ('mailinator2.com'), ('discard.email'),
  ('discardmail.com'), ('einrot.com'), ('wegwerfmail.de'), ('wegwerfemail.de'), ('byom.de'), ('harakirimail.com'), ('mvrht.com'),
  ('vomoto.com'), ('crazymailing.com'), ('tempail.com'), ('fakemailgenerator.com'), ('armyspy.com'), ('cuvox.de'), ('dayrep.com'),
  ('einrot.de'), ('fleckens.hu'), ('gustr.com'), ('jourrapide.com'), ('rhyta.com'), ('superrito.com'), ('teleworm.us'), ('mailsac.com'),
  ('inbox.lv.fake'), ('spamdecoy.net'), ('trbvm.com'), ('kurzepost.de'), ('objectmail.com'), ('proxymail.eu'), ('rcpt.at'), ('trash-mail.at'),
  ('trashmail.at'), ('trashmail.me'), ('wh4f.org'), ('zetmail.com'), ('emltmp.com'), ('tempmailaddress.com'), ('easytrashmail.com'),
  ('mailtemp.info'), ('luxusmail.org'), ('owlymail.com'), ('mail7.io'), ('1secmail.com'), ('1secmail.net'), ('1secmail.org'),
  ('ezztt.com'), ('icznn.com'), ('vjuum.com'), ('laafd.com'), ('txcct.com'), ('rteet.com'), ('dpptd.com'), ('kzccv.com'), ('qiott.com'),
  ('wuuvo.com'), ('xojxe.com'), ('yoggm.com'), ('bheps.com'), ('dcctb.com'), ('mailto.plus'), ('fexpost.com'), ('fexbox.org'),
  ('mailbox.in.ua'), ('rover.info'), ('inpwa.com'), ('chitthi.in'), ('fextemp.com'), ('any.pink'), ('merepost.com')
on conflict do nothing;

create or replace function public.email_is_disposable(p_email text)
 returns boolean language sql stable security definer set search_path to ''
as $$
  select exists (select 1 from public.disposable_domains d
                  where lower(split_part(coalesce(p_email, ''), '@', 2)) = d.domain
                     or lower(split_part(coalesce(p_email, ''), '@', 2)) like '%.' || d.domain)
$$;
revoke all on function public.email_is_disposable(text) from public, anon, authenticated;

-- Лимиты: проверка чужого кода — 30 в час.
do $$ declare c text; begin
  for c in select conname from pg_constraint where conrelid = 'public.rate_log'::regclass and contype = 'c' loop
    execute format('alter table public.rate_log drop constraint %I', c);
  end loop;
end $$;
alter table public.rate_log add constraint rate_log_kind_check
  check (kind in ('friend_request', 'member_search', 'company_create', 'company_invite', 'company_code', 'invite_code'));

-- Книга монет: причина 'invite', одна запись на приглашённого.
do $$ declare d text; begin
  select pg_get_constraintdef(oid) into d from pg_constraint where conrelid = 'public.points_ledger'::regclass and conname = 'points_ledger_reason_check';
  if d is not null and position('''invite''' in d) = 0 then
    execute 'alter table public.points_ledger drop constraint points_ledger_reason_check';
    execute 'alter table public.points_ledger add constraint points_ledger_reason_check ' || replace(d, 'ARRAY[', 'ARRAY[''invite''::text, ');
  end if;
end $$;
create unique index if not exists points_ledger_invite_once on public.points_ledger (ref) where reason = 'invite';

-- Журнал модератора: отключить / вернуть награды за приглашения.
do $$ declare c text; begin
  for c in select conname from pg_constraint where conrelid = 'public.moderation_log'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%action%' loop
    execute format('alter table public.moderation_log drop constraint %I', c);
  end loop;
end $$;
alter table public.moderation_log add constraint moderation_log_action_check
  check (action in ('dismiss', 'hide', 'unhide', 'warn', 'restrict', 'unrestrict', 'company_rename', 'company_dissolve', 'invite_block', 'invite_unblock'));

-- ===== 3. Кто приглашает по коду =====
create or replace function public.invite_gen_code()
 returns text language plpgsql volatile security definer set search_path to ''
as $$
declare c text;
begin
  loop   -- 12 случайных знаков (48 бит), не по порядку
    c := left(replace(gen_random_uuid()::text, '-', ''), 12);
    exit when not exists (select 1 from public.invite_links x where x.code = c);
  end loop;
  return c;
end $$;
revoke all on function public.invite_gen_code() from public, anon, authenticated;

-- Пригласивший по коду: личная ссылка → её хозяин; ссылка компании → владелец. Удалённые не приглашают.
create or replace function public.invite_resolve(p_invite text, p_company text)
 returns table(inviter uuid, via text, company_id bigint)
 language sql stable security definer set search_path to ''
as $$
  select l.user_id, 'link'::text, null::bigint from public.invite_links l join public.profiles p on p.id = l.user_id
   where p_invite is not null and l.code = lower(trim(p_invite)) and p.deleted_at is null
  union all
  select c.owner, 'company'::text, c.id from public.companies c join public.profiles p on p.id = c.owner
   where p_invite is null and p_company is not null and c.join_code = lower(trim(p_company)) and p.deleted_at is null
  limit 1
$$;
revoke all on function public.invite_resolve(text, text) from public, anon, authenticated;

-- Приглашение, сохранённое при регистрации (на сервере), или — если его нет — из адреса в этом браузере.
create or replace function public.invite_of_signup(p_invite text, p_company text)
 returns table(invite text, company text)
 language sql stable security definer set search_path to ''
as $$
  select case when u.raw_user_meta_data ? 'invite' or u.raw_user_meta_data ? 'company' then nullif(u.raw_user_meta_data->>'invite', '') else nullif(trim(p_invite), '') end,
         case when u.raw_user_meta_data ? 'invite' or u.raw_user_meta_data ? 'company' then nullif(u.raw_user_meta_data->>'company', '') else nullif(trim(p_company), '') end
    from auth.users u where u.id = auth.uid()
$$;
revoke all on function public.invite_of_signup(text, text) from public, anon, authenticated;

-- ===== 4. Регистрация: создать профиль только по приглашению =====
-- Экран «Почти готово»: кто пригласил (или что приглашения нет). Вызывает вошедший без профиля.
create or replace function public.invite_signup_info(p_invite text default null, p_company text default null)
 returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare s record; r record;
begin
  if auth.uid() is null then raise exception 'not_signed_in'; end if;
  select * into s from public.invite_of_signup(p_invite, p_company);
  select * into r from public.invite_resolve(s.invite, s.company);
  return jsonb_build_object('has_invite', r.inviter is not null, 'had_code', s.invite is not null or s.company is not null,
    'via', r.via, 'inviter_name', (select p.display_name from public.profiles p where p.id = r.inviter),
    'company_name', (select c.name from public.companies c where c.id = r.company_id),
    'company_code', case when r.via = 'company' then lower(trim(s.company)) end);
end $$;

create or replace function public.join_site(p_name text, p_color text default '#12806F', p_zodiac text default null,
                                             p_invite text default null, p_company text default null, p_code text default null)
 returns jsonb language plpgsql security definer set search_path to '' as $$
declare me uuid := auth.uid(); u record; s record; r record;
begin
  if me is null then raise exception 'not_signed_in'; end if;
  if exists (select 1 from public.profiles p where p.id = me) then raise exception 'already_joined'; end if;
  if char_length(trim(coalesce(p_name, ''))) < 1 then raise exception 'bad_name'; end if;
  select x.email, x.email_confirmed_at into u from auth.users x where x.id = me;
  if u.email_confirmed_at is null then raise exception 'email_not_confirmed'; end if;
  if public.email_is_disposable(u.email) then raise exception 'email_disposable'; end if;
  select * into s from public.invite_of_signup(p_invite, p_company);
  select * into r from public.invite_resolve(s.invite, s.company);
  if r.inviter is null then
    if not (public.invite_code_enabled()
            and exists (select 1 from public.invite_codes c where lower(c.code) = lower(trim(coalesce(p_code, ''))))) then
      raise exception '%', case when s.invite is not null or s.company is not null then 'invite_not_found'
                                when nullif(trim(coalesce(p_code, '')), '') is not null then 'bad_code' else 'invite_required' end;
    end if;
  end if;
  if r.inviter = me then raise exception 'invite_self'; end if;
  insert into public.profiles (id, display_name, color, zodiac)
  values (me, left(trim(p_name), 40), coalesce(p_color, '#12806F'), p_zodiac);
  if r.inviter is not null then
    insert into public.invites (invitee, inviter, via, company_id) values (me, r.inviter, r.via, r.company_id) on conflict (invitee) do nothing;
    if r.via = 'link' then
      insert into public.friend_requests (sender, receiver) values (me, r.inviter) on conflict do nothing;
    end if;
  end if;
  return jsonb_build_object('inviter_name', (select p.display_name from public.profiles p where p.id = r.inviter), 'via', r.via,
                            'company_code', case when r.via = 'company' then lower(trim(s.company)) end);
end $$;

-- Старый способ (кэш старой версии сайта): только общий код и только если он включён.
create or replace function public.join_with_code(p_code text, p_name text, p_color text default '#12806F', p_zodiac text default null)
 returns void language plpgsql security definer set search_path to '' as $$
begin
  perform public.join_site(p_name, p_color, p_zodiac, null, null, p_code);
end $$;

-- ===== 5. Моя ссылка и мои приглашённые =====
create or replace function public.my_invite()
 returns jsonb language plpgsql security definer set search_path to '' as $$
declare me uuid := auth.uid(); l public.invite_links%rowtype;
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  select * into l from public.invite_links x where x.user_id = me;
  if l.user_id is null then
    insert into public.invite_links (user_id, code) values (me, public.invite_gen_code()) on conflict (user_id) do nothing;
    select * into l from public.invite_links x where x.user_id = me;
  end if;
  return jsonb_build_object('code', l.code, 'next_change_at', l.created_at + interval '24 hours',
    'reward_coins', public.setting_int('invite_reward_coins', 300), 'newbie_packs', public.setting_int('invite_newbie_packs', 1),
    'blocked', exists (select 1 from public.invite_reward_blocks b where b.user_id = me),
    'pending', (select count(*) from auth.users u where u.raw_user_meta_data->>'invite' = l.code and u.created_at > now() - interval '14 days'
                  and not exists (select 1 from public.profiles p where p.id = u.id)),
    'items', (select coalesce(jsonb_agg(jsonb_build_object('user_id', i.invitee, 'name', p.display_name, 'color', p.color, 'avatar', p.avatar,
                 'tag', p.tag, 'created_at', i.created_at, 'via', i.via, 'deleted', p.deleted_at is not null,
                 'days', (select count(distinct a.day) from public.answers a where a.user_id = i.invitee and a.kind = 'question'),
                 'result', i.result, 'coins', (select w.amount from public.invite_rewards w where w.invitee = i.invitee and w.kind = 'inviter_coins'))
                 order by i.created_at desc), '[]'::jsonb)
                from public.invites i join public.profiles p on p.id = i.invitee
               where i.inviter = me and (p.deleted_at is not null or public.can_see(i.invitee))));
end $$;

-- Новая ссылка — не чаще раза в сутки; старая перестаёт работать.
create or replace function public.invite_new_code()
 returns text language plpgsql security definer set search_path to '' as $$
declare me uuid := auth.uid(); c text := public.invite_gen_code();
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  perform pg_advisory_xact_lock(hashtext('invite-link:' || me::text));
  if exists (select 1 from public.invite_links x where x.user_id = me and x.created_at > now() - interval '24 hours') then
    raise exception 'invite_change_limit';
  end if;
  insert into public.invite_links (user_id, code, created_at) values (me, c, now())
  on conflict (user_id) do update set code = excluded.code, created_at = excluded.created_at;
  return c;
end $$;

-- Участник открыл чужую ссылку: кто зовёт (для «Добавить в друзья»). Не чаще 30 проверок в час.
create or replace function public.invite_preview(p_code text)
 returns jsonb language plpgsql security definer set search_path to '' as $$
declare me uuid := auth.uid(); n integer; r record;
begin
  if not public.is_member() then raise exception 'not_member'; end if;
  select count(*) into n from public.rate_log l where l.user_id = me and l.kind = 'invite_code' and l.created_at > now() - interval '1 hour';
  if n >= 30 then raise exception 'code_limit'; end if;
  insert into public.rate_log (user_id, kind) values (me, 'invite_code');
  select * into r from public.invite_resolve(p_code, null);
  if r.inviter is null or public.is_blocked(me, r.inviter) then raise exception 'invite_not_found'; end if;
  return jsonb_build_object('user_id', r.inviter, 'me', r.inviter = me, 'state', public.friend_state(r.inviter),
    'name', (select p.display_name from public.profiles p where p.id = r.inviter),
    'color', (select p.color from public.profiles p where p.id = r.inviter),
    'avatar', (select p.avatar from public.profiles p where p.id = r.inviter));
end $$;

-- Новичок: прогресс до подарка.
create or replace function public.my_invite_progress()
 returns jsonb language sql stable security definer set search_path to '' as $$
  select case when i.invitee is null then null else jsonb_build_object(
    'inviter_name', (select p.display_name from public.profiles p where p.id = i.inviter),
    'days', (select count(distinct a.day) from public.answers a where a.user_id = i.invitee and a.kind = 'question'),
    'need', 2, 'packs', public.setting_int('invite_newbie_packs', 1),
    'answered_today', exists (select 1 from public.answers a where a.user_id = i.invitee and a.kind = 'question' and a.day = public.today_tallinn()),
    'rewarded', (select w.amount from public.invite_rewards w where w.invitee = i.invitee and w.kind = 'newbie_packs'),
    'rewarded_at', (select w.given_at from public.invite_rewards w where w.invitee = i.invitee and w.kind = 'newbie_packs'),
    'checked', i.checked_at is not null) end
    from (select 1) one left join public.invites i on i.invitee = auth.uid()
   where public.is_member()
$$;

-- ===== 6. Награды: только база, строго один раз =====
create or replace function public.invite_grant_packs(p_user uuid, p_n integer)
 returns void language plpgsql security definer set search_path to '' as $$
declare pid integer; ns integer; nid bigint; i integer;
begin
  if p_n is null or p_n < 1 then return; end if;
  select c.id into pid from public.cards c join public.card_series s on s.id = c.series_id where c.rarity = 'pack' order by s.id desc limit 1;
  if pid is null then return; end if;
  perform pg_advisory_xact_lock(hashtext('cards:pack:' || (select c.series_id from public.cards c where c.id = pid)::text));
  for i in 1 .. p_n loop
    select coalesce(max(k.serial), 0) + 1 into ns from public.card_copies k where k.card_id = pid;
    insert into public.card_copies (card_id, serial, state, owner_id, obtained_at) values (pid, ns, 'owned', p_user, now()) returning id into nid;
    update public.cards c set copies = greatest(c.copies + 1, ns) where c.id = pid;
    insert into public.card_events (copy_id, kind, to_user) values (nid, 'grant', p_user);
  end loop;
end $$;
revoke all on function public.invite_grant_packs(uuid, integer) from public, anon, authenticated;

-- Проверить приглашённого и, если условие выполнено, раздать награды. Повторный вызов ничего не меняет.
create or replace function public.invite_check_reward(p_invitee uuid)
 returns text language plpgsql security definer set search_path to '' as $$
declare i public.invites%rowtype; coins integer; packs integer; lim integer; given integer; res text; inv_ok boolean;
begin
  select * into i from public.invites x where x.invitee = p_invitee for update;
  if not found or i.checked_at is not null then return coalesce(i.result, 'none'); end if;
  if not exists (select 1 from public.profiles p where p.id = p_invitee and p.deleted_at is null) then return 'invitee_gone'; end if;
  if (select u.email_confirmed_at from auth.users u where u.id = p_invitee) is null then return 'wait_email'; end if;
  if (select count(distinct a.day) from public.answers a where a.user_id = p_invitee and a.kind = 'question') < 2 then return 'wait_answers'; end if;

  coins := public.setting_int('invite_reward_coins', 300);
  packs := public.setting_int('invite_newbie_packs', 1);
  lim := public.setting_int('invite_reward_limit', null);
  -- новичку
  if not exists (select 1 from public.invite_reward_blocks b where b.user_id = p_invitee) and packs > 0 then
    insert into public.invite_rewards (invitee, kind, user_id, amount) values (p_invitee, 'newbie_packs', p_invitee, packs) on conflict do nothing;
    if found then perform public.invite_grant_packs(p_invitee, packs); end if;
  end if;
  -- пригласившему
  perform pg_advisory_xact_lock(hashtext('points:' || i.inviter::text));
  select count(*) into given from public.invite_rewards w join public.invites x on x.invitee = w.invitee
   where w.kind = 'inviter_coins' and x.inviter = i.inviter;
  inv_ok := exists (select 1 from public.profiles p where p.id = i.inviter and p.deleted_at is null);
  if not inv_ok then res := 'inviter_gone';
  elsif exists (select 1 from public.invite_reward_blocks b where b.user_id = i.inviter) then res := 'blocked';
  elsif lim is not null and given >= lim then res := 'limit';
  elsif coins <= 0 then res := 'no_reward';
  else
    insert into public.invite_rewards (invitee, kind, user_id, amount) values (p_invitee, 'inviter_coins', i.inviter, coins) on conflict do nothing;
    if found then
      insert into public.points_ledger (user_id, amount, reason, ref) values (i.inviter, coins, 'invite', 'invite:' || p_invitee) on conflict do nothing;
    end if;
    res := 'rewarded';
  end if;
  update public.invites x set checked_at = now(), result = res where x.invitee = p_invitee;
  return res;
end $$;
revoke all on function public.invite_check_reward(uuid) from public, anon, authenticated;

-- Ответ на вопрос дня — проверить приглашение (ошибка награды не мешает сохранить ответ).
create or replace function public.answers_invite_reward()
 returns trigger language plpgsql security definer set search_path to '' as $$
begin
  if new.kind = 'question' and exists (select 1 from public.invites i where i.invitee = new.user_id and i.checked_at is null) then
    begin
      perform public.invite_check_reward(new.user_id);
    exception when others then
      raise warning 'invite_check_reward: %', sqlerrm;
    end;
  end if;
  return new;
end $$;
revoke all on function public.answers_invite_reward() from public, anon, authenticated;
drop trigger if exists answers_invite_reward on public.answers;
create trigger answers_invite_reward after insert on public.answers for each row execute function public.answers_invite_reward();

-- Мой номер, настройки, компания, подарок новичку — для сайта.
create or replace function public.my_profile_extra()
 returns jsonb language sql stable security definer set search_path to '' as $$
  select jsonb_build_object('tag', p.tag, 'answer_visibility', p.answer_visibility, 'visibility_chosen', p.visibility_chosen,
                            'legacy', public.is_legacy(p.id),
                            'company', (select jsonb_build_object('id', c.id, 'name', c.name, 'is_owner', c.owner = p.id)
                                          from public.companies c where c.id = public.company_of(p.id)),
                            'company_invites', (select count(*) from public.company_invites i where i.user_id = p.id),
                            'invite', public.my_invite_progress())
    from public.profiles p where p.id = auth.uid()
$$;

-- ===== 7. Модератор: приглашения и отключение наград =====
create or replace function public.mod_invites(p_limit integer default 200)
 returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare v jsonb;
begin
  if not public.is_moderator() then raise exception 'not_moderator'; end if;
  select coalesce(jsonb_agg(row_to_json(t)::jsonb order by t.created_at desc), '[]'::jsonb) into v from (
    select i.created_at, i.via, i.result, i.checked_at, i.inviter, i.invitee,
           (select p.display_name from public.profiles p where p.id = i.inviter) as inviter_name,
           (select p.display_name from public.profiles p where p.id = i.invitee) as invitee_name,
           (select p.deleted_at is not null from public.profiles p where p.id = i.invitee) as invitee_deleted,
           (select count(distinct a.day) from public.answers a where a.user_id = i.invitee and a.kind = 'question') as days,
           (select w.amount from public.invite_rewards w where w.invitee = i.invitee and w.kind = 'inviter_coins') as coins,
           (select w.amount from public.invite_rewards w where w.invitee = i.invitee and w.kind = 'newbie_packs') as packs,
           exists (select 1 from public.invite_reward_blocks b where b.user_id = i.inviter) as inviter_blocked,
           exists (select 1 from public.invite_reward_blocks b where b.user_id = i.invitee) as invitee_blocked
      from public.invites i order by i.created_at desc limit greatest(1, least(coalesce(p_limit, 200), 1000))
  ) t;
  return jsonb_build_object('items', v,
    'blocked', (select coalesce(jsonb_agg(jsonb_build_object('user_id', b.user_id, 'name', p.display_name, 'since', b.created_at, 'note', b.note)
                  order by b.created_at desc), '[]'::jsonb) from public.invite_reward_blocks b left join public.profiles p on p.id = b.user_id),
    'reward_coins', public.setting_int('invite_reward_coins', 300), 'newbie_packs', public.setting_int('invite_newbie_packs', 1),
    'limit', public.setting_int('invite_reward_limit', null), 'code_enabled', public.invite_code_enabled());
end $$;

create or replace function public.mod_invite_block(p_user uuid, p_note text default null)
 returns text language plpgsql security definer set search_path to '' as $$
begin
  if not public.is_moderator() then raise exception 'not_moderator'; end if;
  if p_user is null or not exists (select 1 from public.profiles p where p.id = p_user) then raise exception 'user_not_found'; end if;
  insert into public.invite_reward_blocks (user_id, created_by, note) values (p_user, auth.uid(), left(nullif(trim(coalesce(p_note, '')), ''), 500))
  on conflict (user_id) do nothing;
  if not found then raise exception 'already_blocked'; end if;
  insert into public.moderation_log (moderator, action, target_user, target_kind, target_id, note)
  values (auth.uid(), 'invite_block', p_user, 'profile', p_user::text, left(nullif(trim(coalesce(p_note, '')), ''), 500));
  return 'ok';
end $$;

create or replace function public.mod_invite_unblock(p_user uuid, p_note text default null)
 returns text language plpgsql security definer set search_path to '' as $$
begin
  if not public.is_moderator() then raise exception 'not_moderator'; end if;
  delete from public.invite_reward_blocks b where b.user_id = p_user;
  if not found then raise exception 'not_blocked'; end if;
  insert into public.moderation_log (moderator, action, target_user, target_kind, target_id, note)
  values (auth.uid(), 'invite_unblock', p_user, 'profile', p_user::text, left(nullif(trim(coalesce(p_note, '')), ''), 500));
  return 'ok';
end $$;

-- ===== 8. «Сторож» регистрации для Supabase Auth (включается в панели: Authentication → Hooks → Before User Created) =====
create or replace function public.hook_before_user_created(event jsonb)
 returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare em text := event->'user'->>'email'; md jsonb := coalesce(event->'user'->'user_metadata', event->'user'->'raw_user_meta_data', '{}'::jsonb);
begin
  if public.email_is_disposable(em) then
    return jsonb_build_object('error', jsonb_build_object('http_code', 400, 'message', 'Временная почта не подходит. Укажи обычную почту.'));
  end if;
  if not public.invite_code_enabled()
     and not exists (select 1 from public.invite_resolve(nullif(md->>'invite', ''), nullif(md->>'company', ''))) then
    return jsonb_build_object('error', jsonb_build_object('http_code', 403, 'message', 'Нужно приглашение от участника.'));
  end if;
  return '{}'::jsonb;
end $$;
revoke all on function public.hook_before_user_created(jsonb) from public, anon, authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'supabase_auth_admin') then
    execute 'grant execute on function public.hook_before_user_created(jsonb) to supabase_auth_admin';
  end if;
end $$;

-- ===== 9. Удаление аккаунта: личная ссылка перестаёт работать =====
create or replace function public.profiles_deleted_cleanup()
 returns trigger language plpgsql security definer set search_path to ''
as $$
begin
  if new.deleted_at is not null and old.deleted_at is null then
    delete from public.friendships f where f.user_a = new.id or f.user_b = new.id;
    delete from public.friend_requests r where r.sender = new.id or r.receiver = new.id;
    perform public.company_drop_member(new.id);
    delete from public.company_invites i where i.user_id = new.id or i.inviter = new.id;
    delete from public.invite_links l where l.user_id = new.id;
  end if;
  return new;
end $$;

-- ===== 10. Права =====
do $$
declare n text;
begin
  foreach n in array array['invite_signup_info(text,text)', 'join_site(text,text,text,text,text,text)', 'join_with_code(text,text,text,text)',
    'my_invite()', 'invite_new_code()', 'invite_preview(text)', 'my_invite_progress()', 'my_profile_extra()',
    'mod_invites(integer)', 'mod_invite_block(uuid,text)', 'mod_invite_unblock(uuid,text)'] loop
    execute format('revoke all on function public.%s from public, anon', n);
    execute format('grant execute on function public.%s to authenticated', n);
  end loop;
end $$;
