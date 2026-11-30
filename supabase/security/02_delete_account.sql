-- Миграция security_02_delete_account: удаление аккаунта обезличиванием.
--
-- Что происходит при удалении:
--   стирается личное — почта, пароль, имя, аватар, цвет, знак, подписки на уведомления; вход в аккаунт закрыт навсегда;
--   ВСЁ игровое остаётся как было — ответы, монеты, карточки, лоты и заявки в Лавке, история сделок, игры:
--   у других людей ничего не меняется. Вместо имени показывается «Удалённый участник».
--   Почта освобождается: с ней можно зарегистрироваться заново (это будет новый аккаунт).
-- Человек, который зарегистрировался, но так и не ввёл код приглашения (данных нет), удаляется полностью.

alter table public.profiles add column if not exists deleted_at timestamptz;

-- Удалённый участник больше не «участник»: его старый токен (живёт до часа) сразу перестаёт работать.
create or replace function public.is_member()
 returns boolean
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  select exists (select 1 from public.profiles where id = auth.uid() and deleted_at is null)
$function$;

-- Сидит ли человек в незаконченной игре (тогда сначала выйти — чтобы его ставка и фишки не зависли).
create or replace function public.account_busy(p_user uuid)
 returns boolean
 language sql
 stable security definer
 set search_path to ''
as $function$
  select exists (select 1 from public.poker_seats s join public.poker_tables t on t.id = s.table_id
                  where s.user_id = p_user and s.left_at is null and t.status <> 'closed')
      or exists (select 1 from public.durak_players p join public.durak_rooms r on r.id = p.room_id
                  where p.user_id = p_user and r.status not in ('finished', 'cancelled') and p.place is null and p.out_kind is null)
      or exists (select 1 from public.bluff_players p join public.bluff_rooms r on r.id = p.room_id
                  where p.user_id = p_user and r.status not in ('finished', 'cancelled') and p.place is null and p.out_kind is null)
      or exists (select 1 from public.sector_duels d
                  where (d.p1 = p_user or d.p2 = p_user) and d.status in ('open', 'invited', 'accepted', 'playing'))
$function$;
revoke all on function public.account_busy(uuid) from public, anon, authenticated;

-- Само обезличивание. Вызывают только delete_my_account и delete_account_by_email.
create or replace function public.account_wipe(p_user uuid)
 returns text
 language plpgsql
 security definer
 set search_path to ''
as $function$
begin
  if p_user is null then raise exception 'no_user'; end if;
  if exists (select 1 from public.admins where user_id = p_user) then raise exception 'admin_account'; end if;
  if public.account_busy(p_user) then raise exception 'busy_games'; end if;
  perform pg_advisory_xact_lock(hashtext('points:' || p_user::text));

  -- Не вступал в компанию — данных нет, удаляем аккаунт целиком.
  if not exists (select 1 from public.profiles where id = p_user) then
    delete from auth.users where id = p_user;
    return 'deleted';
  end if;

  update public.profiles
     set display_name = 'Удалённый участник', avatar = null, color = '#5B6770', zodiac = null,
         deleted_at = coalesce(deleted_at, now())
   where id = p_user;
  update public.suggestions set show_author = false where user_id = p_user and show_author;
  delete from public.push_subscriptions where user_id = p_user;
  delete from public.push_state where user_id = p_user;

  update auth.users
     set email = 'deleted-' || p_user::text || '@deleted.invalid',
         phone = null,
         encrypted_password = '',
         raw_user_meta_data = jsonb_build_object('deleted', true),
         banned_until = '2999-01-01 00:00:00+00',
         email_change = '', email_change_token_new = '', email_change_token_current = '',
         confirmation_token = '', recovery_token = '', reauthentication_token = '',
         updated_at = now()
   where id = p_user;
  delete from auth.identities where user_id = p_user;
  delete from auth.mfa_factors where user_id = p_user;
  delete from auth.one_time_tokens where user_id = p_user;
  delete from auth.refresh_tokens where user_id = p_user::text;
  delete from auth.sessions where user_id = p_user;
  return 'anonymized';
end $function$;
revoke all on function public.account_wipe(uuid) from public, anon, authenticated;

-- Кнопка «Удалить аккаунт» в Профиле.
create or replace function public.delete_my_account()
 returns text
 language plpgsql
 security definer
 set search_path to ''
as $function$
begin
  if auth.uid() is null then raise exception 'not_signed_in'; end if;
  return public.account_wipe(auth.uid());
end $function$;
revoke all on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;

-- Удаление по письму (человек написал на почту для связи). Запускает владелец в Supabase → SQL Editor:
--   select public.delete_account_by_email('адрес@почта');
-- С сайта эту функцию вызвать нельзя.
create or replace function public.delete_account_by_email(p_email text)
 returns text
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare uid uuid;
begin
  select id into uid from auth.users where lower(email) = lower(trim(p_email));
  if uid is null then raise exception 'no_user'; end if;
  return public.account_wipe(uid);
end $function$;
revoke all on function public.delete_account_by_email(text) from public, anon, authenticated;
