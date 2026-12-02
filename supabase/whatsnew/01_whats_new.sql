-- Миграция whatsnew_01_whats_new (02.12.2026): «Что нового» — записи об обновлениях и отметка «просмотрено» у каждого аккаунта.
--
-- * whats_new — записи (дата, версия, вид, заголовок, текст, скрыта). Пишет и правит только админ (функции whats_new_save /
--   whats_new_delete), читают вошедшие участники — только нескрытые, через whats_new_unseen(). Таблица сайту напрямую закрыта.
-- * Номер публикации seq: выдаётся, когда запись становится видимой (добавлена открытой или снята со «скрыта»), — триггер
--   whats_new_publish. Поэтому запись, сохранённая черновиком (скрытой) и опубликованная позже, или датированная задним числом,
--   дойдёт до всех, кто её не видел.
-- * whats_new_seen — у каждого аккаунта номер последней просмотренной публикации (last_id, сравнивается с seq). Ставит её только
--   сервер от имени самого человека (whats_new_mark_seen), значение только растёт — повторное «Понятно» ничего не ломает.
-- * Новый профиль (join_site) сразу получает «просмотрено всё, что уже есть» (триггер profiles_whats_new_seen) — новичок видит
--   только записи, вышедшие после регистрации. Нынешним профилям эта миграция ставит last_id = 0 — они увидят начальные записи
--   (whatsnew_02_initial) один раз. Данные старых таблиц не меняются.

create table if not exists public.whats_new (
  id bigint generated always as identity primary key,
  day date not null default public.today_tallinn(),
  version text not null default '' check (length(version) <= 20),
  kind text not null check (kind in ('new', 'changed', 'removed', 'stability')),
  title text not null check (length(btrim(title)) between 1 and 120),
  body text not null default '' check (length(body) <= 1000),
  hidden boolean not null default false,
  seq bigint,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz
);
alter table public.whats_new enable row level security;
revoke all on public.whats_new from public, anon, authenticated;
create sequence if not exists public.whats_new_seq;
revoke all on sequence public.whats_new_seq from public, anon, authenticated;

-- Номер публикации — когда запись становится видимой
create or replace function public.whats_new_publish()
 returns trigger language plpgsql security definer set search_path to '' as $$
begin
  if not new.hidden and (tg_op = 'INSERT' or old.hidden) then new.seq := nextval('public.whats_new_seq'); end if;
  if tg_op = 'UPDATE' and new.hidden is not distinct from old.hidden then new.seq := old.seq; end if;
  return new;
end $$;
revoke all on function public.whats_new_publish() from public, anon, authenticated;
drop trigger if exists whats_new_publish on public.whats_new;
create trigger whats_new_publish before insert or update on public.whats_new
  for each row execute function public.whats_new_publish();

create table if not exists public.whats_new_seen (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  last_id bigint not null default 0,
  seen_at timestamptz not null default now()
);
alter table public.whats_new_seen enable row level security;
revoke all on public.whats_new_seen from public, anon, authenticated;

-- Нынешние профили: увидят начальные записи один раз
insert into public.whats_new_seen (user_id, last_id) select p.id, 0 from public.profiles p on conflict (user_id) do nothing;

-- Новый профиль: всё, что уже есть, — просмотрено
create or replace function public.profiles_whats_new_seen()
 returns trigger language plpgsql security definer set search_path to '' as $$
begin
  insert into public.whats_new_seen (user_id, last_id)
  values (new.id, coalesce((select max(w.seq) from public.whats_new w), 0))
  on conflict (user_id) do nothing;
  return null;
end $$;
revoke all on function public.profiles_whats_new_seen() from public, anon, authenticated;
drop trigger if exists profiles_whats_new_seen on public.profiles;
create trigger profiles_whats_new_seen after insert on public.profiles
  for each row execute function public.profiles_whats_new_seen();

-- Непросмотренное: последние 30 нескрытых записей (новые сверху), сколько всего, до какого номера отмечать «Понятно»
create or replace function public.whats_new_unseen()
 returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare me uuid := auth.uid(); seen bigint; total integer; upto bigint; items jsonb;
