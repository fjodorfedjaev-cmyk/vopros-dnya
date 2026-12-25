-- МАФИЯ: самоотменяющийся тест. Запускать одним запросом после 01_mafia.sql; в конце тест падает — всё откатывается.
-- Нужно: админ и хотя бы 5 участников-не-админов, не сидящих в комнатах «Мафии». Большие составы — тестовой комнатой админа с ботами.
-- Каждая проверка пишет «ok N» или «FAIL N …».
create function pg_temp.login(p uuid) returns text language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p, 'role', 'authenticated')::text, true) $$;
create function pg_temp.try(p_sql text) returns text language plpgsql as $$
begin execute p_sql; return 'ok'; exception when others then return sqlerrm; end $$;
create function pg_temp.st(r bigint) returns public.mafia_rooms language sql as $$ select * from public.mafia_rooms where id = r $$;
create function pg_temp.at(r bigint, s integer) returns uuid language sql as $$ select user_id from public.mafia_players where room_id = r and seat = s $$;
-- k-й (с нуля) живой игрок с ролью
create function pg_temp.role_seat(r bigint, p_role text, k integer default 0) returns integer language sql as $$
  select seat from public.mafia_players where room_id = r and role = p_role and alive order by seat offset k limit 1 $$;
create function pg_temp.role_of(r bigint, s integer) returns text language sql as $$ select role from public.mafia_players where room_id = r and seat = s $$;
create function pg_temp.alive(r bigint, s integer) returns boolean language sql as $$ select alive from public.mafia_players where room_id = r and seat = s $$;
create function pg_temp.fresh(r bigint) returns void language sql as $$ update public.mafia_players set seen_at = now() where room_id = r $$;
create function pg_temp.expire(r bigint) returns void language sql as $$ update public.mafia_rooms set deadline = now() - interval '1 second' where id = r $$;
-- роли по местам принудительно: строка вида 'mafia,commissar,doctor,citizen,citizen'
create function pg_temp.set_roles(r bigint, p text) returns void language sql as $$
  update public.mafia_players x set role = (string_to_array(p, ','))[x.seat + 1] where room_id = r $$;
-- вид комнаты от имени игрока на месте s
create function pg_temp.view_as(r bigint, s integer) returns jsonb language plpgsql as $$
begin perform pg_temp.login(pg_temp.at(r, s)); return public.mafia_view(r); end $$;
-- кому из других видна роль: число чужих ролей в виде игрока
create function pg_temp.others_roles(v jsonb) returns integer language sql as $$
  select count(*)::integer from jsonb_array_elements(v -> 'players') e where not (e ->> 'me')::boolean and e ->> 'role' is not null $$;

do $test$
declare
  u uuid[]; adm uuid; res text := ''; r bigint; r2 bigint; v jsonb; g public.mafia_rooms%rowtype; t text; ok boolean;
  m integer; m2 integer; cm integer; dc integer; c1 integer; c2 integer; c3 integer; k integer; n integer; code text; i integer; ver integer;
