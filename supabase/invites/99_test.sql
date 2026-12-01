-- ПРИГЛАШЕНИЯ И НАГРАДЫ: самоотменяющийся тест (база Supabase, после 01_invites.sql). В конце намеренно падает — всё откатывается.
-- A, B — участники (A — приглашает, B — уже с аккаунтом), C — владелец компании; N1…N7 — новые аккаунты; M — модератор.
do $test$
declare
  res text := ''; e text; t text; n integer; n2 integer; v jsonb; code text; code2 text; cid bigint; pk integer; c0 numeric;
  ua uuid := gen_random_uuid(); ub uuid := gen_random_uuid(); uc uuid := gen_random_uuid(); um uuid := gen_random_uuid();
  n1 uuid := gen_random_uuid(); n2u uuid := gen_random_uuid(); n3 uuid := gen_random_uuid(); n4 uuid := gen_random_uuid();
  n5 uuid := gen_random_uuid(); n6 uuid := gen_random_uuid(); n7 uuid := gen_random_uuid();
  today date := public.today_tallinn(); gcode text;
begin
  insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  select '00000000-0000-0000-0000-000000000000', x, 'authenticated', 'authenticated', 'inv-' || left(x::text, 8) || '@test.invalid', 'x', now(), now(), now(), '{}', '{}'
    from unnest(array[ua, ub, uc, um, n1, n2u, n3, n6, n7]) x;
  insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  values ('00000000-0000-0000-0000-000000000000', n4, 'authenticated', 'authenticated', 'x' || left(n4::text, 6) || '@mailinator.com', 'x', now(), now(), now(), '{}', '{}'),
         ('00000000-0000-0000-0000-000000000000', n5, 'authenticated', 'authenticated', 'inv-' || left(n5::text, 8) || '@test.invalid', 'x', null, now(), now(), '{}', '{}');
  insert into public.profiles (id, display_name, color) select x, 'Тест ' || left(x::text, 4), '#12806F' from unnest(array[ua, ub, uc, um]) x;
  insert into public.moderators (user_id) values (um);
  update public.app_settings set value = 'false' where key = 'invite_code_enabled';
  update public.app_settings set value = '' where key = 'invite_reward_limit';
  update public.app_settings set value = '300' where key = 'invite_reward_coins';
  select ic.code into gcode from public.invite_codes ic limit 1;

  -- 1. Настройки и выдача наград сайту недоступны
  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  n := 0;
  begin perform 1 from public.app_settings; n := n + 1; exception when others then null; end;
  begin update public.app_settings set value = '999999' where key = 'invite_reward_coins'; n := n + 1; exception when others then null; end;
  begin perform 1 from public.invites; n := n + 1; exception when others then null; end;
  begin perform 1 from public.invite_rewards; n := n + 1; exception when others then null; end;
  begin perform 1 from public.invite_links; n := n + 1; exception when others then null; end;
  begin perform public.invite_check_reward(ua); n := n + 1; exception when others then null; end;
  begin perform public.invite_grant_packs(ua, 5); n := n + 1; exception when others then null; end;
  begin insert into public.invite_reward_blocks (user_id) values (ua); n := n + 1; exception when others then null; end;
  begin delete from public.invite_reward_blocks; n := n + 1; exception when others then null; end;
  perform set_config('role', 'postgres', true);
  begin perform public.mod_invites(10); n := n + 1; exception when others then null; end;   -- A — не модератор
  res := res || case when n = 0 and public.setting_int('invite_reward_coins', 0) = 300
    then E'ok   1 настройки, приглашения, награды и блокировки наград — закрыты для сайта; выдать награду и стать модератором нельзя\n' else E'FAIL 1 ' || n || E'\n' end;

  -- 2. Личная ссылка: создаётся сама; новая — не чаще раза в сутки; старая после смены не работает
  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  code := public.my_invite()->>'code';
  begin perform public.invite_new_code(); e := 'none'; exception when others then e := sqlerrm; end;
  update public.invite_links set created_at = now() - interval '25 hours' where user_id = ua;
  code2 := public.invite_new_code();
  n := (select count(*) from public.invite_resolve(code, null));
  n2 := (select count(*) from public.invite_resolve(code2, null));
  res := res || case when code ~ '^[0-9a-f]{12}$' and e = 'invite_change_limit' and code2 <> code and n = 0 and n2 = 1
    then E'ok   2 личная ссылка есть; новая раньше суток — «invite_change_limit»; после смены старая не работает\n' else E'FAIL 2 ' || e || ' ' || n || '/' || n2 || E'\n' end;

  -- 3. Без приглашения профиль не создать; общий код выключен — не работает; включили — работает
  perform set_config('request.jwt.claims', json_build_object('sub', n1, 'role', 'authenticated')::text, true);
  begin perform public.join_site('Без ссылки'); e := 'none'; exception when others then e := sqlerrm; end;
  begin perform public.join_site('С кодом', '#12806F', null, null, null, gcode); t := 'none'; exception when others then t := sqlerrm; end;
  begin perform public.join_with_code(gcode, 'Старый способ'); t := t || '/none'; exception when others then t := t || '/' || sqlerrm; end;
  perform set_config('role', 'authenticated', true);
  begin insert into public.profiles (id, display_name) values (n1, 'Прямо в таблицу'); t := t || '/ВСТАВИЛ'; exception when others then t := t || '/нельзя'; end;
  perform set_config('role', 'postgres', true);
  update public.app_settings set value = 'true' where key = 'invite_code_enabled';
  perform public.join_site('По общему коду', '#12806F', null, null, null, gcode);
  update public.app_settings set value = 'false' where key = 'invite_code_enabled';
  res := res || case when e = 'invite_required' and t = 'bad_code/bad_code/нельзя' and exists (select 1 from public.profiles where id = n1)
                      and not exists (select 1 from public.invites where invitee = n1)
    then E'ok   3 без ссылки — «invite_required»; общий код выключен — не работает (и старой функцией, и прямо в таблицу); включили — работает\n'
    else E'FAIL 3 ' || e || ' ' || t || E'\n' end;

  -- 4. Регистрация по личной ссылке, почта подтверждена в другом браузере (код — только в данных аккаунта на сервере)
  update auth.users set raw_user_meta_data = jsonb_build_object('invite', code2) where id = n2u;
  perform set_config('request.jwt.claims', json_build_object('sub', n2u, 'role', 'authenticated')::text, true);
  v := public.invite_signup_info(null, null);
  t := public.join_site('Новичок по ссылке')->>'via';
  begin perform public.join_site('Ещё раз'); e := 'none'; exception when others then e := sqlerrm; end;
  begin insert into public.invites (invitee, inviter, via) values (n2u, ub, 'link'); e := e || '/none'; exception when others then e := e || '/нельзя'; end;
  res := res || case when (v->>'has_invite')::boolean and v->>'inviter_name' like 'Тест %' and t = 'link'
                      and (select inviter from public.invites where invitee = n2u) = ua
                      and exists (select 1 from public.friend_requests where sender = n2u and receiver = ua) and e = 'already_joined/нельзя'
    then E'ok   4 по личной ссылке (код из данных аккаунта): профиль, пригласивший A, заявка в друзья A; второй раз и второго пригласившего — нельзя\n'
    else E'FAIL 4 ' || coalesce(t, '-') || ' ' || e || E'\n' end;

  -- 5. Регистрация по ссылке компании: пригласивший — владелец, вернуть код компании для экрана вступления
  perform set_config('request.jwt.claims', json_build_object('sub', uc, 'role', 'authenticated')::text, true);
  cid := public.company_create('Компания для теста');
  update auth.users set raw_user_meta_data = jsonb_build_object('company', (select join_code from public.companies where id = cid)) where id = n3;
  perform set_config('request.jwt.claims', json_build_object('sub', n3, 'role', 'authenticated')::text, true);
  v := public.join_site('Новичок по компании');
  res := res || case when v->>'via' = 'company' and v->>'company_code' = (select join_code from public.companies where id = cid)
                      and (select inviter from public.invites where invitee = n3) = uc and public.company_of(n3) is null
    then E'ok   5 по ссылке компании: пригласивший — владелец; сайту возвращён код компании (вступление — на экране с предупреждением)\n'
    else E'FAIL 5 ' || coalesce(v::text, '-') || E'\n' end;

  -- 6. Одноразовая почта и неподтверждённая почта — профиль не создать; «сторож» регистрации
  update auth.users set raw_user_meta_data = jsonb_build_object('invite', code2) where id in (n4, n5);
  perform set_config('request.jwt.claims', json_build_object('sub', n4, 'role', 'authenticated')::text, true);
  begin perform public.join_site('Одноразовый'); e := 'none'; exception when others then e := sqlerrm; end;
  perform set_config('request.jwt.claims', json_build_object('sub', n5, 'role', 'authenticated')::text, true);
  begin perform public.join_site('Не подтвердил'); t := 'none'; exception when others then t := sqlerrm; end;
  v := public.hook_before_user_created(jsonb_build_object('user', jsonb_build_object('email', 'a@yopmail.com', 'user_metadata', jsonb_build_object('invite', code2))));
  t := t || '/' || coalesce(v->'error'->>'http_code', 'ok');
  v := public.hook_before_user_created(jsonb_build_object('user', jsonb_build_object('email', 'a@example.com', 'user_metadata', '{}'::jsonb)));
  t := t || '/' || coalesce(v->'error'->>'http_code', 'ok');
  v := public.hook_before_user_created(jsonb_build_object('user', jsonb_build_object('email', 'a@example.com', 'user_metadata', jsonb_build_object('invite', code2))));
  t := t || '/' || coalesce(v->'error'->>'http_code', 'ok');
  res := res || case when e = 'email_disposable' and t = 'email_not_confirmed/400/403/ok'
    then E'ok   6 одноразовая почта и неподтверждённая почта — профиль не создать; «сторож»: временная почта — 400, без приглашения — 403, по ссылке — ок\n'
    else E'FAIL 6 ' || e || ' ' || t || E'\n' end;

  -- 7. Награда: почта + 2 разных дня ответов → A +300, новичку пак; ровно один раз
  select count(*) into pk from public.card_copies k join public.cards c on c.id = k.card_id where c.rarity = 'pack' and k.owner_id = n2u;
  c0 := public.coins_of(ua);
  set local session_replication_role = replica;
  insert into public.answers (user_id, day, kind, body, visibility) values (n2u, today - 1, 'question', 'Вчера', 'all');
  set local session_replication_role = origin;
  perform set_config('request.jwt.claims', json_build_object('sub', n2u, 'role', 'authenticated')::text, true);
  v := public.my_invite_progress();
  t := (v->>'days') || '/' || coalesce(v->>'rewarded', '-');
  perform set_config('role', 'authenticated', true);
  insert into public.answers (user_id, day, kind, body) values (n2u, today, 'question', 'Сегодня');
  perform set_config('role', 'postgres', true);
  v := public.my_invite_progress();
  t := t || ' → ' || (v->>'days') || '/' || coalesce(v->>'rewarded', '-');
  res := res || case when t = '1/- → 2/1' and public.coins_of(ua) = c0 + 300
                      and (select count(*) from public.card_copies k join public.cards c on c.id = k.card_id where c.rarity = 'pack' and k.owner_id = n2u) = pk + 1
                      and (select result from public.invites where invitee = n2u) = 'rewarded'
    then E'ok   7 второй день ответа — A получил 300, новичок — 1 пак; прогресс «1 из 2» → награда\n' else E'FAIL 7 ' || t || ' ' || (public.coins_of(ua) - c0) || E'\n' end;

  -- 8. Повторы ничего не меняют: повторная проверка, новый ответ (Слово), прямые попытки
  perform public.invite_check_reward(n2u);
  perform set_config('request.jwt.claims', json_build_object('sub', n2u, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  delete from public.answers where user_id = n2u and day = today and kind = 'question';
  insert into public.answers (user_id, day, kind, body) values (n2u, today, 'question', 'Сегодня ещё раз');
  insert into public.answers (user_id, day, kind, body) values (n2u, today, 'fill', 'слово');
  perform set_config('role', 'postgres', true);
  begin insert into public.points_ledger (user_id, amount, reason, ref) values (ua, 300, 'invite', 'invite:' || n2u); e := 'ВСТАВИЛ'; exception when others then e := 'нельзя'; end;
  begin insert into public.invite_rewards (invitee, kind, user_id, amount) values (n2u, 'newbie_packs', n2u, 1); e := e || '/ВСТАВИЛ'; exception when others then e := e || '/нельзя'; end;
  res := res || case when public.coins_of(ua) = c0 + 300 and e = 'нельзя/нельзя'
                      and (select count(*) from public.points_ledger where reason = 'invite' and ref = 'invite:' || n2u) = 1
                      and (select count(*) from public.card_copies k join public.cards c on c.id = k.card_id where c.rarity = 'pack' and k.owner_id = n2u) = pk + 1
    then E'ok   8 повторная проверка, новый ответ, вторая запись награды — ничего не меняют (база не даёт)\n' else E'FAIL 8 ' || e || ' ' || (public.coins_of(ua) - c0) || E'\n' end;

  -- 9. Существующий аккаунт по ссылке: «Добавить в друзья», без награды и без пригласившего; своя ссылка — «me»
  perform set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);
  v := public.invite_preview(code2);
  t := public.friend_request(ua);
  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  res := res || case when v->>'user_id' = ua::text and not (v->>'me')::boolean and t = 'sent' and not exists (select 1 from public.invites where invitee = ub)
                      and (public.invite_preview(code2)->>'me')::boolean
    then E'ok   9 у кого уже есть аккаунт: ссылка → заявка в друзья, пригласившим не становится, награды нет; своя ссылка — «это твоя»\n' else E'FAIL 9 ' || coalesce(t, '-') || E'\n' end;

  -- 10. Модератор отключил награды владельцу C: новичку пак есть, C монет нет; в журнале; список приглашений
  perform set_config('request.jwt.claims', json_build_object('sub', um, 'role', 'authenticated')::text, true);
  perform public.mod_invite_block(uc, 'тест');
  v := public.mod_invites(50);
  c0 := public.coins_of(uc);
  set local session_replication_role = replica;
  insert into public.answers (user_id, day, kind, body, visibility) values (n3, today - 1, 'question', 'Вчера', 'all');
  set local session_replication_role = origin;
  perform set_config('request.jwt.claims', json_build_object('sub', n3, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  insert into public.answers (user_id, day, kind, body) values (n3, today, 'question', 'Сегодня');
  perform set_config('role', 'postgres', true);
  res := res || case when (select result from public.invites where invitee = n3) = 'blocked' and public.coins_of(uc) = c0
                      and exists (select 1 from public.invite_rewards where invitee = n3 and kind = 'newbie_packs')
                      and exists (select 1 from public.moderation_log where action = 'invite_block' and target_user = uc)
                      and (select count(*) from jsonb_array_elements(v->'items') x where x->>'invitee' in (n2u::text, n3::text)) = 2
    then E'ok   10 модератор видит приглашения; отключил награды владельцу — ему 0, новичку пак; решение в журнале\n' else E'FAIL 10 ' || coalesce((select result from public.invites where invitee = n3), '-') || E'\n' end;

  -- 11. Лимит из настроек: A уже получил 1 → при лимите 1 следующий — «limit»
  update public.app_settings set value = '1' where key = 'invite_reward_limit';
  update auth.users set raw_user_meta_data = jsonb_build_object('invite', code2) where id = n6;
  perform set_config('request.jwt.claims', json_build_object('sub', n6, 'role', 'authenticated')::text, true);
  perform public.join_site('Третий');
  c0 := public.coins_of(ua);
  set local session_replication_role = replica;
  insert into public.answers (user_id, day, kind, body, visibility) values (n6, today - 1, 'question', 'Вчера', 'all');
  set local session_replication_role = origin;
  perform set_config('role', 'authenticated', true);
  insert into public.answers (user_id, day, kind, body) values (n6, today, 'question', 'Сегодня');
  perform set_config('role', 'postgres', true);
  update public.app_settings set value = '' where key = 'invite_reward_limit';
  res := res || case when (select result from public.invites where invitee = n6) = 'limit' and public.coins_of(ua) = c0
    then E'ok   11 лимит в настройках работает (по умолчанию — без лимита)\n' else E'FAIL 11 ' || coalesce((select result from public.invites where invitee = n6), '-') || E'\n' end;

  -- 12. Приглашённый удалил аккаунт до награды — награды нет и ничего не ломается; удалённый не приглашает
  update auth.users set raw_user_meta_data = jsonb_build_object('invite', code2) where id = n7;
  perform set_config('request.jwt.claims', json_build_object('sub', n7, 'role', 'authenticated')::text, true);
  perform public.join_site('Уйдёт');
  perform public.delete_my_account();
  t := public.invite_check_reward(n7);
  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  perform public.delete_my_account();
  n := (select count(*) from public.invite_resolve(code2, null));
  res := res || case when t = 'invitee_gone' and not exists (select 1 from public.invite_rewards where invitee = n7) and n = 0
    then E'ok   12 приглашённый удалил аккаунт — награды нет, ошибок нет; ссылка удалённого не работает\n' else E'FAIL 12 ' || t || ' ' || n || E'\n' end;

  -- 13. Себя пригласить нельзя (и таблица не даст)
  begin insert into public.invites (invitee, inviter, via) values (ub, ub, 'link'); e := 'ВСТАВИЛ'; exception when others then e := 'нельзя'; end;
  res := res || case when e = 'нельзя' then E'ok   13 пригласить себя нельзя\n' else E'FAIL 13\n' end;

  raise exception E'\n===== РЕЗУЛЬТАТ ТЕСТА «ПРИГЛАШЕНИЯ» (всё откатано) =====\n%\nFAIL-строк: %\n',
    res, (length(res) - length(replace(res, 'FAIL', ''))) / 4;
end
$test$;
