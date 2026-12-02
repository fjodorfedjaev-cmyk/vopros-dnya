-- Миграция security_03_rate_log_purge (02.12.2026): служебные отметки для лимитов (rate_log) хранятся не дольше 30 дней.
-- В rate_log — кто и когда сделал действие с ограничением: поиск по номеру (30 в час), заявка в друзья (20 в сутки),
-- создание компании (3 в сутки), приглашение в компанию (20 в сутки), проверка ссылки компании и ссылки-приглашения (30 в час).
-- Все лимиты считают не дальше 24 часов назад, поэтому отметки старше 30 дней ни на что не влияют.
-- Срок — app_settings.rate_log_keep_days (30); расписание pg_cron «rate-log-purge» раз в сутки.

insert into public.app_settings (key, value) values ('rate_log_keep_days', '30') on conflict (key) do nothing;

create or replace function public.rate_log_purge()
 returns integer language plpgsql security definer set search_path to '' as $$
declare days integer; n integer;
begin
  days := greatest(2, coalesce((select value::integer from public.app_settings where key = 'rate_log_keep_days'), 30));
  delete from public.rate_log where created_at < now() - make_interval(days => days);
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public.rate_log_purge() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'rate-log-purge') then perform cron.unschedule('rate-log-purge'); end if;
  perform cron.schedule('rate-log-purge', '23 3 * * *', 'select public.rate_log_purge()');
end $$;

-- Сразу убрать то, что уже старше срока
select public.rate_log_purge();
