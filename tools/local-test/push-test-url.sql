-- ТОЛЬКО ДЛЯ ТЕСТОВОГО ПРОЕКТА (vopros-dnya-test), НИКОГДА НЕ НА РАБОЧИЙ.
-- На рабочей базе push_call зовёт функцию push рабочего проекта. На тестовом — пусть зовёт свою (выложена отдельно),
-- иначе тестовые вызовы уходили бы на рабочий проект (он их отбивает: другой секрет). Тело — как на рабочей базе, кроме адреса.
create or replace function public.push_call(p_payload jsonb)
 returns void language plpgsql security definer set search_path to '' as $function$
declare s text;
begin
  if p_payload ->> 'type' in ('durak', 'poker') then return; end if;
  s := public.push_hook_secret();
  if s is null then return; end if;
  perform net.http_post(
    url := 'https://ksrewvctbxmyuppigmbx.supabase.co/functions/v1/push',
    body := p_payload,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-hook-secret', s),
    timeout_milliseconds := 10000
  );
end $function$;