begin
  if me is null or not public.is_member() then raise exception 'not_member'; end if;
  seen := coalesce((select s.last_id from public.whats_new_seen s where s.user_id = me), 0);
  select count(*)::integer, max(w.seq) into total, upto from public.whats_new w where w.seq > seen and not w.hidden;
  select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'day', x.day, 'version', x.version, 'kind', x.kind,
                                               'title', x.title, 'body', x.body) order by x.day desc, x.id), '[]'::jsonb)
    into items
    from (select w.* from public.whats_new w where w.seq > seen and not w.hidden order by w.day desc, w.id desc limit 30) x;
  return jsonb_build_object('items', items, 'total', coalesce(total, 0), 'upto', upto);
end $$;

-- «Понятно»: отметить просмотренным всё до номера публикации p_upto (только себе, только вверх, не дальше последней записи)
create or replace function public.whats_new_mark_seen(p_upto bigint)
 returns bigint language plpgsql security definer set search_path to '' as $$
declare me uuid := auth.uid(); top bigint; res bigint;
begin
  if me is null or not public.is_member() then raise exception 'not_member'; end if;
  top := least(coalesce(p_upto, 0), coalesce((select max(w.seq) from public.whats_new w), 0));
  insert into public.whats_new_seen as s (user_id, last_id, seen_at) values (me, greatest(top, 0), now())
  on conflict (user_id) do update set last_id = greatest(s.last_id, excluded.last_id),
                                      seen_at = case when excluded.last_id > s.last_id then now() else s.seen_at end
  returning s.last_id into res;
  return res;
end $$;

-- Админ: все записи (и скрытые)
create or replace function public.whats_new_admin_list()
 returns table (id bigint, day date, version text, kind text, title text, body text, hidden boolean, created_at timestamptz, updated_at timestamptz)
 language plpgsql stable security definer set search_path to '' as $$
begin
  if not public.is_admin() then raise exception 'not_admin'; end if;
  return query select w.id, w.day, w.version, w.kind, w.title, w.body, w.hidden, w.created_at, w.updated_at
    from public.whats_new w order by w.day desc, w.id;
end $$;

-- Админ: добавить (p_id пусто) или изменить запись; скрыть / показать — тем же p_hidden
create or replace function public.whats_new_save(p_id bigint, p_day date, p_version text, p_kind text, p_title text, p_body text, p_hidden boolean)
 returns bigint language plpgsql security definer set search_path to '' as $$
declare res bigint;
begin
  if not public.is_admin() then raise exception 'not_admin'; end if;
  if p_kind is null or p_kind not in ('new', 'changed', 'removed', 'stability') then raise exception 'bad_kind'; end if;
  if length(btrim(coalesce(p_title, ''))) = 0 then raise exception 'empty_title'; end if;
  if p_id is null then
    insert into public.whats_new (day, version, kind, title, body, hidden, created_by)
    values (coalesce(p_day, public.today_tallinn()), btrim(coalesce(p_version, '')), p_kind, btrim(p_title), btrim(coalesce(p_body, '')),
            coalesce(p_hidden, false), auth.uid())
    returning id into res;
  else
    update public.whats_new w
       set day = coalesce(p_day, w.day), version = btrim(coalesce(p_version, '')), kind = p_kind, title = btrim(p_title),
           body = btrim(coalesce(p_body, '')), hidden = coalesce(p_hidden, false), updated_at = now()
     where w.id = p_id
    returning w.id into res;
    if res is null then raise exception 'not_found'; end if;
  end if;
  return res;
end $$;

-- Админ: удалить запись
create or replace function public.whats_new_delete(p_id bigint)
 returns boolean language plpgsql security definer set search_path to '' as $$
begin
  if not public.is_admin() then raise exception 'not_admin'; end if;
  delete from public.whats_new w where w.id = p_id;
  return found;
end $$;

do $$
declare n text;
begin
  foreach n in array array['whats_new_unseen()', 'whats_new_mark_seen(bigint)', 'whats_new_admin_list()',
                           'whats_new_save(bigint, date, text, text, text, text, boolean)', 'whats_new_delete(bigint)'] loop
    execute format('revoke all on function public.%s from public, anon', n);
    execute format('grant execute on function public.%s to authenticated', n);
  end loop;
end $$;
