-- ЗАЩИТА ДАННЫХ: самоотменяющийся тест. Запускать на базе Supabase (нужна схема auth) одним запросом
-- ВМЕСТЕ с 01_grants.sql и 02_delete_account.sql (или после них). В конце тест намеренно падает — откатывается всё.
do $test$
declare
  res text := ''; e text; n integer; t text; r bigint;
  ua uuid := gen_random_uuid(); ub uuid := gen_random_uuid(); uc uuid := gen_random_uuid(); ud uuid := gen_random_uuid();
  adm uuid;
  copy_id bigint; lot bigint; b0 numeric;
begin
  -- четыре тестовых аккаунта: A и B — участники, C — без кода приглашения, D — сидит в комнате Дурака
  insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  select '00000000-0000-0000-0000-000000000000', x.id, 'authenticated', 'authenticated', x.em, 'x', now(), now(), now(), '{"provider":"email","providers":["email"]}', '{}'
    from (values (ua, 'test-a@test.invalid'), (ub, 'test-b@test.invalid'), (uc, 'test-c@test.invalid'), (ud, 'test-d@test.invalid')) x(id, em);
  insert into auth.identities (provider_id, user_id, identity_data, provider, created_at, updated_at)
  select x::text, x, jsonb_build_object('sub', x::text, 'email', 'e@test.invalid'), 'email', now(), now() from unnest(array[ua, ub, uc, ud]) x;
  insert into public.profiles (id, display_name, color, avatar, zodiac)
  select x, 'Тест ' || left(x::text, 4), '#12806F', '🤖', 'leo' from unnest(array[ua, ub, ud]) x;
  insert into public.points_ledger (user_id, amount, reason, ref) select x, 1000, 'game', 'test:security' from unnest(array[ua, ub, ud]) x;

  -- 1. Аноним: ни одного права на таблицы и функции
  select count(*) into n from information_schema.role_table_grants where grantee = 'anon' and table_schema = 'public';
  select n + count(*) into n from pg_proc p where p.pronamespace = 'public'::regnamespace and has_function_privilege('anon', p.oid, 'EXECUTE');
  res := res || case when n = 0 then E'ok   1 аноним: 0 прав на таблицы и функции\n' else E'FAIL 1 прав у анонима: ' || n || E'\n' end;

  -- 2. Вошедшему по-прежнему доступно то, что нужно сайту
  select count(*) into n from unnest(array['is_member()', 'today_tallinn()', 'has_answered_kind(date,text)', 'is_reaction_code(text)',
    'durak_list()', 'poker_list()', 'bluff_list()', 'cards_my()', 'market_lots()', 'member_profile(uuid)', 'delete_my_account()', 'push_vapid_public()']) f
   where not has_function_privilege('authenticated', ('public.' || f)::regprocedure, 'EXECUTE');
  res := res || case when n = 0 then E'ok   2 вошедший: нужные сайту функции доступны\n' else E'FAIL 2 недоступно: ' || n || E'\n' end;

  -- 3. Служебное с сайта не вызвать
  select count(*) into n from unnest(array['account_wipe(uuid)', 'account_busy(uuid)', 'delete_account_by_email(text)', 'coins_of(uuid)', 'check_poll_answer()']) f
   where has_function_privilege('authenticated', ('public.' || f)::regprocedure, 'EXECUTE');
  res := res || case when n = 0 then E'ok   3 служебные функции (удаление по почте, обезличивание) с сайта не вызвать\n' else E'FAIL 3\n' end;

  -- 4. Колонки: свою дату ответа и профиля поменять нельзя, имя — можно
  res := res || case when not has_column_privilege('authenticated', 'public.answers', 'created_at', 'UPDATE')
                      and not has_column_privilege('authenticated', 'public.profiles', 'created_at', 'UPDATE')
                      and not has_column_privilege('authenticated', 'public.profiles', 'id', 'UPDATE')
                      and has_column_privilege('authenticated', 'public.profiles', 'display_name', 'UPDATE')
                      and has_column_privilege('authenticated', 'public.answers', 'body', 'UPDATE')
                      and not has_table_privilege('authenticated', 'public.answers', 'TRUNCATE')
    then E'ok   4 колонки: created_at/id не менять, имя и текст ответа — можно, TRUNCATE нет\n' else E'FAIL 4\n' end;

  -- 5. Участник B не может поменять профиль A (защита строк), свой — может
  perform set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  update public.profiles set display_name = 'Взлом' where id = ua;
  get diagnostics n = row_count;
  update public.profiles set display_name = 'Тест Б' where id = ub;
  get diagnostics r = row_count;
  perform set_config('role', 'postgres', true);
  res := res || case when n = 0 and r = 1 then E'ok   5 чужой профиль не поменять, свой — можно\n' else E'FAIL 5 ' || n || '/' || r || E'\n' end;

  -- 6. У A есть ответ сегодня, карточка выставлена в Лавку — после удаления всё остаётся
  insert into public.answers (user_id, day, kind, body) values (ua, public.today_tallinn(), 'question', 'Ответ A');
  select id into copy_id from public.card_copies where state = 'deck' order by id limit 1;
  if copy_id is not null then
    update public.card_copies set owner_id = ua, state = 'owned', obtained_at = now() where id = copy_id;
    perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
    select s.listing_id into lot from public.market_sell(copy_id, 50, false) s;
  end if;
  b0 := public.coins_of(ua);
  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  t := public.delete_my_account();
  res := res || case when t = 'anonymized'
      and (select display_name = 'Удалённый участник' and avatar is null and zodiac is null and deleted_at is not null from public.profiles where id = ua)
      and (select email like 'deleted-%@deleted.invalid' and encrypted_password = '' and banned_until > now() from auth.users where id = ua)
      and not exists (select 1 from auth.identities where user_id = ua)
      and exists (select 1 from public.answers where user_id = ua and body = 'Ответ A')
      and public.coins_of(ua) = b0
      and (lot is null or exists (select 1 from public.card_listings where id = lot and seller_id = ua))
      and not public.is_member()
    then E'ok   6 удаление: личное стёрто, вход закрыт; ответ, монеты, лот в Лавке — на месте; старый токен не работает\n'
    else E'FAIL 6 ' || coalesce(t, '-') || E'\n' end;

  -- 7. Лот удалённого можно купить: монеты B уходят, карточка переходит к B
  if lot is not null then
    b0 := public.coins_of(ub);
    perform set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);
    begin
      perform public.market_buy(lot, 50);
      res := res || case when (select owner_id from public.card_copies where id = copy_id) = ub and public.coins_of(ub) = b0 - 50
        then E'ok   7 лот удалённого покупается как обычно, монеты сходятся\n' else E'FAIL 7\n' end;
    exception when others then res := res || E'FAIL 7 ' || sqlerrm || E'\n'; end;
  else
    res := res || E'skip 7 нет свободной копии карточки\n';
  end if;

  -- 8. Сидит в комнате Дурака — сначала выйти
  perform set_config('request.jwt.claims', json_build_object('sub', ud, 'role', 'authenticated')::text, true);
  r := public.durak_create(10);
  begin perform public.delete_my_account(); e := 'none'; exception when others then e := sqlerrm; end;
  res := res || case when e = 'busy_games' and (select deleted_at from public.profiles where id = ud) is null
    then E'ok   8 в незаконченной игре удалить нельзя («busy_games»)\n' else E'FAIL 8 ' || e || E'\n' end;

  -- 9. Админа так удалить нельзя
  select user_id into adm from public.admins limit 1;
  if adm is not null then
    perform set_config('request.jwt.claims', json_build_object('sub', adm, 'role', 'authenticated')::text, true);
    begin perform public.delete_my_account(); e := 'none'; exception when others then e := sqlerrm; end;
    res := res || case when e = 'admin_account' then E'ok   9 админ: «admin_account»\n' else E'FAIL 9 ' || e || E'\n' end;
  else res := res || E'skip 9 админа нет\n'; end if;

  -- 10. Без кода приглашения — аккаунт удаляется целиком
  perform set_config('request.jwt.claims', json_build_object('sub', uc, 'role', 'authenticated')::text, true);
  t := public.delete_my_account();
  res := res || case when t = 'deleted' and not exists (select 1 from auth.users where id = uc)
    then E'ok   10 без кода приглашения — аккаунт удалён полностью\n' else E'FAIL 10 ' || coalesce(t, '-') || E'\n' end;

  -- 11. Удаление по почте (владелец, SQL Editor) — та же функция
  perform set_config('request.jwt.claims', '', true);
  t := public.delete_account_by_email('TEST-B@test.invalid');
  res := res || case when t = 'anonymized' and (select deleted_at is not null from public.profiles where id = ub)
    then E'ok   11 удаление по почте работает (регистр букв не важен)\n' else E'FAIL 11\n' end;

  raise exception E'\n===== РЕЗУЛЬТАТ ТЕСТА «ЗАЩИТА ДАННЫХ» (всё откатано) =====\n%\nFAIL-строк: %\n',
    res, (length(res) - length(replace(res, 'FAIL', ''))) / 4;
end
$test$;