begin
  select user_id into adm from public.admins order by user_id limit 1;
  select array_agg(x.id order by x.created_at) into u from (
    select p.id, p.created_at from public.profiles p
     where not exists (select 1 from public.admins a where a.user_id = p.id)
       and not public.mafia_busy(p.id) and not public.user_is_restricted(p.id)
     order by p.created_at limit 5) x;
  if coalesce(array_length(u, 1), 0) < 5 then raise exception 'нужно 5 участников-не-админов'; end if;
  delete from public.user_blocks where blocker = any (u || adm) and blocked = any (u || adm);
  update public.app_settings set value = '100' where key = 'mafia_rooms_per_hour';

  -- 1. Выключатель
  update public.app_settings set value = 'false' where key = 'mafia_enabled';
  perform pg_temp.login(u[1]);
  t := pg_temp.try('select public.mafia_create(3, false)');
  ok := (public.board_flags() ->> 'mafia') = 'false' and (public.board_flags() ? 'shpion');
  perform pg_temp.login(adm);
  r := public.mafia_create(3, true);
  res := res || case when ok and t like '%mafia_off%' and r is not null and (public.board_flags() ->> 'mafia') = 'true' then 'ok 1' else 'FAIL 1 ' || t end || E'\n';
  perform public.mafia_leave(r);
  update public.app_settings set value = 'true' where key = 'mafia_enabled';

  -- 2. Комната, код, блокировки в обе стороны, мало игроков, не хозяин
  perform pg_temp.login(u[1]);
  r := public.mafia_create(2, false);
  code := (pg_temp.st(r)).code;
  t := pg_temp.try('select public.mafia_create(3, false)');
  perform pg_temp.login(u[2]);
  ok := public.mafia_join_code(lower(code)) = r and t like '%mafia_busy%';
  insert into public.user_blocks (blocker, blocked) values (u[1], u[3]);
  perform pg_temp.login(u[3]);
  ok := ok and pg_temp.try('select public.mafia_join_code(''' || code || ''')') like '%room_unavailable%'
        and not exists (select 1 from jsonb_array_elements(public.mafia_list()) e where (e ->> 'id')::bigint = r)
        and pg_temp.try('select public.mafia_view(' || r || ')') like '%room_unavailable%';
  delete from public.user_blocks where blocker = u[1] and blocked = u[3];
  insert into public.user_blocks (blocker, blocked) values (u[3], u[1]);
  ok := ok and pg_temp.try('select public.mafia_join(' || r || ')') like '%room_unavailable%';
  delete from public.user_blocks where blocker = u[3] and blocked = u[1];
  perform public.mafia_join(r);
  perform pg_temp.login(u[4]); perform public.mafia_join(r);
  perform pg_temp.login(u[1]);
  t := pg_temp.try('select public.mafia_start(' || r || ')');
  perform pg_temp.login(u[2]);
  res := res || case when ok and t like '%mafia_few%' and pg_temp.try('select public.mafia_start(' || r || ')') like '%mafia_not_host%'
      and pg_temp.try('select public.mafia_settings(' || r || ', 5)') like '%mafia_not_host%'
      and pg_temp.try('select public.mafia_join_code(''XXXXXX'')') like '%mafia_no_code%' then 'ok 2' else 'FAIL 2 ' || t end || E'\n';

  -- 3. Старт на 5: 1 мафия, комиссар, доктор, 2 мирных; вводная ночь 40 с; во вводную ночь выбирать нельзя
  perform pg_temp.login(u[5]); perform public.mafia_join(r);
  perform pg_temp.login(u[1]); perform public.mafia_start(r);
  g := pg_temp.st(r);
  select count(*) filter (where role = 'mafia'), count(*) filter (where role = 'commissar'), count(*) filter (where role = 'doctor'),
         count(*) filter (where role = 'citizen') into m, cm, dc, c1 from public.mafia_players where room_id = r;
  perform pg_temp.fresh(r);
  t := pg_temp.try('select public.mafia_pick(' || r || ', 0)');
  res := res || case when g.status = 'play' and g.phase = 'intro' and m = 1 and cm = 1 and dc = 1 and c1 = 2
      and extract(epoch from g.deadline - now()) between 38 and 41 and t like '%mafia_phase%' then 'ok 3' else 'FAIL 3 ' || m || cm || dc || c1 || ' ' || t end || E'\n';

  -- 4. Тайны: роли расставим сами: 0 мафия, 1 комиссар, 2 доктор, 3 и 4 мирные
  perform pg_temp.set_roles(r, 'mafia,commissar,doctor,citizen,citizen');
  v := pg_temp.view_as(r, 3);
  ok := (v -> 'my' ->> 'role') = 'citizen' and pg_temp.others_roles(v) = 0 and not (v -> 'my' ? 'team') and not (v -> 'my' ? 'checks');
  v := pg_temp.view_as(r, 0);
  ok := ok and (v -> 'my' ->> 'role') = 'mafia' and jsonb_array_length(v -> 'my' -> 'team') = 1 and pg_temp.others_roles(v) = 0;
  v := pg_temp.view_as(r, 1);
  ok := ok and (v -> 'my' -> 'checks') = '{}'::jsonb and not (v -> 'my' ? 'team') and pg_temp.others_roles(v) = 0;
  perform pg_temp.login(adm);
  ok := ok and pg_temp.try('select public.mafia_view(' || r || ')') like '%mafia_gone%';
  res := res || case when ok and not has_table_privilege('authenticated', 'public.mafia_players', 'select')
      and not has_table_privilege('authenticated', 'public.mafia_rooms', 'select')
      and not has_table_privilege('anon', 'public.mafia_players', 'select')
      and not has_function_privilege('authenticated', 'public.mafia_night_end(bigint)', 'execute')
      and not has_function_privilege('authenticated', 'public.mafia_tick(bigint)', 'execute')
      and not has_function_privilege('authenticated', 'public.mafia_finish(bigint, text, text)', 'execute')
      and not has_function_privilege('authenticated', 'public.mafia_deal(bigint)', 'execute')
      and not has_function_privilege('authenticated', 'public.mafia_vote_check(bigint, boolean)', 'execute')
      and not has_function_privilege('anon', 'public.mafia_view(bigint)', 'execute')
      and not has_function_privilege('anon', 'public.mafia_pick(bigint, integer)', 'execute')
      then 'ok 4' else 'FAIL 4' end || E'\n';

  -- 5. Утро после вводной ночи — день 1, никто не выбыл; в день нельзя ночное и голос
  perform pg_temp.expire(r); perform pg_temp.fresh(r);
  v := pg_temp.view_as(r, 3);
  g := pg_temp.st(r);
  ok := g.phase = 'day' and g.day_no = 1 and (select bool_and(alive) from public.mafia_players where room_id = r);
  res := res || case when ok and pg_temp.try('select public.mafia_pick(' || r || ', 0)') like '%mafia_phase%'
      and pg_temp.try('select public.mafia_vote(' || r || ', 0)') like '%mafia_phase%'
      and extract(epoch from g.deadline - now()) between 115 and 121 then 'ok 5' else 'FAIL 5 ' || g.phase end || E'\n';

  -- 6. Все «Готов» — голосование раньше срока; ничья → переголосование между лидерами; голос не за кандидата — отказ;
  --    снова ничья — никто не выбывает → итог дня → ночь
  for k in 0..4 loop perform pg_temp.login(pg_temp.at(r, k)); perform public.mafia_ready(r); end loop;
  ok := (pg_temp.st(r)).phase = 'vote';
  perform pg_temp.login(pg_temp.at(r, 0));
  ok := ok and pg_temp.try('select public.mafia_vote(' || r || ', 0)') like '%mafia_bad_target%';
  perform public.mafia_vote(r, 3);
  ok := ok and pg_temp.try('select public.mafia_vote(' || r || ', 4)') like '%mafia_voted%';
  perform pg_temp.login(pg_temp.at(r, 1)); perform public.mafia_vote(r, 3);
  perform pg_temp.login(pg_temp.at(r, 2)); perform public.mafia_vote(r, 4);
  perform pg_temp.login(pg_temp.at(r, 3)); perform public.mafia_vote(r, 4);
  perform pg_temp.login(pg_temp.at(r, 4)); perform public.mafia_vote(r, -1);
  g := pg_temp.st(r);
  ok := ok and g.phase = 'revote' and g.candidates = array[3, 4] and g.verdict ->> 'kind' = 'tie';
  v := pg_temp.view_as(r, 0);
  ok := ok and (v -> 'verdict' -> 'votes' ->> '0') = '3';      -- голосование открытое: первые голоса видно
  perform pg_temp.login(pg_temp.at(r, 0));
  ok := ok and pg_temp.try('select public.mafia_vote(' || r || ', 1)') like '%mafia_bad_target%';
  perform public.mafia_vote(r, 3);
  perform pg_temp.login(pg_temp.at(r, 1)); perform public.mafia_vote(r, 4);
  perform pg_temp.login(pg_temp.at(r, 2)); perform public.mafia_vote(r, -1);
  perform pg_temp.login(pg_temp.at(r, 3)); perform public.mafia_vote(r, -1);
  perform pg_temp.login(pg_temp.at(r, 4));
  ok := ok and pg_temp.try('select public.mafia_vote(' || r || ', 4)') like '%mafia_bad_target%';
  perform public.mafia_vote(r, -1);
  g := pg_temp.st(r);
  res := res || case when ok and g.phase = 'verdict' and g.verdict ->> 'kind' = 'tie' and (g.verdict ->> 'round') = '2'
      and (select bool_and(alive) from public.mafia_players where room_id = r) then 'ok 6' else 'FAIL 6 ' || g.phase || ' ' || coalesce(g.verdict::text, '-') end || E'\n';

  -- 7. Ночь: ночь не кончается раньше срока; проверки выбора; номер версии от ночных выборов не меняется (не подсказывает)
  perform pg_temp.expire(r); perform pg_temp.fresh(r);
  perform pg_temp.view_as(r, 3);
  ok := (pg_temp.st(r)).phase = 'night' and extract(epoch from (pg_temp.st(r)).deadline - now()) between 38 and 41;
  ver := (pg_temp.st(r)).version;
  perform pg_temp.login(pg_temp.at(r, 0));
  ok := ok and pg_temp.try('select public.mafia_pick(' || r || ', 0)') like '%mafia_bad_target%';
  perform public.mafia_pick(r, 4);
  perform pg_temp.login(pg_temp.at(r, 1));
  ok := ok and pg_temp.try('select public.mafia_pick(' || r || ', 1)') like '%mafia_bad_target%';
  perform public.mafia_pick(r, 0);                                  -- комиссар проверяет мафию
  perform pg_temp.login(pg_temp.at(r, 2)); perform public.mafia_pick(r, 4);   -- доктор лечит ту, кого выбрала мафия
  perform pg_temp.login(pg_temp.at(r, 3)); perform public.mafia_pick(r, 0);   -- мирный — «пустышка»
  perform pg_temp.login(pg_temp.at(r, 4));
  ok := ok and pg_temp.try('select public.mafia_pick(' || r || ', 4)') like '%mafia_bad_target%';
  perform public.mafia_pick(r, 1);
  perform pg_temp.fresh(r);
  perform pg_temp.view_as(r, 3);
  ok := ok and (pg_temp.st(r)).phase = 'night' and (pg_temp.st(r)).version = ver;
  -- мафия видит отметку своей команды, мирный — нет
  v := pg_temp.view_as(r, 0);
  ok := ok and (v -> 'my' -> 'team' -> 0 ->> 'pick') = '4';
  v := pg_temp.view_as(r, 3);
  res := res || case when ok and v::text not like '%"team"%' and (v -> 'my' ->> 'pick') = '0' then 'ok 7' else 'FAIL 7' end || E'\n';

  -- 8. Доктор спас — «никто не выбыл»; комиссар узнал «мафия» (видно только ему); лечить того же снова нельзя
  perform pg_temp.expire(r); perform pg_temp.fresh(r);
  v := pg_temp.view_as(r, 3);
  g := pg_temp.st(r);
  ok := g.phase = 'day' and g.day_no = 2 and (g.night_result -> 'victim') = 'null'::jsonb and pg_temp.alive(r, 4)
        and v::text not like '%checks%';
  v := pg_temp.view_as(r, 1);
  ok := ok and (v -> 'my' -> 'checks' ->> '0') = 'true';
  -- день 2: голосуем мирного 3 (выбывает, роль видна всем) — мирный
  for k in 0..4 loop perform pg_temp.login(pg_temp.at(r, k)); perform public.mafia_ready(r); end loop;
  perform pg_temp.login(pg_temp.at(r, 0)); perform public.mafia_vote(r, 3);
  perform pg_temp.login(pg_temp.at(r, 1)); perform public.mafia_vote(r, 3);
  perform pg_temp.login(pg_temp.at(r, 2)); perform public.mafia_vote(r, 3);
  perform pg_temp.login(pg_temp.at(r, 4)); perform public.mafia_vote(r, 3);
  ok := ok and (pg_temp.st(r)).phase = 'vote';                       -- ждём 3-го (он на месте)
  update public.mafia_players set seen_at = now() - interval '1 minute' where room_id = r and seat = 3;   -- без связи — не ждём
  perform pg_temp.expire(r);
  v := pg_temp.view_as(r, 4);
  g := pg_temp.st(r);
  ok := ok and g.phase = 'verdict' and g.verdict ->> 'kind' = 'out' and (g.verdict ->> 'seat') = '3' and not pg_temp.alive(r, 3)
        and pg_temp.others_roles(v) = 1;
  -- выбывший не видит чужих ролей и не может действовать
  perform pg_temp.fresh(r);
  v := pg_temp.view_as(r, 3);
  res := res || case when ok and pg_temp.others_roles(v) = 0 and pg_temp.try('select public.mafia_ready(' || r || ')') like '%mafia_phase%'
      then 'ok 8' else 'FAIL 8 ' || g.phase || ' ' || coalesce(g.verdict::text, '-') end || E'\n';

  -- 9. Ночь 2: доктор не может лечить того же; мафия выбирает 4 — выбыл(а); выбывший не может выбирать
  perform pg_temp.expire(r); perform pg_temp.fresh(r);
  perform pg_temp.view_as(r, 4);
  perform pg_temp.login(pg_temp.at(r, 2));
  ok := (pg_temp.st(r)).phase = 'night' and pg_temp.try('select public.mafia_pick(' || r || ', 4)') like '%mafia_same_heal%';
  perform public.mafia_pick(r, 2);                                   -- себя можно
  perform pg_temp.login(pg_temp.at(r, 3));
  ok := ok and pg_temp.try('select public.mafia_pick(' || r || ', 0)') like '%mafia_out%';
  perform pg_temp.login(pg_temp.at(r, 0)); perform public.mafia_pick(r, 4);
  perform pg_temp.expire(r); perform pg_temp.fresh(r);
  v := pg_temp.view_as(r, 0);
  g := pg_temp.st(r);
  res := res || case when ok and g.phase = 'day' and (g.night_result ->> 'victim') = '4' and (g.night_result ->> 'role') = 'citizen'
      and not pg_temp.alive(r, 4) and pg_temp.others_roles(v) = 2 then 'ok 9' else 'FAIL 9 ' || g.phase || ' ' || coalesce(g.night_result::text, '-') end || E'\n';

  -- 10. Голосуем мафию — победа мирных; в конце все роли видны всем; «Сыграть ещё» — новая партия
  perform pg_temp.login(pg_temp.at(r, 1)); perform public.mafia_ready(r);
  perform pg_temp.login(pg_temp.at(r, 2)); perform public.mafia_ready(r);
  perform pg_temp.login(pg_temp.at(r, 0)); perform public.mafia_ready(r);
  perform pg_temp.login(pg_temp.at(r, 0)); perform public.mafia_vote(r, 1);
  perform pg_temp.login(pg_temp.at(r, 1)); perform public.mafia_vote(r, 0);
  perform pg_temp.login(pg_temp.at(r, 2)); perform public.mafia_vote(r, 0);
  g := pg_temp.st(r);
  v := pg_temp.view_as(r, 3);
  ok := g.status = 'finished' and g.winner = 'town' and pg_temp.others_roles(v) = 4 and (v -> 'verdict' ->> 'seat') = '0';
  perform pg_temp.login(pg_temp.at(r, 2));
  ok := ok and pg_temp.try('select public.mafia_again(' || r || ')') like '%mafia_not_host%';
  perform pg_temp.fresh(r);
  perform pg_temp.login(u[1]); perform public.mafia_again(r);
  g := pg_temp.st(r);
  res := res || case when ok and g.status = 'play' and g.phase = 'intro' and g.game_no = 2 and g.winner is null
      and (select bool_and(alive) and count(*) = 5 from public.mafia_players where room_id = r) then 'ok 10' else 'FAIL 10 ' || g.status end || E'\n';

  -- 11. Победа мафии: мафии стало не меньше, чем остальных. Вышедший — выбыл, роль открыта; хозяин передан
  perform pg_temp.set_roles(r, 'citizen,doctor,mafia,commissar,citizen');
  perform pg_temp.expire(r); perform pg_temp.fresh(r);
  perform pg_temp.view_as(r, 1);
  perform pg_temp.login(u[1]); perform public.mafia_leave(r);       -- хозяин (место 0, мирный) вышел
  g := pg_temp.st(r);
  v := pg_temp.view_as(r, 4);
  ok := g.status = 'play' and g.creator <> u[1] and not pg_temp.alive(r, 0)
        and exists (select 1 from jsonb_array_elements(v -> 'players') e where (e ->> 'seat') = '0' and e ->> 'role' = 'citizen' and e ->> 'out_how' = 'left');
  perform pg_temp.login(u[1]);
  ok := ok and pg_temp.try('select public.mafia_view(' || r || ')') like '%mafia_gone%';
  -- голосуем доктора (1), потом ночью мафия выбирает комиссара → 1 мафия против 1 мирного — победа мафии
  for k in 1..4 loop perform pg_temp.login(pg_temp.at(r, k)); perform public.mafia_ready(r); end loop;
  for k in 2..4 loop perform pg_temp.login(pg_temp.at(r, k)); perform public.mafia_vote(r, 1); end loop;
  perform pg_temp.login(pg_temp.at(r, 1)); perform public.mafia_vote(r, -1);
  ok := ok and (pg_temp.st(r)).phase = 'verdict' and not pg_temp.alive(r, 1);
  perform pg_temp.expire(r); perform pg_temp.fresh(r); perform pg_temp.view_as(r, 2);
  perform pg_temp.login(pg_temp.at(r, 2)); perform public.mafia_pick(r, 3);
  perform pg_temp.expire(r); perform pg_temp.fresh(r); perform pg_temp.view_as(r, 2);
  g := pg_temp.st(r);
  res := res || case when ok and g.status = 'finished' and g.winner = 'mafia' and (g.night_result ->> 'victim') = '3' then 'ok 11' else 'FAIL 11 ' || g.status || ' ' || coalesce(g.winner, '-') end || E'\n';

  -- 12. Число мафии: 12 → 4, 9 → 3, 8 → 2, 6 → 2 (тестовая комната с ботами)
  perform pg_temp.login(adm);
  r2 := public.mafia_create(3, true);
  for i in 1..11 loop perform public.mafia_add_bot(r2); end loop;
  t := pg_temp.try('select public.mafia_add_bot(' || r2 || ')');
  ok := t like '%mafia_full%';
  perform public.mafia_start(r2);
  ok := ok and (select count(*) from public.mafia_players where room_id = r2 and role = 'mafia') = 4
        and (select count(*) from public.mafia_players where room_id = r2 and role = 'commissar') = 1
        and (select count(*) from public.mafia_players where room_id = r2 and role = 'doctor') = 1;
  -- 9, 8, 6: заново через mafia_deal с меньшим составом (лишние «вышли» до раздачи)
  update public.mafia_players set left_at = now() where room_id = r2 and seat between 9 and 11;
  perform public.mafia_deal(r2);
  ok := ok and (select count(*) from public.mafia_players where room_id = r2 and role = 'mafia' and left_at is null) = 3;
  update public.mafia_players set left_at = now() where room_id = r2 and seat = 8;
  perform public.mafia_deal(r2);
  ok := ok and (select count(*) from public.mafia_players where room_id = r2 and role = 'mafia' and left_at is null) = 2;
  update public.mafia_players set left_at = now() where room_id = r2 and seat in (6, 7);
  perform public.mafia_deal(r2);
  res := res || case when ok and (select count(*) from public.mafia_players where room_id = r2 and role = 'mafia' and left_at is null) = 2
      then 'ok 12' else 'FAIL 12 ' || t end || E'\n';

  -- 13. Выбор мафии большинством (2 против 1); ничья — одна из выбранных; выбывшая мафия не видит команду
  update public.mafia_players set left_at = null where room_id = r2;
  perform pg_temp.set_roles(r2, 'citizen,mafia,mafia,mafia,commissar,doctor,citizen,citizen,citizen,citizen,citizen,citizen');
  update public.mafia_rooms set phase = 'night', phase_at = now() + interval '1 hour', deadline = now() - interval '1 second' where id = r2;
  update public.mafia_players set pick = case seat when 1 then 6 when 2 then 6 when 3 then 7 end where room_id = r2;
  perform pg_temp.fresh(r2);
  perform public.mafia_night_end(r2);
  ok := not pg_temp.alive(r2, 6) and pg_temp.alive(r2, 7);
  update public.mafia_rooms set phase = 'night', status = 'play' where id = r2;
  update public.mafia_players set pick = case seat when 1 then 8 when 2 then 9 end where room_id = r2;
  perform public.mafia_night_end(r2);
  ok := ok and (pg_temp.alive(r2, 8) <> pg_temp.alive(r2, 9));
  -- мафия 1 выбыла: в её виде нет команды и чужих живых ролей
  update public.mafia_players set alive = false, out_how = 'vote' where room_id = r2 and seat = 1;
  update public.mafia_players set bot_name = null where room_id = r2 and seat = 1;   -- смотрим от имени «человека»
  update public.mafia_players set user_id = u[2] where room_id = r2 and seat = 1;
  v := pg_temp.view_as(r2, 1);
  res := res || case when ok and not (v -> 'my' ? 'team')
      and (select count(*) from jsonb_array_elements(v -> 'players') e where (e ->> 'alive')::boolean and e ->> 'role' is not null) = 0
      then 'ok 13' else 'FAIL 13' end || E'\n';

  -- 14. Вышла вся мафия — победа мирных
  update public.mafia_players set user_id = md5('mafia-bot-x1')::uuid, bot_name = 'x' where room_id = r2 and seat = 1;
  perform pg_temp.login(adm);
  update public.mafia_players set alive = false where room_id = r2 and seat in (2, 3);
  perform public.mafia_check_end(r2);
  res := res || case when (pg_temp.st(r2)).status = 'finished' and (pg_temp.st(r2)).winner = 'town' then 'ok 14' else 'FAIL 14' end || E'\n';

  -- 15. Ограничения: комнат в час, ограниченный аккаунт, тестовая — только админу, неверные настройки
  update public.app_settings set value = '1' where key = 'mafia_rooms_per_hour';
  perform pg_temp.login(u[1]);                 -- уже открывал комнату в тесте 2 и вышел из неё
  t := pg_temp.try('select public.mafia_create(3, false)');
  insert into public.user_restrictions (user_id) values (u[1]);
  ok := t like '%mafia_limit%' and pg_temp.try('select public.mafia_create(3, false)') like '%restricted%';
  delete from public.user_restrictions where user_id = u[1];
  update public.app_settings set value = '100' where key = 'mafia_rooms_per_hour';
  res := res || case when ok and pg_temp.try('select public.mafia_create(3, true)') like '%not_admin%'
      and pg_temp.try('select public.mafia_create(11, false)') like '%mafia_bad_settings%'
      and pg_temp.try('select public.mafia_create(0, false)') like '%mafia_bad_settings%' then 'ok 15' else 'FAIL 15 ' || t end || E'\n';

  -- 16. Чистка: лобби без людей — закрыто; партия без людей — закончена; старые — удалены
  perform pg_temp.login(u[1]);
  r2 := public.mafia_create(3, false);
  update public.mafia_players set seen_at = now() - interval '11 minutes' where room_id = r2;
  perform public.mafia_cleanup();
  ok := (pg_temp.st(r2)).status = 'cancelled' and (pg_temp.st(r2)).end_reason = 'idle';
  update public.mafia_rooms set finished_at = now() - interval '8 days' where id = r2;
  perform public.mafia_cleanup();
  ok := ok and not exists (select 1 from public.mafia_rooms where id = r2);
  perform pg_temp.login(adm);
  r2 := public.mafia_create(3, true);
  for i in 1..4 loop perform public.mafia_add_bot(r2); end loop;
  perform public.mafia_start(r2);
  update public.mafia_players set seen_at = now() - interval '11 minutes' where room_id = r2 and bot_name is null;
  perform public.mafia_cleanup();
  res := res || case when ok and (pg_temp.st(r2)).status = 'finished' and (pg_temp.st(r2)).end_reason = 'idle' then 'ok 16' else 'FAIL 16' end || E'\n';

  -- 17. Боты в тестовой комнате доводят партию до конца сами (случайные шаги, без ошибок), 8 игроков
  perform pg_temp.login(adm);
  r2 := public.mafia_create(1, true);
  for i in 1..7 loop perform public.mafia_add_bot(r2); end loop;
  perform public.mafia_start(r2);
  n := 0;
  for i in 1..400 loop
    exit when (pg_temp.st(r2)).status <> 'play';
    update public.mafia_rooms set phase_at = now() - interval '5 seconds',
           deadline = case when random() < 0.35 then now() - interval '1 second' else deadline end where id = r2;
    perform pg_temp.fresh(r2);
    g := pg_temp.st(r2);
    if (select alive from public.mafia_players where room_id = r2 and user_id = adm) then
      if g.phase = 'night' then
        t := pg_temp.try('select public.mafia_pick(' || r2 || ', ' || (select seat from public.mafia_players where room_id = r2 and alive order by random() limit 1) || ')');
        if t <> 'ok' and t not like '%mafia_bad_target%' and t not like '%mafia_same_heal%' and t not like '%mafia_phase%' then raise exception 'шаг 17: %', t; end if;
      elsif g.phase = 'day' then
        t := pg_temp.try('select public.mafia_ready(' || r2 || ')');
        if t <> 'ok' and t not like '%mafia_phase%' then raise exception 'шаг 17: %', t; end if;
      elsif g.phase in ('vote', 'revote') and (select vote from public.mafia_players where room_id = r2 and user_id = adm) is null then
        t := pg_temp.try('select public.mafia_vote(' || r2 || ', ' || coalesce((select seat from public.mafia_players where room_id = r2 and alive and user_id <> adm
               and (g.phase = 'vote' or seat = any (g.candidates)) order by random() limit 1), -1) || ')');
        -- этап мог смениться прямо сейчас (боты довели голосование до переголосования)
        if t <> 'ok' and t not like '%mafia_phase%' and t not like '%mafia_bad_target%' and t not like '%mafia_voted%' then raise exception 'шаг 17: %', t; end if;
      end if;
    end if;
    v := public.mafia_view(r2);
    n := n + 1;
  end loop;
  res := res || case when (pg_temp.st(r2)).status = 'finished' and (pg_temp.st(r2)).winner is not null then 'ok 17 (' || n || ' шагов, победа: ' || (pg_temp.st(r2)).winner || ')'
      else 'FAIL 17 ' || (pg_temp.st(r2)).status || ' ' || coalesce((pg_temp.st(r2)).phase, '-') end || E'\n';

  -- 18. «Что нового»: при включении запись открылась (если миграция whatsnew_10 применена)
  if exists (select 1 from public.whats_new where title = 'Настольная игра «Мафия»') then
    res := res || case when exists (select 1 from public.whats_new w where w.title = 'Настольная игра «Мафия»' and not w.hidden and w.seq is not null)
        and not exists (select 1 from public.whats_new_on_switch where setting_key = 'mafia_enabled') then 'ok 18 (что нового)' else 'FAIL 18' end || E'\n';
  end if;

  raise exception E'ИТОГ:\n%', res;
end $test$;
