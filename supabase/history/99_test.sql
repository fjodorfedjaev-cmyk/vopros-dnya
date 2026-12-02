-- ИСТОРИЯ ПО ДАТЕ: самоотменяющийся тест (база Supabase, после 01_by_date.sql). В конце падает — всё откатывается.
do $test$
declare res text := ''; t text; d date; f date; u uuid := gen_random_uuid(); n integer;
begin
  insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  values ('00000000-0000-0000-0000-000000000000', u, 'authenticated', 'authenticated', 'hist-' || left(u::text, 8) || '@test.invalid', 'x', now(), now(), now(), '{}', '{}');
  insert into public.profiles (id, display_name, color) values (u, 'Тест истории', '#12806F');
  select max(day) into d from public.daily_questions where day < public.today_tallinn();
  select max(day) into f from public.daily_fills where day < public.today_tallinn();
  set local session_replication_role = replica;   -- ответ «задним числом», без наград и триггеров
  insert into public.answers (user_id, day, kind, body, visibility) values (u, d, 'question', 'Мой старый ответ', 'all');
  set local session_replication_role = origin;
  perform set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);

  -- 1. Список дней: все прошедшие дни с вопросом, сегодня нет; мой ответ отмечен
  select count(*) into n from public.past_days('question');
  res := res || case when n = (select count(*) from public.daily_questions where day < public.today_tallinn())
      and not exists (select 1 from public.past_days('question') x where x.q_day >= public.today_tallinn())
      and (select mine from public.past_days('question') x where x.q_day = d)
      and (select count(*) from public.past_days('fill')) = (select count(*) from public.daily_fills where day < public.today_tallinn())
    then E'ok   1 дни: все прошедшие с вопросом (' || n || E'), сегодняшнего нет; день с моим ответом отмечен; для слов — свой список\n' else E'FAIL 1 ' || n || E'\n' end;

  -- 2. Вопрос / фраза выбранного дня; сегодня и неизвестный вид — пусто
  t := (select q_text from public.past_day('question', d));
  res := res || case when t = (select qs.text from public.daily_questions dq join public.questions qs on qs.id = dq.question_id where dq.day = d)
      and (select q_text from public.past_day('fill', f)) is not null
      and not exists (select 1 from public.past_day('question', public.today_tallinn()))
      and not exists (select 1 from public.past_day('poll', d))
    then E'ok   2 вопрос и фраза выбранного дня; сегодняшний и «poll» — нельзя\n' else E'FAIL 2\n' end;

  -- 3. Гость — ничего
  perform set_config('request.jwt.claims', '{}', true);
  perform set_config('role', 'anon', true);
  t := '';
  begin perform count(*) from public.past_days('question'); t := t || 'D'; exception when others then t := t || '-'; end;
  begin perform count(*) from public.past_day('question', d); t := t || 'Q'; exception when others then t := t || '-'; end;
  perform set_config('role', 'postgres', true);
  res := res || case when t = '--' then E'ok   3 гость — ничего\n' else E'FAIL 3 ' || t || E'\n' end;

  raise exception E'\n===== РЕЗУЛЬТАТ ТЕСТА «ИСТОРИЯ ПО ДАТЕ» (всё откатано) =====\n%\nFAIL-строк: %\n',
    res, (length(res) - length(replace(res, 'FAIL', ''))) / 4;
end
$test$;
