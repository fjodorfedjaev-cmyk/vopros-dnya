-- ЗАЯВКИ В ДРУЗЬЯ — плашка и пуш: самоотменяющийся тест (база Supabase, после 02_notices.sql). В конце падает — всё откатывается.
-- Пуш проверяем по журналу friend_push_log и очереди pg_net (net.http_request_queue): запрос ставится в очередь, но до
-- отправки не доходит — тест откатывается.
do $test$
declare
  res text := ''; e text; t text; q0 bigint; q1 bigint; n integer;
  ua uuid := gen_random_uuid(); ub uuid := gen_random_uuid(); uc uuid := gen_random_uuid(); ud uuid := gen_random_uuid();
  ue uuid := gen_random_uuid(); uf uuid := gen_random_uuid(); ug uuid := gen_random_uuid();
begin
  insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  select '00000000-0000-0000-0000-000000000000', x, 'authenticated', 'authenticated', 'fn-' || left(x::text, 8) || '@test.invalid', 'x', now(), now(), now(), '{}', '{}'
    from unnest(array[ua, ub, uc, ud, ue, uf, ug]) x;
  insert into public.profiles (id, display_name, color) select x, 'Тест ' || left(x::text, 4), '#12806F' from unnest(array[ua, ub, uc, ud, ue, uf, ug]) x;
  -- уведомления на телефоне включены у B и D (у G — пока нет)
  insert into public.push_subscriptions (endpoint, user_id, p256dh, auth) values
    ('https://test.invalid/push-fr/' || ub, ub, repeat('k', 60), repeat('a', 16)), ('https://test.invalid/push-fr/' || ud, ud, repeat('k', 60), repeat('a', 16));

  -- 1. A → B: пуш поставлен в очередь (один), у B плашка «заявка от A»; «Понятно» — плашки нет
  select count(*) into q0 from net.http_request_queue;
  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  perform public.friend_request(ub);
  select count(*) into q1 from net.http_request_queue;
  perform set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);
  t := (select string_agg(x.sender::text, ',') from public.friend_notices() x);
  n := public.friend_notices_seen();
  res := res || case when q1 - q0 = 1 and t = ua::text and n = 1 and not exists (select 1 from public.friend_notices())
      and exists (select 1 from public.friend_push_log where sender = ua and receiver = ub)
      and (select sender_name from public.push_friend_info(ua, ub)) is not null
    then E'ok   1 заявка A → B: один пуш в очереди, у B плашка «от A»; после «Понятно» — плашки нет\n' else E'FAIL 1 ' || (q1 - q0) || ' ' || coalesce(t, '-') || ' ' || n || E'\n' end;

  -- 2. A отменил и прислал снова: второго пуша нет (одна пара — один пуш); плашка снова есть (заявка новая)
  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  perform public.friend_cancel(ub);
  t := (select count(*) from public.push_friend_info(ua, ub))::text;   -- отменённая — функция push ничего не отправит
  select count(*) into q0 from net.http_request_queue;
  perform public.friend_request(ub);
  select count(*) into q1 from net.http_request_queue;
  perform set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);
  res := res || case when t = '0' and q1 = q0 and (select count(*) from public.friend_notices()) = 1
    then E'ok   2 отменил — пуша нет (функция push видит, что заявки нет); прислал снова — второго пуша нет\n' else E'FAIL 2 ' || t || ' ' || (q1 - q0) || E'\n' end;

  -- 3. Блокировка: заблокированный прислать не может; блокировка после заявки — заявки и плашки нет, пуш не уйдёт
  insert into public.user_blocks (blocker, blocked) values (ub, uc);
  perform set_config('request.jwt.claims', json_build_object('sub', uc, 'role', 'authenticated')::text, true);
  begin perform public.friend_request(ub); e := 'none'; exception when others then e := sqlerrm; end;
  perform public.friend_request(ud);                                   -- C → D, потом D блокирует C
  insert into public.user_blocks (blocker, blocked) values (ud, uc);
  perform set_config('request.jwt.claims', json_build_object('sub', ud, 'role', 'authenticated')::text, true);
  res := res || case when e = 'friend_unavailable' and not exists (select 1 from public.friend_notices() x where x.sender = uc)
      and not exists (select 1 from public.push_friend_info(uc, ud)) and not exists (select 1 from public.push_friend_info(uc, ub))
    then E'ok   3 блокировка: заблокированный не пришлёт; блокировка после заявки — ни плашки, ни пуша\n' else E'FAIL 3 ' || e || E'\n' end;

  -- 4. Ограничение отправителя: заявку не прислать; ограничили после — плашки и пуша нет
  perform set_config('request.jwt.claims', json_build_object('sub', ue, 'role', 'authenticated')::text, true);
  perform public.friend_request(ud);
  insert into public.user_restrictions (user_id) values (ue);
  begin perform public.friend_request(ub); e := 'none'; exception when others then e := sqlerrm; end;
  perform set_config('request.jwt.claims', json_build_object('sub', ud, 'role', 'authenticated')::text, true);
  res := res || case when e = 'restricted' and not exists (select 1 from public.friend_notices() x where x.sender = ue)
      and not exists (select 1 from public.push_friend_info(ue, ud))
    then E'ok   4 ограниченный: заявку не прислать; ограничили после заявки — ни плашки, ни пуша\n' else E'FAIL 4 ' || e || E'\n' end;

  -- 5. Уведомления выключены (у G нет подписки): пуша нет, плашка есть; включил, F прислал снова — пуш один раз
  perform set_config('request.jwt.claims', json_build_object('sub', uf, 'role', 'authenticated')::text, true);
  select count(*) into q0 from net.http_request_queue;
  perform public.friend_request(ug);
  select count(*) into q1 from net.http_request_queue;
  t := (q1 - q0)::text;
  insert into public.push_subscriptions (endpoint, user_id, p256dh, auth) values ('https://test.invalid/push-fr/' || ug, ug, repeat('k', 60), repeat('a', 16));
  perform public.friend_cancel(ug);
  select count(*) into q0 from net.http_request_queue;
  perform public.friend_request(ug);
  select count(*) into q1 from net.http_request_queue;
  t := t || '/' || (q1 - q0);
  perform public.friend_cancel(ug);
  select count(*) into q0 from net.http_request_queue;
  perform public.friend_request(ug);
  select count(*) into q1 from net.http_request_queue;
  t := t || '/' || (q1 - q0);
  perform set_config('request.jwt.claims', json_build_object('sub', ug, 'role', 'authenticated')::text, true);
  res := res || case when t = '0/1/0' and (select count(*) from public.friend_notices()) = 1
    then E'ok   5 уведомления выключены — пуша нет (плашка есть); включил — один пуш, дальше снова нет\n' else E'FAIL 5 ' || t || E'\n' end;

  -- 6. С сайта нельзя: журнал пушей, сведения для пуша, проверка; чужие плашки не видно
  perform set_config('role', 'authenticated', true);
  t := '';
  begin perform count(*) from public.friend_push_log; t := t || 'LOG'; exception when others then t := t || '-'; end;
  begin perform count(*) from public.push_friend_info(ua, ub); t := t || 'INFO'; exception when others then t := t || '-'; end;
  begin perform public.friend_notice_ok(ua, ub); t := t || 'OK'; exception when others then t := t || '-'; end;
  perform set_config('role', 'postgres', true);
  perform set_config('request.jwt.claims', json_build_object('sub', uc, 'role', 'authenticated')::text, true);
  res := res || case when t = '---' and not exists (select 1 from public.friend_notices())
    then E'ok   6 с сайта нельзя: журнал пушей, сведения для пуша, проверка; чужие плашки не видны\n' else E'FAIL 6 ' || t || E'\n' end;

  raise exception E'\n===== РЕЗУЛЬТАТ ТЕСТА «ЗАЯВКИ: ПЛАШКА И ПУШ» (всё откатано) =====\n%\nFAIL-строк: %\n',
    res, (length(res) - length(replace(res, 'FAIL', ''))) / 4;
end
$test$;
