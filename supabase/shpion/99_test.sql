-- ШПИОН: самоотменяющийся тест. Запускать одним запросом после 01_shpion.sql; в конце тест падает — всё откатывается.
-- Нужно: админ и хотя бы 4 участника-не-админа, не сидящие в комнатах «Шпиона». Большие составы (9–10 игроков,
-- два шпиона) — тестовой комнатой админа с ботами. Каждая проверка пишет «ok N» или «FAIL N …».
create function pg_temp.login(p uuid) returns text language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p, 'role', 'authenticated')::text, true) $$;
create function pg_temp.try(p_sql text) returns text language plpgsql as $$
begin execute p_sql; return 'ok'; exception when others then return sqlerrm; end $$;
create function pg_temp.st(r bigint) returns public.shpion_rooms language sql as $$ select * from public.shpion_rooms where id = r $$;
create function pg_temp.at(r bigint, s integer) returns uuid language sql as $$ select user_id from public.shpion_players where room_id = r and seat = s $$;
create function pg_temp.spy_seat(r bigint) returns integer language sql as $$ select min(seat) from public.shpion_players where room_id = r and spy and left_at is null $$;
create function pg_temp.town_seat(r bigint, k integer) returns integer language sql as $$
  select seat from public.shpion_players where room_id = r and not spy and left_at is null order by seat offset k limit 1 $$;
create function pg_temp.score(r bigint, s integer) returns integer language sql as $$ select score from public.shpion_players where room_id = r and seat = s $$;
create function pg_temp.scores(r bigint) returns text language sql as $$
  select string_agg(seat || ':' || score, ',' order by seat) from public.shpion_players where room_id = r $$;
-- все люди в комнате «на месте»
create function pg_temp.fresh(r bigint) returns void language sql as $$ update public.shpion_players set seen_at = now() where room_id = r $$;

do $test$
declare
  u uuid[]; adm uuid; res text := ''; r bigint; r2 bigint; v jsonb; g public.shpion_rooms%rowtype; t text; ok boolean;
  s_spy integer; a integer; b integer; c integer; k integer; n integer; code text; pl integer; wrong integer; i integer;
  procedure_ok integer := 0;
