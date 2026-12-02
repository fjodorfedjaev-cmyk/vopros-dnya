-- Автоочистка rate_log (security_03) и мини-профиль без номеров копий (members_03): самоотменяющийся тест (база Supabase).
-- В конце падает — всё откатывается.
do $test$
declare res text := ''; t text; n integer; u uuid := gen_random_uuid(); v uuid; sh jsonb;
begin
  insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  values ('00000000-0000-0000-0000-000000000000', u, 'authenticated', 'authenticated', 'rl-' || left(u::text, 8) || '@test.invalid', 'x', now(), now(), now(), '{}', '{}');
  insert into public.profiles (id, display_name, color) values (u, 'Тест лимитов', '#12806F');

  -- 1. Старше 30 дней — стирается, свежие — остаются (и лимит за сутки считает их как раньше)
  insert into public.rate_log (user_id, kind, created_at) values
    (u, 'member_search', now() - interval '31 days'), (u, 'friend_request', now() - interval '40 days'),
    (u, 'friend_request', now() - interval '29 days'), (u, 'friend_request', now() - interval '1 hour');
  n := public.rate_log_purge();
  res := res || case when n >= 2 and (select count(*) from public.rate_log where user_id = u) = 2
      and (select count(*) from public.rate_log where user_id = u and created_at > now() - interval '24 hours') = 1
    then E'ok   1 старше 30 дней стёрто (' || n || E'), моложе — осталось, суточный счёт не изменился\n' else E'FAIL 1 ' || n || E'\n' end;

  -- 2. Расписание раз в сутки; срок из настроек (меньше 2 дней не бывает)
  update public.app_settings set value = '0' where key = 'rate_log_keep_days';
  perform public.rate_log_purge();
  res := res || case when exists (select 1 from cron.job where jobname = 'rate-log-purge' and schedule = '23 3 * * *' and command ilike '%rate_log_purge%')
      and (select count(*) from public.rate_log where user_id = u) = 1
    then E'ok   2 расписание rate-log-purge раз в сутки; срок «0» = минимум 2 дня: осталась только отметка часовой давности\n' else E'FAIL 2\n' end;

  -- 3. С сайта вызвать нельзя
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);
  begin perform public.rate_log_purge(); t := 'CALLED'; exception when others then t := '-'; end;
  perform set_config('role', 'postgres', true);
  res := res || case when t = '-' then E'ok   3 с сайта rate_log_purge не вызвать\n' else E'FAIL 3 ' || t || E'\n' end;

  -- 4. Мини-профиль: на витрине нет номеров, есть from_pack (= serial > copies)
  select sc.user_id into v from public.card_showcase sc join public.profiles p on p.id = sc.user_id where p.deleted_at is null limit 1;
  if v is null then   -- витрины ни у кого нет (тестовый проект) — ставим на витрину чью-нибудь копию (откатится)
    insert into public.card_showcase (user_id, slot, copy_id)
    select k.owner_id, 1, k.id from public.card_copies k join public.profiles p on p.id = k.owner_id
     where k.state = 'owned' and p.deleted_at is null order by k.serial desc limit 1
    returning user_id into v;
  end if;
  if v is null then
    res := res || E'ok   4 (пропуск: ни у кого нет витрины)\n';
  else
    perform set_config('request.jwt.claims', json_build_object('sub', v, 'role', 'authenticated')::text, true);
    sh := public.member_profile(v) -> 'shelf';
    res := res || case when jsonb_array_length(sh) > 0
        and not exists (select 1 from jsonb_array_elements(sh) e where e ? 'serial')
        and not exists (select 1 from jsonb_array_elements(sh) e where not (e ? 'from_pack'))
        and (select count(*) from jsonb_array_elements(sh) e where (e ->> 'from_pack')::boolean) =
            (select count(*) from public.card_showcase sc join public.card_copies k on k.id = sc.copy_id join public.cards c on c.id = k.card_id
              where sc.user_id = v and k.serial > c.copies)
      then E'ok   4 мини-профиль: на витрине (' || jsonb_array_length(sh) || E') нет номеров копий, from_pack верный\n' else E'FAIL 4 ' || sh::text || E'\n' end;
  end if;

  raise exception E'\n===== РЕЗУЛЬТАТ ТЕСТА «ОЧИСТКА ЛИМИТОВ И МИНИ-ПРОФИЛЬ» (всё откатано) =====\n%\nFAIL-строк: %\n',
    res, (length(res) - length(replace(res, 'FAIL', ''))) / 4;
end
$test$;
