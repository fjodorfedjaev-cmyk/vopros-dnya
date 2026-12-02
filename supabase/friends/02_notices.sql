-- Миграция friends_02_notices (02.12.2026): заявка в друзья — плашка при входе и пуш.
--
-- * Плашка: friend_notices() — входящие заявки, которые человек ещё не видел (friend_requests.seen_at пусто); отправитель
--   не удалён, не ограничен, нет блокировки ни в одну сторону (can_see). «Понятно» / переход во «Друзья» — friend_notices_seen().
-- * Пуш: сразу после заявки (триггер), только если у получателя включены уведомления (есть активная подписка), нет блокировки,
--   отправитель не ограничен. Одной паре «кто → кому» — не больше одного пуша вообще (friend_push_log): повторная заявка
--   после отмены второй пуш не шлёт. Функция push перед отправкой ещё раз проверяет, что заявка жива (push_friend_info) —
--   отменённая сразу заявка пуш не шлёт. Лимит 20 заявок в сутки — как был (friend_request).

alter table public.friend_requests add column if not exists seen_at timestamptz;

create table if not exists public.friend_push_log (
  sender uuid not null,
  receiver uuid not null,
  sent_at timestamptz not null default now(),
  primary key (sender, receiver)
);
alter table public.friend_push_log enable row level security;
revoke all on public.friend_push_log from public, anon, authenticated;

-- Можно ли сейчас говорить получателю об этой заявке
create or replace function public.friend_notice_ok(p_sender uuid, p_receiver uuid)
 returns boolean language sql stable security definer set search_path to ''
as $$
  select exists (select 1 from public.friend_requests r where r.sender = p_sender and r.receiver = p_receiver)
     and not public.is_blocked(p_sender, p_receiver)
     and not public.user_is_restricted(p_sender)
     and exists (select 1 from public.profiles p where p.id = p_sender and p.deleted_at is null)
     and exists (select 1 from public.profiles p where p.id = p_receiver and p.deleted_at is null)
$$;
revoke all on function public.friend_notice_ok(uuid, uuid) from public, anon, authenticated;

-- Пуш о заявке (из триггера): один раз на пару, только при включённых уведомлениях
create or replace function public.friend_request_push()
 returns trigger language plpgsql security definer set search_path to '' as $$
begin
  if not public.friend_notice_ok(new.sender, new.receiver) then return null; end if;
  if not exists (select 1 from public.push_subscriptions ps where ps.user_id = new.receiver and ps.active) then return null; end if;
  insert into public.friend_push_log (sender, receiver) values (new.sender, new.receiver) on conflict do nothing;
  if not found then return null; end if;
  perform public.push_call(jsonb_build_object('type', 'friend', 'sender', new.sender, 'receiver', new.receiver));
  return null;
end $$;
revoke all on function public.friend_request_push() from public, anon, authenticated;
drop trigger if exists friend_requests_push on public.friend_requests;
create trigger friend_requests_push after insert on public.friend_requests
  for each row execute function public.friend_request_push();

-- Для функции push: кому и от кого (пусто — заявки уже нет, блокировка или ограничение)
create or replace function public.push_friend_info(p_sender uuid, p_receiver uuid)
 returns table (receiver uuid, sender_name text) language sql stable security definer set search_path to ''
as $$
  select p_receiver, coalesce(p.display_name, 'Кто-то')
    from public.profiles p
   where p.id = p_sender and public.friend_notice_ok(p_sender, p_receiver)
$$;
revoke all on function public.push_friend_info(uuid, uuid) from public, anon, authenticated;

-- Плашка при входе: новые входящие заявки (ещё не видел)
create or replace function public.friend_notices()
 returns table (sender uuid, name text, color text, avatar text, created_at timestamptz) language sql stable security definer set search_path to ''
as $$
  select r.sender, p.display_name, p.color, p.avatar, r.created_at
    from public.friend_requests r join public.profiles p on p.id = r.sender
   where r.receiver = auth.uid() and r.seen_at is null and public.is_member()
     and public.friend_notice_ok(r.sender, r.receiver) and public.can_see(r.sender)
   order by r.created_at desc
   limit 20
$$;

create or replace function public.friend_notices_seen()
 returns integer language sql security definer set search_path to ''
as $$
  with u as (update public.friend_requests r set seen_at = now() where r.receiver = auth.uid() and r.seen_at is null and public.is_member() returning 1)
  select count(*)::integer from u
$$;

do $$
declare n text;
begin
  foreach n in array array['friend_notices()', 'friend_notices_seen()'] loop
    execute format('revoke all on function public.%s from public, anon', n);
    execute format('grant execute on function public.%s to authenticated', n);
  end loop;
end $$;
