-- ДРУЗЬЯ И ВИДИМОСТЬ: самоотменяющийся тест (база Supabase, после 01_friends.sql). В конце намеренно падает — всё откатывается.
-- L1, L2 — старые участники (вступили до legacy_cutoff), N1, N2, N3 — новые.
do $test$
declare
  res text := ''; e text; n integer; n2 integer; t text; v jsonb; tg integer;
  l1 uuid; l2 uuid; n1 uuid := gen_random_uuid(); nn2 uuid := gen_random_uuid(); n3 uuid := gen_random_uuid();
  la bigint; q1 bigint; f1 bigint; q2 bigint; q3 bigint; c2 bigint;
  today date := public.today_tallinn();
begin
  select p.id into l1 from public.profiles p where p.created_at < public.legacy_cutoff() and p.deleted_at is null order by p.created_at limit 1;
  select p.id into l2 from public.profiles p where p.created_at < public.legacy_cutoff() and p.deleted_at is null and p.id <> l1 order by p.created_at limit 1;
  insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  select '00000000-0000-0000-0000-000000000000', x, 'authenticated', 'authenticated', 'fr-' || left(x::text, 8) || '@test.invalid', 'x', now(), now(), now(), '{}', '{}'
    from unnest(array[n1, nn2, n3]) x;
  insert into public.profiles (id, display_name, color) select x, 'Новый ' || left(x::text, 4), '#12806F' from unnest(array[n1, nn2, n3]) x;
  -- «старый» ответ L1 за давний день (у живого участника за вчера ответ уже может быть) (так выглядят все ответы до обновления)
  set local session_replication_role = replica;
  insert into public.answers (user_id, day, kind, body, visibility) values (l1, date '2000-01-01', 'question', 'Старый ответ L1', 'legacy') returning id into la;
  set local session_replication_role = origin;

  -- 1. Номер есть у всех, новый профиль получает номер сам
  res := res || case when not exists (select 1 from public.profiles where tag is null) and (select tag from public.profiles where id = n1) between 100000 and 999999
    then E'ok   1 номер # у всех; новому выдан автоматически\n' else E'FAIL 1\n' end;

  -- 2. Старые ответы видят только старые аккаунты (таблица, лента)
  perform set_config('request.jwt.claims', json_build_object('sub', l2, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  select count(*) into n from public.answers where id = la;
  perform set_config('request.jwt.claims', json_build_object('sub', n1, 'role', 'authenticated')::text, true);
  select count(*) into n2 from public.answers where id = la;
  perform set_config('role', 'postgres', true);
  v := public.feed_answers(date '2000-01-01', 'question', 50, null);
  res := res || case when n = 1 and n2 = 0 and not exists (select 1 from jsonb_array_elements(v->'items') x where (x->>'id')::bigint = la)
    then E'ok   2 старый ответ видит старый участник; новый — нет (таблица и лента)\n' else E'FAIL 2 ' || n || '/' || n2 || E'\n' end;

  -- 3. Новый ответ без видимости — «Все» (настройка профиля); legacy выбрать нельзя
  perform set_config('request.jwt.claims', json_build_object('sub', n1, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  insert into public.answers (user_id, day, kind, body) values (n1, today, 'question', 'Ответ N1') returning id into q1;
  begin insert into public.answers (user_id, day, kind, body, visibility) values (n1, today, 'fill', 'x', 'legacy'); e := 'none'; exception when others then e := sqlerrm; end;
  begin update public.answers set visibility = 'legacy' where id = q1; t := 'none'; exception when others then t := sqlerrm; end;
  perform set_config('role', 'postgres', true);
  res := res || case when (select visibility from public.answers where id = q1) = 'all' and e = 'bad_visibility' and t = 'bad_visibility'
    then E'ok   3 новый ответ — «Все» по умолчанию; legacy для нового ответа выбрать нельзя\n' else E'FAIL 3 ' || e || ' ' || t || E'\n' end;

  -- 4. Заявки: себе — нельзя; чужую принять — нельзя; принять свою — дружба
  perform set_config('request.jwt.claims', json_build_object('sub', n1, 'role', 'authenticated')::text, true);
  begin perform public.friend_request(n1); e := 'none'; exception when others then e := sqlerrm; end;
  t := public.friend_request(nn2);
  perform set_config('request.jwt.claims', json_build_object('sub', n3, 'role', 'authenticated')::text, true);
  begin perform public.friend_accept(n1); t := t || '/none'; exception when others then t := t || '/' || sqlerrm; end;
  perform set_config('request.jwt.claims', json_build_object('sub', nn2, 'role', 'authenticated')::text, true);
  t := t || '/' || public.friend_state(n1) || '/' || public.friend_accept(n1);
  res := res || case when e = 'friend_self' and t = 'sent/request_gone/incoming/friends' and public.are_friends(n1, nn2)
    then E'ok   4 заявка себе — нельзя; чужую принять — нельзя; «Принять заявку» → «Вы друзья»\n' else E'FAIL 4 ' || e || ' ' || t || E'\n' end;

  -- 5. «Только друзья»: видит друг, не видит не-друг; комментарий и реакция друга не видны не-другу
  perform set_config('request.jwt.claims', json_build_object('sub', n1, 'role', 'authenticated')::text, true);
  perform public.set_answer_visibility(q1, 'friends');
  perform set_config('request.jwt.claims', json_build_object('sub', nn2, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  insert into public.answers (user_id, day, kind, body, visibility) values (nn2, today, 'question', 'Ответ N2', 'all') returning id into q2;
  select count(*) into n from public.answers where id = q1;
  insert into public.comments (answer_id, user_id, body) values (q1, nn2, 'Комментарий друга') returning id into c2;
  insert into public.reactions (answer_id, user_id, emoji) values (q1, nn2, 'fire');
  perform set_config('request.jwt.claims', json_build_object('sub', n3, 'role', 'authenticated')::text, true);
  insert into public.answers (user_id, day, kind, body, visibility) values (n3, today, 'question', 'Ответ N3', 'all') returning id into q3;
  select count(*) into n2 from public.answers where id = q1;
  select n2 + count(*) into n2 from public.comments where id = c2;
  select n2 + count(*) into n2 from public.reactions where answer_id = q1;
  perform set_config('role', 'postgres', true);
  res := res || case when n = 1 and n2 = 0
    then E'ok   5 «Только друзья»: друг видит; не-друг не видит ответ, комментарий и реакцию\n' else E'FAIL 5 ' || n || '/' || n2 || E'\n' end;

  -- 6. «Только я»: никто не видит; «Уже ответили», «сегодня» и серия у других не выдают
  perform set_config('request.jwt.claims', json_build_object('sub', n3, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  insert into public.answers (user_id, day, kind, body, visibility) values (n3, today, 'fill', 'слово', 'private') returning id into f1;
  perform set_config('request.jwt.claims', json_build_object('sub', nn2, 'role', 'authenticated')::text, true);
  insert into public.answers (user_id, day, kind, body) values (nn2, today, 'fill', 'моё слово');
  select count(*) into n from public.answers where id = f1;
  perform set_config('role', 'postgres', true);
  select n + count(*) into n from public.who_answered(today, 'fill') w where w.user_id = n3;
  update public.answers set visibility = 'friends' where id = q3;   -- N3 и N2 не друзья: вопрос N3 тоже не виден N2
  select n + case when s.answered_today then 1 else 0 end + s.current_streak into n from public.member_stats_all() s where s.user_id = n3;
  v := public.member_profile(n3);
  perform set_config('request.jwt.claims', json_build_object('sub', n3, 'role', 'authenticated')::text, true);
  select s.current_streak into n2 from public.member_stats_all() s where s.user_id = n3;     -- сам видит свою серию
  res := res || case when n = 0 and coalesce((v->>'answered_today')::boolean, false) = false and n2 >= 1
    then E'ok   6 «Только я»: ответ не виден, в «Уже ответили» нет, «сегодня» и серия у других не выдают; сам видит свою серию\n' else E'FAIL 6 ' || n || ' ' || coalesce(v->>'answered_today', '-') || ' ' || n2 || E'\n' end;

  -- 7. Лента: сначала друзья, потом остальные; по страницам
  update public.answers set visibility = 'all' where id = q3;
  insert into public.friendships (user_a, user_b) values (least(n1, n3), greatest(n1, n3));   -- N3 — друг N1 (для A — оба ответа видны)
  perform set_config('request.jwt.claims', json_build_object('sub', n3, 'role', 'authenticated')::text, true);
  v := public.feed_answers(today, 'question', 1, null);
  t := (v->'items'->0->>'user_id');
  -- дальше по курсору (на базе могут быть и другие сегодняшние ответы «для всех»): N2 есть, друг N1 не повторяется
  v := public.feed_answers(today, 'question', 50, v->'next');
  t := t || '/' || (select count(*) from jsonb_array_elements(v->'items') x where x->>'user_id' = nn2::text)::text
         || '/' || (select count(*) from jsonb_array_elements(v->'items') x where x->>'user_id' = n1::text)::text;
  res := res || case when t = n1::text || '/1/0'
    then E'ok   7 лента: сначала друг, потом остальные; следующая страница по курсору без повторов\n' else E'FAIL 7 ' || t || E'\n' end;

  -- 8. Профили: список всех не получить; новый видит себя, друзей и заявки; старые видят старых
  perform set_config('request.jwt.claims', json_build_object('sub', nn2, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  select count(*) into n from public.profiles;
  select count(*) into n2 from public.profiles where id in (l1, l2, n3);
  perform set_config('request.jwt.claims', json_build_object('sub', l2, 'role', 'authenticated')::text, true);
  select count(*) into tg from public.profiles where id = l1;
  perform set_config('role', 'postgres', true);
  res := res || case when n = 2 and n2 = 0 and tg = 1
    then E'ok   8 профили: новый видит только себя и друга (всех не вывести); старые видят старых\n' else E'FAIL 8 ' || n || ' ' || n2 || ' ' || tg || E'\n' end;

  -- 9. Поиск: по номеру — находит; по части имени и без номера — нет; имя не совпало — пусто; лимит 30 в час
  select tag into tg from public.profiles where id = n3;
  perform set_config('request.jwt.claims', json_build_object('sub', l2, 'role', 'authenticated')::text, true);
  select count(*) into n from public.find_member('#' || tg);
  select n * 10 + count(*) into n from public.find_member('Новый ' || left(n3::text, 4) || '#' || tg);
  select n * 10 + count(*) into n from public.find_member('Чужое имя#' || tg);
  begin perform public.find_member('Новый'); e := 'none'; exception when others then e := sqlerrm; end;
  insert into public.rate_log (user_id, kind) select l2, 'member_search' from generate_series(1, 30);
  begin perform public.find_member('#' || tg); t := 'none'; exception when others then t := sqlerrm; end;
  res := res || case when n = 110 and e = 'search_format' and t = 'search_limit'
    then E'ok   9 поиск: по «#номер» и «Имя#номер» — находит, по части имени — нет, чужое имя — пусто, 31-й за час — «search_limit»\n' else E'FAIL 9 ' || n || ' ' || e || ' ' || t || E'\n' end;

  -- 10. Лимиты: 20 заявок в сутки; 200 друзей
  insert into public.rate_log (user_id, kind) select n3, 'friend_request' from generate_series(1, 20);
  perform set_config('request.jwt.claims', json_build_object('sub', n3, 'role', 'authenticated')::text, true);
  begin perform public.friend_request(l1); e := 'none'; exception when others then e := sqlerrm; end;
  delete from public.rate_log where user_id = n3;
  insert into auth.users (instance_id, id, aud, role, email, encrypted_password, created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  select '00000000-0000-0000-0000-000000000000', gen_random_uuid(), 'authenticated', 'authenticated', 'bulk' || i || '@test.invalid', 'x', now(), now(), '{}', '{}' from generate_series(1, 200) i;
  insert into public.friendships (user_a, user_b)
  select least(n3, u.id), greatest(n3, u.id) from auth.users u where u.email like 'bulk%@test.invalid' limit 199;   -- + N1 = 200
  begin perform public.friend_request(l1); t := 'none'; exception when others then t := sqlerrm; end;
  res := res || case when e = 'friend_request_limit' and t = 'friends_limit'
    then E'ok   10 лимиты: 21-я заявка за сутки — «friend_request_limit», 201-й друг — «friends_limit»\n' else E'FAIL 10 ' || e || ' ' || t || E'\n' end;
  delete from public.friendships where (user_a = n3 or user_b = n3) and not (user_a = least(n1, n3) and user_b = greatest(n1, n3));

  -- 11. Блокировка удаляет дружбу и заявки; заблокированному заявку не отправить
  perform set_config('request.jwt.claims', json_build_object('sub', l2, 'role', 'authenticated')::text, true);
  perform public.friend_request(n1);
  perform set_config('request.jwt.claims', json_build_object('sub', n1, 'role', 'authenticated')::text, true);
  perform public.block_user(nn2);     -- были друзьями
  perform public.block_user(l2);      -- была входящая заявка
  perform set_config('request.jwt.claims', json_build_object('sub', nn2, 'role', 'authenticated')::text, true);
  begin perform public.friend_request(n1); e := 'none'; exception when others then e := sqlerrm; end;
  res := res || case when not public.are_friends(n1, nn2) and not exists (select 1 from public.friend_requests where sender = l2 and receiver = n1) and e = 'friend_unavailable'
    then E'ok   11 блокировка удалила дружбу и заявку; заблокированному заявку не отправить\n' else E'FAIL 11 ' || e || E'\n' end;

  -- 12. Ограниченный не отправляет заявки
  insert into public.user_restrictions (user_id) values (n3);
  perform set_config('request.jwt.claims', json_build_object('sub', n3, 'role', 'authenticated')::text, true);
  begin perform public.friend_request(l1); e := 'none'; exception when others then e := sqlerrm; end;
  delete from public.user_restrictions where user_id = n3;
  res := res || case when e = 'restricted' then E'ok   12 ограниченный аккаунт заявку не отправит\n' else E'FAIL 12 ' || e || E'\n' end;

  -- 13. Удаление аккаунта убирает его дружбы и заявки
  perform set_config('request.jwt.claims', json_build_object('sub', n3, 'role', 'authenticated')::text, true);
  perform public.friend_request(l1);
  perform public.delete_my_account();
  res := res || case when not exists (select 1 from public.friendships where user_a = n3 or user_b = n3)
                      and not exists (select 1 from public.friend_requests where sender = n3 or receiver = n3)
    then E'ok   13 удаление аккаунта убрало его дружбы и заявки\n' else E'FAIL 13\n' end;

  -- 14. Видимость старого ответа можно поменять, а новый сделать legacy — нельзя (через функцию тоже)
  perform set_config('request.jwt.claims', json_build_object('sub', l1, 'role', 'authenticated')::text, true);
  perform public.set_answer_visibility(la, 'friends');
  begin perform public.set_answer_visibility(la, 'legacy'); e := 'none'; exception when others then e := sqlerrm; end;
  res := res || case when (select visibility from public.answers where id = la) = 'friends' and e = 'bad_visibility'
    then E'ok   14 автор меняет видимость старого ответа; вернуть legacy нельзя\n' else E'FAIL 14 ' || e || E'\n' end;

  raise exception E'\n===== РЕЗУЛЬТАТ ТЕСТА «ДРУЗЬЯ И ВИДИМОСТЬ» (всё откатано) =====\n%\nFAIL-строк: %\n',
    res, (length(res) - length(replace(res, 'FAIL', ''))) / 4;
end
$test$;
