-- ОПЫТ, УРОВНИ, РЕЙТИНГ: самоотменяющийся тест (база Supabase, после 01_xp.sql). В конце намеренно падает — всё откатывается.
do $test$
declare
  res text := ''; e text; t text; n integer; v jsonb; c0 numeric; x0 numeric;
  u uuid[] := array[gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid()];
  a uuid := gen_random_uuid(); b uuid := gen_random_uuid(); c uuid := gen_random_uuid(); dd uuid := gen_random_uuid(); g uuid := gen_random_uuid();
  today date := public.today_tallinn(); i integer; k integer; sid bigint; did bigint; cp bigint; lid bigint; cid bigint;
  prior integer[] := array[0, 1, 2, 3, 4, 10, -2, 2];   -- дней подряд до вчера (−2: были позавчера и раньше, вчера нет)
  want numeric[] := array[50, 55, 60, 65, 75, 75, 50, 60];
begin
  insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  select '00000000-0000-0000-0000-000000000000', x, 'authenticated', 'authenticated', 'xp-' || left(x::text, 8) || '@test.invalid', 'x', now(), now(), now(), '{}', '{}'
    from unnest(u || array[a, b, c, dd, g]) x;
  insert into public.profiles (id, display_name, color) select x, 'Тест ' || left(x::text, 4), '#12806F' from unnest(u || array[a, b, c, dd, g]) x;
  update public.app_settings set value = 'false' where key = 'streak_bonus_enabled';

  -- 1. Сайт не может начислить опыт, изменить журнал, состояние, настройки
  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  n := 0;
  begin perform 1 from public.xp_events; n := n + 1; exception when others then null; end;
  begin insert into public.xp_events (user_id, source, ref, amount) values (a, 'question', 'x', 1000); n := n + 1; exception when others then null; end;
  begin perform 1 from public.xp_state; n := n + 1; exception when others then null; end;
  begin update public.xp_state set xp = 99999 where user_id = a; n := n + 1; exception when others then null; end;
  begin perform public.xp_add(a, 'question', 'hack', 99999); n := n + 1; exception when others then null; end;
  begin perform public.xp_try(a, 'question', 'hack', 99999); n := n + 1; exception when others then null; end;
  begin update public.app_settings set value = '9999' where key = 'xp_question'; n := n + 1; exception when others then null; end;
  begin insert into public.points_ledger (user_id, amount, reason, ref) values (a, 100, 'level', 'level:99'); n := n + 1; exception when others then null; end;
  perform set_config('role', 'postgres', true);
  begin update public.xp_events set amount = 1 where id = (select min(id) from public.xp_events); e := 'ИЗМЕНИЛ'; exception when others then e := sqlerrm; end;
  res := res || case when n = 0 and e = 'xp_log_readonly'
    then E'ok   1 журнал, состояние, настройки и монеты за уровень сайту недоступны; журнал не правится даже владельцем базы\n' else E'FAIL 1 ' || n || ' ' || e || E'\n' end;

  -- 2. Ежедневное задание и множитель серии: дни 1–5 и дальше, разрыв серии
  for i in 1 .. 8 loop
    set local session_replication_role = replica;
    if prior[i] > 0 then
      insert into public.answers (user_id, day, kind, body, visibility) select u[i], today - gs.j, 'question', 'было', 'all' from generate_series(1, prior[i]) gs(j);
    elsif prior[i] = -2 then
      insert into public.answers (user_id, day, kind, body, visibility) select u[i], today - gs.j, 'question', 'было', 'all' from generate_series(2, 5) gs(j);
    end if;
    set local session_replication_role = origin;
  end loop;
  t := '';
  for i in 1 .. 8 loop
    perform set_config('request.jwt.claims', json_build_object('sub', u[i], 'role', 'authenticated')::text, true);
    perform set_config('role', 'authenticated', true);
    insert into public.answers (user_id, day, kind, body) values (u[i], today, 'question', 'Сегодня');
    perform set_config('role', 'postgres', true);
    t := t || coalesce((select amount::text from public.xp_events where user_id = u[i] and source = 'question' and ref = today::text), '-') || ' ';
  end loop;
  res := res || case when t = (select string_agg(w::numeric(12,2)::text, ' ') || ' ' from unnest(want) w)
    then E'ok   2 Вопрос дня: день серии 1–4 — 50/55/60/65, 5-й и дальше — 75, после разрыва — снова 50\n' else E'FAIL 2 ' || t || E'\n' end;

  -- 3. Слово и Выбор в тот же день; повтор (удалил и ответил снова) ничего не даёт; бонус серии монетами выключен
  perform set_config('request.jwt.claims', json_build_object('sub', u[1], 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  insert into public.answers (user_id, day, kind, body) values (u[1], today, 'fill', 'слово');
  delete from public.answers where user_id = u[1] and day = today and kind = 'question';
  insert into public.answers (user_id, day, kind, body) values (u[1], today, 'question', 'Ещё раз');
  perform set_config('role', 'postgres', true);
  x0 := (select xp from public.xp_state where user_id = u[1]);
  res := res || case when x0 = 100 and (select count(*) from public.xp_events where user_id = u[1]) = 2
                      and not exists (select 1 from public.points_ledger where user_id = u[8] and reason = 'streak')
    then E'ok   3 Вопрос 50 + Слово 50; повторный ответ — без опыта; на 3-й день серии монет за серию нет (выключено)\n' else E'FAIL 3 ' || coalesce(x0::text, '-') || E'\n' end;

  -- 4. Одобренный вопрос (+20 один раз), открытие из колоды (30), пак (10)
  insert into public.suggestions (user_id, kind, text, status) values (a, 'question', 'Тестовый вопрос опыта?', 'pending') returning id into sid;
  update public.suggestions set status = 'approved', reviewed_at = now() where id = sid;
  update public.suggestions set reviewed_at = now() where id = sid;
  select k.id into cp from public.card_copies k limit 1;
  insert into public.card_events (copy_id, kind, to_user, price) values (cp, 'open', a, 300);
  insert into public.card_events (copy_id, kind, from_user) values (cp, 'unpack', a);
  insert into public.card_events (copy_id, kind, to_user) values (cp, 'grant', a);
  res := res || case when (select string_agg(source || '=' || amount::integer, ',' order by source) from public.xp_events where user_id = a) = 'card_open=30,pack_open=10,suggest=20'
    then E'ok   4 одобренный вопрос +20 (один раз), колода +30, пак +10, выдача пака — без опыта\n'
    else E'FAIL 4 ' || coalesce((select string_agg(source || '=' || amount, ',') from public.xp_events where user_id = a), '-') || E'\n' end;

  -- 5. Лавка: продавец 0,02 за монету, покупатель — ничего; игры: Сектор и Зигзаг 0,1 за монету, подарки и казино — ничего
  insert into public.card_listings (copy_id, seller_id, price, status, buyer_id, fee, closed_at) values (cp, b, 500, 'sold', c, 25, now()) returning id into lid;
  insert into public.points_ledger (user_id, amount, reason, ref) values (b, 20, 'game', gen_random_uuid()::text), (b, 15, 'game', 'zigzag:' || gen_random_uuid()),
                                                                          (b, 100, 'game', 'gift:test');
  res := res || case when (select string_agg(source || '=' || amount, ',' order by source) from public.xp_events where user_id = b) = 'game_sector=2.00,game_zigzag=1.50,market_sale=10.00'
                      and not exists (select 1 from public.xp_events where user_id = c)
    then E'ok   5 продажа за 500 — продавцу 10, покупателю 0; Сектор 20 монет — 2, Зигзаг 15 — 1,5; подарок — 0\n'
    else E'FAIL 5 ' || coalesce((select string_agg(source || '=' || amount, ',') from public.xp_events where user_id = b), '-') || E'\n' end;

  -- 6. Дуэль: обоим по 0,02 за очко
  insert into public.sector_duels (p1, p2, stake, seed, status, p1_score, p2_score) values (c, dd, 10, 1, 'playing', 100, 50) returning id into did;
  update public.sector_duels set status = 'finished', finished_at = now() where id = did;
  res := res || case when (select amount from public.xp_events where user_id = c and source = 'duel') = 2 and (select amount from public.xp_events where user_id = dd and source = 'duel') = 1
    then E'ok   6 дуэль 100 : 50 — по 0,02 за очко (2 и 1)\n' else E'FAIL 6\n' end;

  -- 7. Уровни: 350 опыта сразу — уровни 2 и 3, монеты 20 + 30 ровно один раз; окно «Уровень 3! +50»
  c0 := public.coins_of(g);
  perform public.xp_add(g, 'suggest', 'test-big', 350);
  perform public.xp_add(g, 'suggest', 'test-big', 350);
  perform public.xp_add(g, 'suggest', 'test-small', 10);
  perform set_config('request.jwt.claims', json_build_object('sub', g, 'role', 'authenticated')::text, true);
  v := public.my_xp();
  perform public.xp_level_seen();
  res := res || case when (v->>'level')::int = 3 and public.coins_of(g) = c0 + 50 and (v->'new_levels'->>'coins')::int = 50 and (v->'new_levels'->>'to')::int = 3
                      and (select count(*) from public.points_ledger where user_id = g and reason = 'level') = 2
                      and public.my_xp()->'new_levels' = 'null'::jsonb and (v->>'floor')::numeric = 300 and (v->>'next')::numeric = 600
    then E'ok   7 360 опыта: уровень 3 (порог 300, следующий 600), монеты за уровни 2 и 3 (20+30) один раз; окно «+50» показано и закрыто\n'
    else E'FAIL 7 ' || coalesce(v::text, '-') || ' ' || (public.coins_of(g) - c0) || E'\n' end;

  -- 8. Числа — из настроек: опыт за Вопрос 70
  update public.app_settings set value = '70' where key = 'xp_question';
  perform set_config('request.jwt.claims', json_build_object('sub', dd, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  insert into public.answers (user_id, day, kind, body) values (dd, today, 'question', 'x');
  perform set_config('role', 'postgres', true);
  update public.app_settings set value = '50' where key = 'xp_question';
  res := res || case when (select amount from public.xp_events where user_id = dd and source = 'question') = 70
    then E'ok   8 размер опыта берётся из настроек (поменяли на 70 — начислено 70)\n' else E'FAIL 8\n' end;

  -- 9. Рейтинг друзей: я и друзья; заблокированный, удалённый, не-друг — не видны; неделя и всё время
  insert into public.friendships (user_a, user_b) values (least(a, b), greatest(a, b)), (least(a, c), greatest(a, c)), (least(a, u[2]), greatest(a, u[2])), (least(a, u[3]), greatest(a, u[3]));
  insert into public.xp_events (user_id, source, ref, amount, created_at) values (b, 'suggest', 'old', 500, now() - interval '20 days');
  update public.xp_state set xp = xp + 500 where user_id = b;
  insert into public.user_blocks (blocker, blocked) select a, u[2];
  update public.profiles set deleted_at = now() where id = u[3];
  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated')::text, true);
  v := public.xp_rating('friends', 'all');
  t := (select string_agg(case when x->>'user_id' = a::text then 'A' when x->>'user_id' = b::text then 'B' when x->>'user_id' = c::text then 'C' else '?' end, ',' order by (x->>'rank')::int) from jsonb_array_elements(v->'items') x);
  v := public.xp_rating('friends', 'week');
  t := t || ' / ' || (select string_agg(case when x->>'user_id' = a::text then 'A' when x->>'user_id' = b::text then 'B' when x->>'user_id' = c::text then 'C' else '?' end, ',' order by (x->>'rank')::int) from jsonb_array_elements(v->'items') x);
  begin perform public.xp_rating('all', 'all'); e := 'none'; exception when others then e := sqlerrm; end;
  res := res || case when t = 'B,A,C / A,B,C' and e = 'bad_scope'
    then E'ok   9 рейтинг друзей: за всё время B (старые 500) первый, за неделю — A; заблокированный и удалённый не видны; общего рейтинга нет\n'
    else E'FAIL 9 ' || coalesce(t, '-') || ' ' || e || E'\n' end;

  -- 10. Рейтинг компании: только участники моей компании
  perform set_config('request.jwt.claims', json_build_object('sub', c, 'role', 'authenticated')::text, true);
  cid := public.company_create('Компания опыта');
  insert into public.company_members (company_id, user_id) values (cid, dd);
  v := public.xp_rating('company', 'all');
  t := (select string_agg(case when x->>'user_id' = c::text then 'C' when x->>'user_id' = dd::text then 'D' else '?' end, ',' order by (x->>'rank')::int) from jsonb_array_elements(v->'items') x);
  perform set_config('request.jwt.claims', json_build_object('sub', b, 'role', 'authenticated')::text, true);
  v := public.xp_rating('company', 'all');
  res := res || case when t = 'D,C' and jsonb_array_length(v->'items') = 1 and not (v->>'in_company')::boolean
    then E'ok   10 рейтинг компании — только её участники; без компании — только я\n' else E'FAIL 10 ' || coalesce(t, '-') || E'\n' end;

  -- 11. Мини-профиль показывает уровень; сумма журнала = опыт в состоянии у всех
  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated')::text, true);
  v := public.member_profile(g);
  n := (select count(*) from public.xp_state s where s.xp <> (select coalesce(sum(e.amount), 0) from public.xp_events e where e.user_id = s.user_id));
  res := res || case when (v->>'level')::int = 3 and n = 0
    then E'ok   11 мини-профиль: уровень 3; у всех опыт = сумма журнала\n' else E'FAIL 11 ' || coalesce(v->>'level', '-') || ' ' || n || E'\n' end;

  raise exception E'\n===== РЕЗУЛЬТАТ ТЕСТА «ОПЫТ, УРОВНИ, РЕЙТИНГ» (всё откатано) =====\n%\nFAIL-строк: %\n',
    res, (length(res) - length(replace(res, 'FAIL', ''))) / 4;
end
$test$;