begin
  select user_id into adm from public.admins order by user_id limit 1;
  select array_agg(x.id order by x.created_at) into u from (
    select p.id, p.created_at from public.profiles p
     where not exists (select 1 from public.admins a where a.user_id = p.id)
       and not public.shpion_busy(p.id) and not public.user_is_restricted(p.id)
     order by p.created_at limit 4) x;
  if coalesce(array_length(u, 1), 0) < 4 then raise exception 'нужно 4 участника-не-админа'; end if;
  delete from public.user_blocks where blocker = any (u || adm) and blocked = any (u || adm);
  update public.app_settings set value = '100' where key = 'shpion_rooms_per_hour';

  -- 1. Выключатель: выключено — людям нельзя, админу можно (проверить)
  update public.app_settings set value = 'false' where key = 'shpion_enabled';
  perform pg_temp.login(u[1]);
  t := pg_temp.try('select public.shpion_create(3, 0, false)');
  perform pg_temp.login(adm);
  r := public.shpion_create(1, 0, true);
  res := res || case when t like '%shpion_off%' and r is not null and (public.board_flags() ->> 'shpion') = 'true' then 'ok 1' else 'FAIL 1 ' || t end || E'\n';
  perform public.shpion_leave(r);
  perform pg_temp.login(u[1]);
  res := res || case when (public.board_flags() ->> 'shpion') = 'false' then 'ok 1b' else 'FAIL 1b' end || E'\n';
  update public.app_settings set value = 'true' where key = 'shpion_enabled';

  -- 2. Комната, вход по коду, блокировка в обе стороны, мало игроков, не хозяин
  perform pg_temp.login(u[1]);
  r := public.shpion_create(3, 1, false);
  code := (pg_temp.st(r)).code;
  t := pg_temp.try('select public.shpion_create(3, 0, false)');            -- уже в комнате
  perform pg_temp.login(u[2]);
  ok := public.shpion_join_code(lower(code)) = r;
  insert into public.user_blocks (blocker, blocked) values (u[1], u[3]);
  perform pg_temp.login(u[3]);
  res := res || case when ok and t like '%shpion_busy%'
      and pg_temp.try('select public.shpion_join_code(''' || code || ''')') like '%room_unavailable%'
      and not exists (select 1 from jsonb_array_elements(public.shpion_list()) e where (e ->> 'id')::bigint = r)
      and pg_temp.try('select public.shpion_view(' || r || ')') like '%room_unavailable%'
      then 'ok 2' else 'FAIL 2 ' || t end || E'\n';
  delete from public.user_blocks where blocker = u[1] and blocked = u[3];
  insert into public.user_blocks (blocker, blocked) values (u[3], u[1]);       -- в другую сторону
  res := res || case when pg_temp.try('select public.shpion_join(' || r || ')') like '%room_unavailable%' then 'ok 2b' else 'FAIL 2b' end || E'\n';
  delete from public.user_blocks where blocker = u[3] and blocked = u[1];
  perform pg_temp.login(u[1]);
  t := pg_temp.try('select public.shpion_start(' || r || ')');
  perform pg_temp.login(u[3]); perform public.shpion_join(r);
  perform pg_temp.login(u[2]);
  res := res || case when t like '%shpion_few%' and pg_temp.try('select public.shpion_start(' || r || ')') like '%shpion_not_host%'
      and pg_temp.try('select public.shpion_settings(' || r || ', 5, 0)') like '%shpion_not_host%'
      and pg_temp.try('select public.shpion_join_code(''XXXXXX'')') like '%shpion_no_code%' then 'ok 3' else 'FAIL 3 ' || t end || E'\n';

  -- 4. Старт: один шпион, у остальных роль места, время 6 + 1 мин
  perform pg_temp.login(u[1]);
  perform public.shpion_settings(r, 3, 1);
  perform public.shpion_start(r);
  g := pg_temp.st(r);
  select count(*) filter (where spy), count(*) filter (where not spy and role is not null), count(*) filter (where spy and role is null) into a, b, c
    from public.shpion_players where room_id = r;
  res := res || case when g.status = 'play' and g.phase = 'talk' and a = 1 and b = 2 and c = 1 and g.place_id is not null
      and extract(epoch from g.deadline - now()) between 410 and 421 and g.asker is not null then 'ok 4' else 'FAIL 4 ' || a || b || c end || E'\n';

  -- 5. Тайны: свой вид не выдаёт чужого; шпион не знает места; таблицы закрыты
  s_spy := pg_temp.spy_seat(r);
  perform pg_temp.login(pg_temp.at(r, s_spy));
  v := public.shpion_view(r);
  ok := (v -> 'my' ->> 'spy') = 'true' and (v -> 'my' -> 'place') = 'null'::jsonb and (v -> 'my' -> 'role') = 'null'::jsonb
        and v::text not like '%place_id%' and v -> 'outcome' = 'null'::jsonb;
  a := pg_temp.town_seat(r, 0);
  perform pg_temp.login(pg_temp.at(r, a));
  v := public.shpion_view(r);
  ok := ok and (v -> 'my' ->> 'spy') = 'false' and (v -> 'my' ->> 'place') = (select name from public.shpion_places where id = (pg_temp.st(r)).place_id)
        and not exists (select 1 from jsonb_array_elements(v -> 'players') e where e ? 'role' or (e ->> 'spy') = 'true')
        and v::text not like '%"spies"%' and (select count(*) from jsonb_array_elements(v -> 'places')) = 30;
  -- чужой (не в комнате) ничего не видит
  perform pg_temp.login(u[4]);
  ok := ok and pg_temp.try('select public.shpion_view(' || r || ')') like '%shpion_gone%';
  res := res || case when ok and not has_table_privilege('authenticated', 'public.shpion_players', 'select')
      and not has_table_privilege('authenticated', 'public.shpion_rooms', 'select')
      and not has_table_privilege('anon', 'public.shpion_places', 'select')
      and not has_function_privilege('authenticated', 'public.shpion_end_round(bigint, text, integer, integer)', 'execute')
      and not has_function_privilege('authenticated', 'public.shpion_tick(bigint)', 'execute')
      and not has_function_privilege('authenticated', 'public.shpion_round(bigint)', 'execute')
      and not has_function_privilege('anon', 'public.shpion_view(bigint)', 'execute')
      and not has_function_privilege('anon', 'public.shpion_create(integer, integer, boolean)', 'execute')
      then 'ok 5' else 'FAIL 5' end || E'\n';

  -- 6. Не свой этап и не своя роль
  perform pg_temp.login(pg_temp.at(r, a));
  res := res || case when pg_temp.try('select public.shpion_stop(' || r || ')') like '%shpion_not_spy%'
      and pg_temp.try('select public.shpion_guess(' || r || ', 1)') like '%shpion_phase%'
      and pg_temp.try('select public.shpion_pick(' || r || ', ' || s_spy || ')') like '%shpion_phase%'
      and pg_temp.try('select public.shpion_vote(' || r || ', true)') like '%shpion_phase%'
      and pg_temp.try('select public.shpion_next(' || r || ')') like '%shpion_phase%'
      and pg_temp.try('select public.shpion_accuse(' || r || ', ' || a || ')') like '%shpion_bad_target%'
      then 'ok 6' else 'FAIL 6' end || E'\n';

  -- 7. Очередь вопросов: только тот, кто спрашивает; не себя и не того, кто спросил его
  g := pg_temp.st(r);
  b := (select seat from public.shpion_players where room_id = r and seat <> g.asker order by seat limit 1);
  perform pg_temp.login(pg_temp.at(r, b));
  t := pg_temp.try('select public.shpion_asked(' || r || ', ' || g.asker || ')');
  perform pg_temp.login(pg_temp.at(r, g.asker));
  perform public.shpion_asked(r, b);
  perform pg_temp.login(pg_temp.at(r, b));
  res := res || case when t like '%shpion_not_asker%' and (pg_temp.st(r)).asker = b and (pg_temp.st(r)).asked_by = g.asker
      and pg_temp.try('select public.shpion_asked(' || r || ', ' || g.asker || ')') like '%shpion_bad_target%'
      and pg_temp.try('select public.shpion_asked(' || r || ', ' || b || ')') like '%shpion_bad_target%'
      and pg_temp.try('select public.shpion_take_turn(' || r || ')') like '%shpion_not_asker%'
      then 'ok 7' else 'FAIL 7 ' || t end || E'\n';

  -- 8. Обвинение невиновного, один «нет» — не прошло, время идёт с того же места; второй раз обвинять нельзя;
  --    одновременное второе обвинение — отказ
  a := pg_temp.town_seat(r, 0); b := pg_temp.town_seat(r, 1);
  perform pg_temp.fresh(r);
  update public.shpion_rooms set deadline = now() + interval '200 seconds' where id = r;
  perform pg_temp.login(pg_temp.at(r, a));
  perform public.shpion_accuse(r, b);
  g := pg_temp.st(r);
  ok := g.phase = 'accuse' and g.left_ms between 195000 and 200000;
  perform pg_temp.login(pg_temp.at(r, s_spy));
  t := pg_temp.try('select public.shpion_accuse(' || r || ', ' || a || ')');
  perform pg_temp.login(pg_temp.at(r, b));
  ok := ok and t like '%shpion_phase%' and pg_temp.try('select public.shpion_vote(' || r || ', true)') like '%shpion_no_vote%';
  perform pg_temp.login(pg_temp.at(r, s_spy));
  perform public.shpion_vote(r, false);
  g := pg_temp.st(r);
  ok := ok and g.phase = 'talk' and extract(epoch from g.deadline - now()) between 194 and 201;
  perform pg_temp.login(pg_temp.at(r, a));
  res := res || case when ok and pg_temp.try('select public.shpion_accuse(' || r || ', ' || s_spy || ')') like '%shpion_accused%'
      and pg_temp.scores(r) = (select string_agg(seat || ':0', ',' order by seat) from public.shpion_players where room_id = r)
      then 'ok 8' else 'FAIL 8' end || E'\n';

  -- 9. Обвинение шпиона, все «да» — пойман: не-шпионам +1, обвинившему ещё +1
  perform pg_temp.login(pg_temp.at(r, b));
  perform public.shpion_accuse(r, s_spy);
  perform pg_temp.login(pg_temp.at(r, a));
  perform public.shpion_vote(r, true);
  g := pg_temp.st(r);
  res := res || case when g.phase = 'result' and g.outcome ->> 'kind' = 'accuse_spy' and pg_temp.score(r, b) = 2 and pg_temp.score(r, a) = 1
      and pg_temp.score(r, s_spy) = 0 and g.status = 'play' then 'ok 9' else 'FAIL 9 ' || coalesce(g.outcome ->> 'kind', '-') || ' ' || pg_temp.scores(r) end || E'\n';
  -- после раунда все видят место, шпиона и роли
  perform pg_temp.login(pg_temp.at(r, a));
  v := public.shpion_view(r);
  res := res || case when (v -> 'outcome' -> 'spies') = jsonb_build_array(s_spy) and v -> 'outcome' ->> 'place' is not null
      and (select count(*) from jsonb_object_keys(v -> 'outcome' -> 'roles')) = 2
      then 'ok 9b' else 'FAIL 9b' end || E'\n';
  perform pg_temp.login(u[2]);
  res := res || case when pg_temp.try('select public.shpion_next(' || r || ')') like '%shpion_not_host%' then 'ok 9c' else 'FAIL 9c' end || E'\n';

  -- 10. Раунд 2: шпион останавливает время и не угадывает — не-шпионам +1
  perform pg_temp.login(u[1]);
  perform public.shpion_next(r);
  g := pg_temp.st(r);
  s_spy := pg_temp.spy_seat(r);
  perform pg_temp.login(pg_temp.at(r, s_spy));
  perform public.shpion_stop(r);
  t := pg_temp.at(r, pg_temp.town_seat(r, 0))::text;
  perform pg_temp.login(t::uuid);
  ok := pg_temp.try('select public.shpion_accuse(' || r || ', ' || s_spy || ')') like '%shpion_phase%'
        and (select bool_or((e ->> 'spy') = 'true') from jsonb_array_elements(public.shpion_view(r) -> 'players') e);
  perform pg_temp.login(pg_temp.at(r, s_spy));
  select id into wrong from public.shpion_places where id <> g.place_id order by id limit 1;
  perform public.shpion_guess(r, wrong);
  g := pg_temp.st(r);
  res := res || case when ok and g.outcome ->> 'kind' = 'guess_wrong' and g.round_no = 2
      and (select sum(score) from public.shpion_players where room_id = r) = 5 then 'ok 10' else 'FAIL 10 ' || coalesce(g.outcome ->> 'kind', '-') || ' ' || pg_temp.scores(r) end || E'\n';

  -- 11. Раунд 3: время вышло, все выбирают шпиона — пойман, партия закончена (3 раунда)
  perform pg_temp.login(u[1]);
  perform public.shpion_next(r);
  s_spy := pg_temp.spy_seat(r);
  update public.shpion_rooms set deadline = now() - interval '1 second' where id = r;
  perform pg_temp.fresh(r);
  perform public.shpion_view(r);
  ok := (pg_temp.st(r)).phase = 'vote';
  for k in select seat from public.shpion_players where room_id = r and seat <> s_spy loop
    perform pg_temp.login(pg_temp.at(r, k)); perform public.shpion_pick(r, s_spy);
  end loop;
  ok := ok and (pg_temp.st(r)).phase = 'vote';   -- ждём шпиона (он на месте)
  perform pg_temp.login(pg_temp.at(r, s_spy));
  t := pg_temp.try('select public.shpion_pick(' || r || ', ' || s_spy || ')');
  perform public.shpion_pick(r, pg_temp.town_seat(r, 0));
  g := pg_temp.st(r);
  res := res || case when ok and t like '%shpion_bad_target%' and g.outcome ->> 'kind' = 'vote_spy' and g.status = 'finished' and g.end_reason = 'done'
      then 'ok 11' else 'FAIL 11 ' || coalesce(g.outcome ->> 'kind', '-') || ' ' || g.status end || E'\n';

  -- 12. Новая партия: шпион угадал место (+4); все обвинили невиновного (+4); ничья в конце — шпиону +2
  perform pg_temp.login(u[2]);
  r2 := public.shpion_create(3, 0, false);
  perform pg_temp.login(u[1]); perform public.shpion_join(r2);
  perform pg_temp.login(u[3]); perform public.shpion_join(r2);
  perform pg_temp.login(u[2]); perform public.shpion_start(r2);
  s_spy := pg_temp.spy_seat(r2);
  perform pg_temp.login(pg_temp.at(r2, s_spy));
  perform public.shpion_stop(r2);
  perform public.shpion_guess(r2, (pg_temp.st(r2)).place_id);
  ok := (pg_temp.st(r2)).outcome ->> 'kind' = 'guess_right' and pg_temp.score(r2, s_spy) = 4
        and (select sum(score) from public.shpion_players where room_id = r2) = 4;
  perform pg_temp.login(u[2]); perform public.shpion_next(r2);
  s_spy := pg_temp.spy_seat(r2); a := pg_temp.town_seat(r2, 0); b := pg_temp.town_seat(r2, 1);
  perform pg_temp.fresh(r2);
  perform pg_temp.login(pg_temp.at(r2, a)); perform public.shpion_accuse(r2, b);
  perform pg_temp.login(pg_temp.at(r2, s_spy)); perform public.shpion_vote(r2, true);
  ok := ok and (pg_temp.st(r2)).outcome ->> 'kind' = 'accuse_innocent' and pg_temp.score(r2, s_spy) >= 4
        and (select sum(score) from public.shpion_players where room_id = r2) = 8;
  perform pg_temp.login(u[2]); perform public.shpion_next(r2);
  s_spy := pg_temp.spy_seat(r2); a := pg_temp.town_seat(r2, 0); b := pg_temp.town_seat(r2, 1);
  update public.shpion_rooms set deadline = now() - interval '1 second' where id = r2;
  perform pg_temp.fresh(r2);
  perform public.shpion_view(r2);
  perform pg_temp.login(pg_temp.at(r2, a)); perform public.shpion_pick(r2, b);
  perform pg_temp.login(pg_temp.at(r2, b)); perform public.shpion_pick(r2, s_spy);
  perform pg_temp.login(pg_temp.at(r2, s_spy)); perform public.shpion_pick(r2, a);
  g := pg_temp.st(r2);
  res := res || case when ok and g.outcome ->> 'kind' = 'vote_none' and (select sum(score) from public.shpion_players where room_id = r2) = 10
      and g.status = 'finished' then 'ok 12' else 'FAIL 12 ' || coalesce(g.outcome ->> 'kind', '-') || ' ' || pg_temp.scores(r2) end || E'\n';

  -- 13. Без связи: срок голосования вышел — молчащего без связи не ждём; на месте, но молчит — «нет»
  perform pg_temp.login(u[1]);
  r := public.shpion_create(3, 0, false);
  perform pg_temp.login(u[2]); perform public.shpion_join(r);
  perform pg_temp.login(u[3]); perform public.shpion_join(r);
  perform pg_temp.login(u[4]); perform public.shpion_join(r);
  perform pg_temp.login(u[1]); perform public.shpion_start(r);
  s_spy := pg_temp.spy_seat(r); a := pg_temp.town_seat(r, 0); b := pg_temp.town_seat(r, 1); c := pg_temp.town_seat(r, 2);
  perform pg_temp.fresh(r);
  perform pg_temp.login(pg_temp.at(r, a)); perform public.shpion_accuse(r, s_spy);
  perform pg_temp.login(pg_temp.at(r, b)); perform public.shpion_vote(r, true);
  update public.shpion_players set seen_at = now() - interval '1 minute' where room_id = r and seat = c;     -- c без связи
  update public.shpion_rooms set deadline = now() - interval '1 second' where id = r;
  perform pg_temp.login(pg_temp.at(r, a)); perform public.shpion_view(r);
  g := pg_temp.st(r);
  ok := g.outcome ->> 'kind' = 'accuse_spy';
  -- раунд 2: c на месте, но не проголосовал — не прошло
  perform pg_temp.login(u[1]); perform public.shpion_next(r);
  s_spy := pg_temp.spy_seat(r); a := pg_temp.town_seat(r, 0); b := pg_temp.town_seat(r, 1);
  perform pg_temp.fresh(r);
  perform pg_temp.login(pg_temp.at(r, a)); perform public.shpion_accuse(r, s_spy);
  perform pg_temp.login(pg_temp.at(r, b)); perform public.shpion_vote(r, true);
  update public.shpion_rooms set deadline = now() - interval '1 second' where id = r;
  perform public.shpion_view(r);
  g := pg_temp.st(r);
  res := res || case when ok and g.phase = 'talk' and g.round_no = 2 then 'ok 13' else 'FAIL 13 ' || g.phase end || E'\n';

  -- 14. Вышел не-шпион — игра идёт; вышел шпион — раунд не засчитан; меньше 3 — партия закончена
  a := pg_temp.town_seat(r, 0);
  t := pg_temp.scores(r);
  perform pg_temp.login(pg_temp.at(r, a)); perform public.shpion_leave(r);
  ok := (pg_temp.st(r)).phase = 'talk' and (select count(*) from public.shpion_players where room_id = r and left_at is null) = 3;
  perform pg_temp.login(pg_temp.at(r, a));
  ok := ok and pg_temp.try('select public.shpion_view(' || r || ')') like '%shpion_gone%';
  s_spy := pg_temp.spy_seat(r);
  perform pg_temp.login(pg_temp.at(r, s_spy)); perform public.shpion_leave(r);
  g := pg_temp.st(r);
  res := res || case when ok and g.status = 'finished' and g.end_reason = 'few' and g.outcome ->> 'kind' = 'few' and pg_temp.scores(r) = t
      then 'ok 14' else 'FAIL 14 ' || g.status || ' ' || coalesce(g.end_reason, '-') end || E'\n';

  -- 14b. Вышел шпион, а людей хватает — раунд не засчитан, следующий раунд
  perform pg_temp.login(u[1]);
  r := public.shpion_create(3, 0, false);
  perform pg_temp.login(u[2]); perform public.shpion_join(r);
  perform pg_temp.login(u[3]); perform public.shpion_join(r);
  perform pg_temp.login(u[4]); perform public.shpion_join(r);
  perform pg_temp.login(u[1]); perform public.shpion_start(r);
  s_spy := pg_temp.spy_seat(r);
  perform pg_temp.login(pg_temp.at(r, s_spy)); perform public.shpion_leave(r);
  g := pg_temp.st(r);
  res := res || case when g.status = 'play' and g.outcome ->> 'kind' = 'spy_left' and (select sum(score) from public.shpion_players where room_id = r) = 0
      then 'ok 14b' else 'FAIL 14b' end || E'\n';
  -- хозяин ушёл — хозяином стал другой; результат держится 90 с, потом сам следующий раунд
  update public.shpion_rooms set deadline = now() - interval '1 second' where id = r;
  perform pg_temp.fresh(r);
  perform pg_temp.login(u[1]);
  if pg_temp.at(r, s_spy) = u[1] then perform pg_temp.login(u[2]); end if;
  perform public.shpion_view(r);
  res := res || case when (pg_temp.st(r)).round_no = 2 and (pg_temp.st(r)).phase = 'talk'
      and exists (select 1 from public.shpion_players x where x.room_id = r and x.user_id = (pg_temp.st(r)).creator and x.left_at is null)
      then 'ok 14c' else 'FAIL 14c' end || E'\n';

  -- 15. Два шпиона (10 игроков: админ и 9 ботов): обвинение проходит, если «да» у всех, кроме одного; пойман один —
  --     второй получает +1 как не-шпион; шпионы называют место оба, достаточно одного верного
  perform pg_temp.login(adm);
  r2 := public.shpion_create(2, 0, true);
  for i in 1..9 loop perform public.shpion_add_bot(r2); end loop;
  t := pg_temp.try('select public.shpion_add_bot(' || r2 || ')');
  perform public.shpion_start(r2);
  ok := t like '%shpion_full%' and public.shpion_spies(r2) = 2 and extract(epoch from (pg_temp.st(r2)).deadline - now()) between 535 and 541;
  -- админ — не шпион (поменяем роли местами, если что)
  if (select spy from public.shpion_players where room_id = r2 and user_id = adm) then
    update public.shpion_players set spy = false, role = (select role from public.shpion_players where room_id = r2 and not spy limit 1)
     where room_id = r2 and user_id = adm;
    update public.shpion_players set spy = true, role = null
     where room_id = r2 and user_id = (select user_id from public.shpion_players where room_id = r2 and not spy and user_id <> adm limit 1);
  end if;
  s_spy := pg_temp.spy_seat(r2);
  b := (select max(seat) from public.shpion_players where room_id = r2 and spy);
  update public.shpion_rooms set phase_at = now() + interval '1 hour' where id = r2;   -- боты пока молчат
  perform pg_temp.fresh(r2);
  a := (select seat from public.shpion_players where room_id = r2 and user_id = adm);
  perform public.shpion_accuse(r2, s_spy);
  -- голосуют: все «да», кроме второго шпиона
  update public.shpion_players set vote = case when seat = b then 'no' else 'yes' end where room_id = r2 and seat <> s_spy and seat <> a;
  perform public.shpion_accuse_check(r2, false);
  g := pg_temp.st(r2);
  ok := ok and g.outcome ->> 'kind' = 'accuse_spy' and pg_temp.score(r2, b) = 1 and pg_temp.score(r2, s_spy) = 0 and pg_temp.score(r2, a) = 2
        and (select sum(score) from public.shpion_players where room_id = r2) = 10;
  perform public.shpion_next(r2);
  update public.shpion_rooms set phase_at = now() + interval '1 hour' where id = r2;
  update public.shpion_players set spy = (seat in (1, 2)), role = case when seat in (1, 2) then null else 'x' end where room_id = r2;
  update public.shpion_rooms set phase = 'guess', deadline = now() + interval '40 seconds', stopper = 1 where id = r2;
  select id into wrong from public.shpion_places where id <> (pg_temp.st(r2)).place_id order by id limit 1;
  update public.shpion_players set guess = wrong where room_id = r2 and seat = 1;
  perform public.shpion_guess_check(r2, false);
  ok := ok and (pg_temp.st(r2)).phase = 'guess';
  update public.shpion_players set guess = (pg_temp.st(r2)).place_id where room_id = r2 and seat = 2;
  perform public.shpion_guess_check(r2, false);
  g := pg_temp.st(r2);
  res := res || case when ok and g.outcome ->> 'kind' = 'guess_right' and pg_temp.score(r2, 1) >= 4 and pg_temp.score(r2, 2) >= 4 and g.status = 'finished'
      then 'ok 15' else 'FAIL 15 ' || coalesce(g.outcome ->> 'kind', '-') || ' ' || pg_temp.scores(r2) end || E'\n';

  -- 16. Ограничения: комнат в час, ограниченный аккаунт, тестовая комната — только админу
  update public.shpion_rooms set status = 'finished', finished_at = now() where id = r;   -- комната из 14b
  update public.app_settings set value = '1' where key = 'shpion_rooms_per_hour';
  perform pg_temp.login(u[2]);   -- уже открывал комнату в тесте 12
  t := pg_temp.try('select public.shpion_create(3, 0, false)');
  insert into public.user_restrictions (user_id) values (u[4]);
  perform pg_temp.login(u[4]);
  res := res || case when t like '%shpion_limit%' and pg_temp.try('select public.shpion_create(3, 0, false)') like '%restricted%'
      and pg_temp.try('select public.shpion_create(3, 0, true)') like '%restricted%' then 'ok 16' else 'FAIL 16 ' || t end || E'\n';
  delete from public.user_restrictions where user_id = u[4];
  perform pg_temp.login(u[4]);
  res := res || case when pg_temp.try('select public.shpion_create(3, 0, true)') like '%not_admin%'
      and pg_temp.try('select public.shpion_create(11, 0, false)') like '%shpion_bad_settings%'
      and pg_temp.try('select public.shpion_create(3, 3, false)') like '%shpion_bad_settings%' then 'ok 16b' else 'FAIL 16b' end || E'\n';
  update public.app_settings set value = '100' where key = 'shpion_rooms_per_hour';

  -- 17. Чистка: лобби без людей на месте — закрыто; партия без людей — закончена; старые — удалены
  perform pg_temp.login(u[4]);
  r := public.shpion_create(3, 0, false);
  update public.shpion_players set seen_at = now() - interval '11 minutes' where room_id = r;
  perform public.shpion_cleanup();
  ok := (pg_temp.st(r)).status = 'cancelled' and (pg_temp.st(r)).end_reason = 'idle';
  update public.shpion_rooms set finished_at = now() - interval '8 days' where id = r;
  perform public.shpion_cleanup();
  ok := ok and not exists (select 1 from public.shpion_rooms where id = r);
  perform pg_temp.login(adm);
  r := public.shpion_create(1, 0, true);
  perform public.shpion_add_bot(r); perform public.shpion_add_bot(r);
  perform public.shpion_start(r);
  update public.shpion_players set seen_at = now() - interval '11 minutes' where room_id = r and bot_name is null;
  perform public.shpion_cleanup();
  res := res || case when ok and (pg_temp.st(r)).status = 'finished' and (pg_temp.st(r)).end_reason = 'idle' then 'ok 17' else 'FAIL 17' end || E'\n';

  -- 18. Боты в тестовой комнате доводят этапы до конца сами (300 случайных шагов, без ошибок)
  perform pg_temp.login(adm);
  r := public.shpion_create(3, 0, true);
  for i in 1..4 loop perform public.shpion_add_bot(r); end loop;
  perform public.shpion_start(r);
  n := 0;
  for i in 1..300 loop
    exit when (pg_temp.st(r)).status <> 'play';
    update public.shpion_rooms set phase_at = now() - interval '5 seconds', asker_at = now() - interval '5 seconds',
           deadline = case when random() < 0.3 then now() - interval '1 second' else deadline end where id = r;
    perform pg_temp.fresh(r);
    g := pg_temp.st(r);
    if g.phase = 'talk' and random() < 0.2 and not (select accused from public.shpion_players where room_id = r and user_id = adm) then
      t := pg_temp.try('select public.shpion_accuse(' || r || ', ' || (select seat from public.shpion_players where room_id = r and user_id <> adm order by random() limit 1) || ')');
      if t not in ('ok') and t not like '%shpion_phase%' then raise exception 'шаг 18: %', t; end if;   -- срок мог выйти прямо сейчас
    elsif g.phase = 'talk' and random() < 0.1 and (select spy from public.shpion_players where room_id = r and user_id = adm) then
      t := pg_temp.try('select public.shpion_stop(' || r || ')');
      if t not in ('ok') and t not like '%shpion_phase%' then raise exception 'шаг 18: %', t; end if;
    end if;
    v := public.shpion_view(r);
    n := n + 1;
  end loop;
  res := res || case when (pg_temp.st(r)).status = 'finished' and (pg_temp.st(r)).round_no = 3 then 'ok 18 (' || n || ' шагов)' else 'FAIL 18 ' || (pg_temp.st(r)).status || ' ' || (pg_temp.st(r)).round_no end || E'\n';

  raise exception E'ИТОГ:\n%', res;
end $test$;
