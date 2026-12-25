-- «ОДНА КАРТА»: самоотменяющийся тест. Запускать одним запросом после 01_one_card.sql; в конце тест падает — всё откатывается.
-- Нужно: админ и хотя бы 3 участника-не-админа, не сидящих в комнатах «Одной карты».
-- Карты: красные 0..24 (0 → «0», 2v−1 и 2v → число v, 19/20 «Пропуск», 21/22 «Реверс», 23/24 «+2»), жёлтые +25, зелёные +50,
-- синие +75; 100..103 «Джокер», 104..107 «Джокер +4». Каждая проверка пишет «ok N» или «FAIL N …».
create function pg_temp.login(p uuid) returns text language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p, 'role', 'authenticated')::text, true) $$;
create function pg_temp.try(p_sql text) returns text language plpgsql as $$
begin execute p_sql; return 'ok'; exception when others then return sqlerrm; end $$;
create function pg_temp.st(r bigint) returns public.one_card_rooms language sql as $$ select * from public.one_card_rooms where id = r $$;
create function pg_temp.at(r bigint, s integer) returns uuid language sql as $$ select user_id from public.one_card_players where room_id = r and seat = s $$;
create function pg_temp.hand(r bigint, s integer) returns integer[] language sql as $$ select hand from public.one_card_players where room_id = r and seat = s $$;
create function pg_temp.n(r bigint, s integer) returns integer language sql as $$ select cardinality(hand) from public.one_card_players where room_id = r and seat = s $$;
-- задать руку (эти карты убираются из чужих рук, чтобы не было двойников)
create function pg_temp.sethand(r bigint, s integer, h integer[]) returns void language sql as $$
  update public.one_card_players set hand = array(select c from unnest(hand) c where not (c = any (h))) where room_id = r and seat <> s;
  update public.one_card_players set hand = h, said = false where room_id = r and seat = s $$;
-- положение на столе: верх сброса, цвет, чей ход, направление; колода — все остальные карты
create function pg_temp.table_(r bigint, top integer, col integer, t integer, d integer default 1) returns void language plpgsql as $$
begin
  update public.one_card_rooms set discard = array[top], color = col, turn = t, dir = d, phase = 'turn', status = 'play',
    turn_at = now() - interval '5 seconds', deadline = now() + interval '60 seconds', drawn = null, w4_by = null, w4_fair = null, catch_seat = null
  where id = r;
  update public.one_card_rooms g set deck = public.one_card_shuffle(array(
    select c from generate_series(0, 107) c
    where c <> top and not exists (select 1 from public.one_card_players x where x.room_id = r and c = any (x.hand))))
  where g.id = r;
  update public.one_card_players set seen_at = now(), misses = 0 where room_id = r;
end $$;
-- все 108 карт на месте и без повторов
create function pg_temp.whole(r bigint) returns boolean language sql as $$
  select count(*) = 108 and count(distinct c) = 108 from (
    select unnest(deck) c from public.one_card_rooms where id = r
    union all select unnest(discard) from public.one_card_rooms where id = r
    union all select unnest(hand) from public.one_card_players where room_id = r) t $$;
create function pg_temp.as_(r bigint, s integer, q text) returns text language plpgsql as $$
begin perform pg_temp.login(pg_temp.at(r, s)); return pg_temp.try(q); end $$;

do $test$
declare
  u uuid[]; adm uuid; res text := ''; r bigint; r2 bigint; v jsonb; g public.one_card_rooms%rowtype; t text; ok boolean;
  code text; i integer; k integer; n integer; s integer; c integer; games integer; ends text := ''; bad integer := 0;
begin
  select user_id into adm from public.admins order by user_id limit 1;
  select array_agg(x.id order by x.created_at) into u from (
    select p.id, p.created_at from public.profiles p
    where not exists (select 1 from public.admins a where a.user_id = p.id)
      and not public.one_card_busy(p.id) and not public.user_is_restricted(p.id)
    order by p.created_at limit 3) x;
  if coalesce(array_length(u, 1), 0) < 3 then raise exception 'нужно 3 участника-не-админа'; end if;
  delete from public.user_blocks where blocker = any (u || adm) and blocked = any (u || adm);
  update public.app_settings set value = '100' where key = 'one_card_rooms_per_hour';
  update public.app_settings set value = '6' where key = 'one_card_max_players';

  -- 1. выключатель: участнику нельзя, админу можно; board_flags знает игру
  update public.app_settings set value = 'false' where key = 'one_card_enabled';
  perform pg_temp.login(u[1]);
  t := pg_temp.try('select public.one_card_create(''one'', false)');
  ok := (public.board_flags() ->> 'one_card') = 'false' and (public.board_flags() ? 'mafia');
  perform pg_temp.login(adm);
  r := public.one_card_create('one', true);
  res := res || case when ok and t like '%one_card_off%' and r is not null and (public.board_flags() ->> 'one_card') = 'true' then 'ok 1' else 'FAIL 1 ' || t end || E'\n';
  perform public.one_card_leave(r);
  update public.app_settings set value = 'true' where key = 'one_card_enabled';

  -- 2. комната, код, блокировки в обе стороны, мало игроков, не хозяин, нет кода, места кончились
  perform pg_temp.login(u[1]);
  r := public.one_card_create('one', false);
  code := (pg_temp.st(r)).code;
  ok := pg_temp.try('select public.one_card_start(' || r || ')') like '%one_card_few%'
    and pg_temp.try('select public.one_card_create(''one'', false)') like '%one_card_busy%';
  insert into public.user_blocks (blocker, blocked) values (u[1], u[2]);
  perform pg_temp.login(u[2]);
  ok := ok and pg_temp.try('select public.one_card_join_code(''' || code || ''')') like '%room_unavailable%'
    and not exists (select 1 from jsonb_array_elements(public.one_card_list()) e where (e ->> 'id')::bigint = r)
    and pg_temp.try('select public.one_card_view(' || r || ')') like '%room_unavailable%';
  delete from public.user_blocks where blocker = u[1] and blocked = u[2];
  insert into public.user_blocks (blocker, blocked) values (u[2], u[1]);
  ok := ok and pg_temp.try('select public.one_card_join(' || r || ')') like '%room_unavailable%';
  delete from public.user_blocks where blocker = u[2] and blocked = u[1];
  ok := ok and public.one_card_join_code(lower(code)) = r;
  ok := ok and pg_temp.try('select public.one_card_start(' || r || ')') like '%one_card_not_host%'
    and pg_temp.try('select public.one_card_settings(' || r || ', ''500'')') like '%one_card_not_host%'
    and pg_temp.try('select public.one_card_join_code(''XXXXXX'')') like '%one_card_no_code%';
  update public.app_settings set value = '2' where key = 'one_card_max_players';
  perform pg_temp.login(u[3]);
  ok := ok and pg_temp.try('select public.one_card_join(' || r || ')') like '%one_card_full%';
  update public.app_settings set value = '6' where key = 'one_card_max_players';
  perform public.one_card_join(r);
  res := res || case when ok then 'ok 2' else 'FAIL 2' end || E'\n';

  -- 3. раздача: по 7 (у первого +2, если открылась «+2»), все 108 карт, сверху не «+4»
  perform pg_temp.login(u[1]);
  perform public.one_card_start(r);
  g := pg_temp.st(r);
  ok := g.status = 'play' and g.phase = 'turn' and g.round_no = 1 and g.discard[1] < 104 and pg_temp.whole(r)
    and (select bool_and(cardinality(hand) in (7, 9)) from public.one_card_players where room_id = r)
    and (select count(*) from public.one_card_players where room_id = r and cardinality(hand) = 9) = case when public.one_card_face(g.discard[1]) = 'D' then 1 else 0 end
    and extract(epoch from g.deadline - now()) between 58 and 61;
  res := res || case when ok then 'ok 3' else 'FAIL 3 ' || g.discard[1] end || E'\n';

  -- 4. тайны и права: чужих рук и колоды в виде нет, служебные функции закрыты
  v := public.one_card_view(r);
  ok := jsonb_array_length(v -> 'my' -> 'hand') = cardinality(pg_temp.hand(r, 0))
    and not exists (select 1 from jsonb_array_elements(v -> 'players') e where e ->> 'hand' is not null)
    and not (v ? 'deck') and not (v ? 'w4_fair') and (v ->> 'deck_n')::integer = cardinality(g.deck)
    and v::text not like '%w4_fair%';
  res := res || case when ok and not has_table_privilege('authenticated', 'public.one_card_players', 'select')
      and not has_table_privilege('authenticated', 'public.one_card_rooms', 'select')
      and not has_table_privilege('anon', 'public.one_card_rooms', 'select')
      and not has_function_privilege('authenticated', 'public.one_card_play_as(bigint, integer, integer, integer)', 'execute')
      and not has_function_privilege('authenticated', 'public.one_card_give(bigint, integer, integer)', 'execute')
      and not has_function_privilege('authenticated', 'public.one_card_tick(bigint)', 'execute')
      and not has_function_privilege('authenticated', 'public.one_card_deal(bigint)', 'execute')
      and not has_function_privilege('authenticated', 'public.one_card_round_end(bigint, integer)', 'execute')
      and not has_function_privilege('anon', 'public.one_card_view(bigint)', 'execute')
      and not has_function_privilege('anon', 'public.one_card_play(bigint, integer, integer)', 'execute')
    then 'ok 4' else 'FAIL 4' end || E'\n';

  -- 5. проверки хода: не твой ход, карта не подходит, не из руки, джокер без цвета
  perform pg_temp.sethand(r, 0, array[5, 30, 100, 104, 60]);        -- красная 3, жёлтая 3, джокер, +4, зелёная 5
  perform pg_temp.sethand(r, 1, array[1, 2, 26, 27, 51, 52, 76]);
  perform pg_temp.sethand(r, 2, array[3, 4, 28, 29, 53, 54, 77]);
  perform pg_temp.table_(r, 9, 0, 0);                                -- сверху красная 5
  ok := pg_temp.as_(r, 1, 'select public.one_card_play(' || r || ', 1)') like '%one_card_not_turn%'
    and pg_temp.as_(r, 0, 'select public.one_card_play(' || r || ', 30)') like '%one_card_bad_card%'
    and pg_temp.as_(r, 0, 'select public.one_card_play(' || r || ', 7)') like '%one_card_bad_card%'
    and pg_temp.as_(r, 0, 'select public.one_card_play(' || r || ', 100)') like '%one_card_need_color%'
    and pg_temp.as_(r, 0, 'select public.one_card_play(' || r || ', 60)') = 'ok'   -- зелёная 5 на красную 5 — по числу
    and (pg_temp.st(r)).color = 2 and (pg_temp.st(r)).turn = 1 and pg_temp.whole(r);
  res := res || case when ok then 'ok 5' else 'FAIL 5' end || E'\n';

  -- 6. «Пропуск», «Реверс» (трое и двое), «+2», «Джокер»
  perform pg_temp.sethand(r, 0, array[19, 21, 23, 100, 1, 2, 3]);
  perform pg_temp.table_(r, 9, 0, 0);
  ok := pg_temp.as_(r, 0, 'select public.one_card_play(' || r || ', 19)') = 'ok' and (pg_temp.st(r)).turn = 2;   -- 1 пропущен
  perform pg_temp.table_(r, 9, 0, 0);
  ok := ok and pg_temp.as_(r, 0, 'select public.one_card_play(' || r || ', 21)') = 'ok' and (pg_temp.st(r)).turn = 2 and (pg_temp.st(r)).dir = -1;
  perform pg_temp.table_(r, 9, 0, 0);
  n := pg_temp.n(r, 1);
  ok := ok and pg_temp.as_(r, 0, 'select public.one_card_play(' || r || ', 23)') = 'ok' and (pg_temp.st(r)).turn = 2 and pg_temp.n(r, 1) = n + 2;
  perform pg_temp.table_(r, 9, 0, 0);
  ok := ok and pg_temp.as_(r, 0, 'select public.one_card_play(' || r || ', 100, 3)') = 'ok' and (pg_temp.st(r)).color = 3 and (pg_temp.st(r)).turn = 1;
  -- «Реверс» вдвоём работает как «Пропуск»: снова мой ход
  update public.one_card_players set out = 'afk' where room_id = r and seat = 2;
  perform pg_temp.sethand(r, 0, array[21, 1, 2]);
  perform pg_temp.table_(r, 9, 0, 0);
  ok := ok and pg_temp.as_(r, 0, 'select public.one_card_play(' || r || ', 21)') = 'ok' and (pg_temp.st(r)).turn = 0;
  update public.one_card_players set out = null where room_id = r and seat = 2;
  res := res || case when ok and pg_temp.whole(r) then 'ok 6' else 'FAIL 6' end || E'\n';

  -- 7. «Джокер +4»: нечестно → берёт сыгравший, проверявший ходит; честно → проверявший +6 и пропуск; «Взять 4»
  perform pg_temp.sethand(r, 0, array[104, 1, 26]);                 -- есть красная — «+4» нечестно
  perform pg_temp.sethand(r, 1, array[3, 4, 28]);
  perform pg_temp.table_(r, 9, 0, 0);
  ok := pg_temp.as_(r, 0, 'select public.one_card_play(' || r || ', 104, 2)') = 'ok' and (pg_temp.st(r)).w4_by = 0 and (pg_temp.st(r)).turn = 1;
  perform pg_temp.login(pg_temp.at(r, 1));
  v := public.one_card_view(r);
  ok := ok and (v -> 'my' ->> 'w4')::boolean and v::text not like '%fair%'
    and pg_temp.as_(r, 1, 'select public.one_card_play(' || r || ', 3)') like '%one_card_w4_first%'
    and pg_temp.as_(r, 1, 'select public.one_card_draw(' || r || ')') like '%one_card_w4_first%';
  ok := ok and pg_temp.as_(r, 1, 'select public.one_card_challenge(' || r || ')') = 'ok'
    and pg_temp.n(r, 0) = 6 and pg_temp.n(r, 1) = 3 and (pg_temp.st(r)).turn = 1 and (pg_temp.st(r)).w4_by is null
    and exists (select 1 from jsonb_array_elements((pg_temp.st(r)).log) e where e ->> 'kind' = 'challenge' and e ->> 'fair' = 'false');
  perform pg_temp.sethand(r, 0, array[105, 26, 27]);                -- красных нет — честно
  perform pg_temp.sethand(r, 1, array[3, 4, 28]);
  perform pg_temp.table_(r, 9, 0, 0);
  perform pg_temp.as_(r, 0, 'select public.one_card_play(' || r || ', 105, 1)');
  ok := ok and pg_temp.as_(r, 1, 'select public.one_card_challenge(' || r || ')') = 'ok' and pg_temp.n(r, 1) = 9 and (pg_temp.st(r)).turn = 2;
  perform pg_temp.sethand(r, 0, array[106, 26, 27]);
  perform pg_temp.sethand(r, 1, array[3, 4, 28]);
  perform pg_temp.table_(r, 9, 0, 0);
  perform pg_temp.as_(r, 0, 'select public.one_card_play(' || r || ', 106, 1)');
  ok := ok and pg_temp.as_(r, 1, 'select public.one_card_accept(' || r || ')') = 'ok' and pg_temp.n(r, 1) = 7 and (pg_temp.st(r)).turn = 2;
  res := res || case when ok and pg_temp.whole(r) then 'ok 7' else 'FAIL 7' end || E'\n';

  -- 8. «Взять»: можно и при подходящей; взятую подходящую — сыграть (только её) или оставить; не подходит — ход дальше
  perform pg_temp.sethand(r, 1, array[3, 4, 28]);
  perform pg_temp.sethand(r, 2, array[53, 54, 77]);
  perform pg_temp.sethand(r, 0, array[1, 2]);
  perform pg_temp.table_(r, 9, 0, 0);
  update public.one_card_rooms set deck = array[10] || array_remove(deck, 10) where id = r;   -- сверху колоды красная 5
  ok := pg_temp.as_(r, 0, 'select public.one_card_draw(' || r || ')') = 'ok' and (pg_temp.st(r)).drawn = 10 and (pg_temp.st(r)).turn = 0;
  ok := ok and pg_temp.as_(r, 0, 'select public.one_card_play(' || r || ', 1)') like '%one_card_only_drawn%'
    and pg_temp.as_(r, 0, 'select public.one_card_draw(' || r || ')') like '%one_card_phase%'
    and pg_temp.as_(r, 0, 'select public.one_card_keep(' || r || ')') = 'ok' and (pg_temp.st(r)).turn = 1 and pg_temp.n(r, 0) = 3;
  perform pg_temp.sethand(r, 0, array[1, 2]);
  perform pg_temp.table_(r, 9, 0, 0);
  update public.one_card_rooms set deck = array[34] || array_remove(deck, 34) where id = r;   -- жёлтая 5 — подходит по числу
  perform pg_temp.as_(r, 0, 'select public.one_card_draw(' || r || ')');
  ok := ok and pg_temp.as_(r, 0, 'select public.one_card_play(' || r || ', 34)') = 'ok' and (pg_temp.st(r)).color = 1;
  perform pg_temp.sethand(r, 0, array[1, 2]);
  perform pg_temp.table_(r, 9, 0, 0);
  update public.one_card_rooms set deck = array[80] || array_remove(deck, 80) where id = r;   -- синяя 3 — не подходит
  ok := ok and pg_temp.as_(r, 0, 'select public.one_card_draw(' || r || ')') = 'ok' and (pg_temp.st(r)).turn = 1 and (pg_temp.st(r)).drawn is null;
  res := res || case when ok and pg_temp.whole(r) then 'ok 8' else 'FAIL 8' end || E'\n';

  -- 9. «Одна карта!»: забыл — поймали (+2), второй «Поймать» опоздал; сказал сразу после хода — не поймать;
  --    сказал заранее — не поймать; следующий сходил — ловить поздно
  perform pg_temp.sethand(r, 0, array[1, 2]);
  perform pg_temp.table_(r, 9, 0, 0);
  perform pg_temp.as_(r, 0, 'select public.one_card_play(' || r || ', 1)');
  ok := (pg_temp.st(r)).catch_seat = 0;
  v := public.one_card_view(r);   -- от имени места 0
  ok := ok and (v -> 'my' ->> 'can_say')::boolean;
  ok := ok and pg_temp.as_(r, 2, 'select public.one_card_catch(' || r || ')') = 'ok' and pg_temp.n(r, 0) = 3
    and pg_temp.as_(r, 1, 'select public.one_card_catch(' || r || ')') like '%one_card_late%' and pg_temp.n(r, 0) = 3;
  perform pg_temp.sethand(r, 0, array[1, 2]);
  perform pg_temp.table_(r, 9, 0, 0);
  perform pg_temp.as_(r, 0, 'select public.one_card_play(' || r || ', 1)');
  ok := ok and pg_temp.as_(r, 0, 'select public.one_card_say(' || r || ')') = 'ok'
    and pg_temp.as_(r, 2, 'select public.one_card_catch(' || r || ')') like '%one_card_late%' and pg_temp.n(r, 0) = 1;
  perform pg_temp.sethand(r, 0, array[1, 2]);
  perform pg_temp.table_(r, 9, 0, 0);
  ok := ok and pg_temp.as_(r, 0, 'select public.one_card_say(' || r || ')') = 'ok';
  perform pg_temp.as_(r, 0, 'select public.one_card_play(' || r || ', 1)');
  ok := ok and (pg_temp.st(r)).catch_seat is null;
  perform pg_temp.sethand(r, 0, array[1, 2]);
  perform pg_temp.sethand(r, 1, array[3, 4, 5]);
  perform pg_temp.table_(r, 9, 0, 0);
  perform pg_temp.as_(r, 0, 'select public.one_card_play(' || r || ', 1)');
  perform pg_temp.as_(r, 1, 'select public.one_card_play(' || r || ', 3)');     -- следующий сходил
  ok := ok and pg_temp.as_(r, 2, 'select public.one_card_catch(' || r || ')') like '%one_card_late%'
    and pg_temp.as_(r, 0, 'select public.one_card_say(' || r || ')') like '%one_card_late%' and pg_temp.n(r, 0) = 1;
  res := res || case when ok and pg_temp.whole(r) then 'ok 9' else 'FAIL 9' end || E'\n';

  -- 10. конец раунда «Одна партия»: последняя «+2» — следующий берёт 2, они считаются; очки победителю
  perform pg_temp.sethand(r, 0, array[23]);
  perform pg_temp.sethand(r, 1, array[100, 19]);                   -- 50 + 20
  perform pg_temp.sethand(r, 2, array[17, 0]);                     -- 9 + 0
  perform pg_temp.table_(r, 9, 0, 0);
  update public.one_card_rooms set deck = array[5, 7] || array_remove(array_remove(deck, 5), 7) where id = r;   -- 3 и 4
  perform pg_temp.as_(r, 0, 'select public.one_card_play(' || r || ', 23)');
  g := pg_temp.st(r);
  perform pg_temp.login(pg_temp.at(r, 1));
  v := public.one_card_view(r);
  ok := g.status = 'finished' and g.end_reason = 'done' and g.winner_seat = 0
    and (select score from public.one_card_players where room_id = r and seat = 0) = 50 + 20 + 3 + 4 + 9
    and (select round_pts from public.one_card_players where room_id = r and seat = 1) = 77
    and exists (select 1 from jsonb_array_elements(v -> 'players') e where (e ->> 'seat') = '2' and e -> 'hand' = '[0, 17]'::jsonb);
  res := res || case when ok then 'ok 10' else 'FAIL 10 ' || g.status || ' ' || coalesce(g.end_reason, '-') end || E'\n';

  -- 11. «Сыграть ещё» и «До 500»: пауза, «Следующий раунд» — хозяин или сам по сроку; 500 очков — конец
  perform pg_temp.login(u[1]);
  ok := pg_temp.as_(r, 1, 'select public.one_card_again(' || r || ')') like '%one_card_not_host%';
  update public.one_card_players set seen_at = now() where room_id = r;
  perform pg_temp.login(u[1]);
  perform public.one_card_settings(r, '500');
  perform public.one_card_again(r);
  g := pg_temp.st(r);
  ok := ok and g.status = 'play' and g.game_no = 2 and g.round_no = 1 and (select sum(score) from public.one_card_players where room_id = r) = 0;
  perform pg_temp.sethand(r, 0, array[1]);
  perform pg_temp.sethand(r, 1, array[100]);
  perform pg_temp.sethand(r, 2, array[17]);
  perform pg_temp.table_(r, 9, 0, 0);
  perform pg_temp.as_(r, 0, 'select public.one_card_play(' || r || ', 1)');
  g := pg_temp.st(r);
  ok := ok and g.status = 'play' and g.phase = 'pause' and g.winner_seat = 0
    and pg_temp.as_(r, 1, 'select public.one_card_next(' || r || ')') like '%one_card_not_host%';
  perform pg_temp.login(u[1]);
  perform public.one_card_next(r);
  ok := ok and (pg_temp.st(r)).round_no = 2 and (pg_temp.st(r)).phase = 'turn' and pg_temp.whole(r);
  perform pg_temp.sethand(r, 0, array[1]);
  perform pg_temp.table_(r, 9, 0, 0);
  perform pg_temp.as_(r, 0, 'select public.one_card_play(' || r || ', 1)');
  update public.one_card_rooms set deadline = now() - interval '1 second' where id = r;
  perform public.one_card_view(r);
  ok := ok and (pg_temp.st(r)).round_no = 3 and (pg_temp.st(r)).phase = 'turn';
  update public.one_card_players set score = 480 where room_id = r and seat = 1;
  perform pg_temp.sethand(r, 1, array[1]);
  perform pg_temp.sethand(r, 0, array[17, 18]);
  perform pg_temp.table_(r, 9, 0, 1);
  perform pg_temp.as_(r, 1, 'select public.one_card_play(' || r || ', 1)');
  g := pg_temp.st(r);
  res := res || case when ok and g.status = 'finished' and g.winner_seat = 1 and g.end_reason = 'done' then 'ok 11' else 'FAIL 11 ' || g.status end || E'\n';

  -- 12. время хода: сам берёт карту и пропускает; три раза подряд — вне игры, карты в колоду; остался один — победил
  update public.one_card_players set seen_at = now() where room_id = r;
  perform pg_temp.login(u[1]);
  perform public.one_card_settings(r, 'one');
  perform public.one_card_again(r);
  perform pg_temp.sethand(r, 0, array[1, 2]);
  perform pg_temp.sethand(r, 1, array[3, 4]);
  perform pg_temp.sethand(r, 2, array[5, 6]);
  perform pg_temp.table_(r, 9, 0, 2);
  update public.one_card_rooms set deadline = now() - interval '1 second' where id = r;
  perform pg_temp.login(u[1]); perform public.one_card_view(r);
  ok := pg_temp.n(r, 2) = 3 and (pg_temp.st(r)).turn = 0 and (select misses from public.one_card_players where room_id = r and seat = 2) = 1;
  for k in 1..2 loop
    update public.one_card_rooms set turn = 2, deadline = now() - interval '1 second', drawn = null where id = r;
    perform public.one_card_view(r);
  end loop;
  ok := ok and (select out from public.one_card_players where room_id = r and seat = 2) = 'afk' and pg_temp.n(r, 2) = 0
    and pg_temp.whole(r) and (pg_temp.st(r)).status = 'play';
  -- 13. выход из партии: остался один — победа без очков
  perform pg_temp.as_(r, 1, 'select public.one_card_leave(' || r || ')');
  g := pg_temp.st(r);
  ok := ok and g.status = 'finished' and g.end_reason = 'alone' and g.winner_seat = 0
    and (select score from public.one_card_players where room_id = r and seat = 0) = 0;
  res := res || case when ok then 'ok 12' else 'FAIL 12 ' || g.status || ' ' || coalesce(g.end_reason, '-') end || E'\n';

  -- 13. колода кончилась — сброс перемешивается (кроме верхней)
  perform pg_temp.login(adm);
  r2 := public.one_card_create('one', true);
  perform public.one_card_add_bot(r2);
  perform public.one_card_start(r2);
  perform pg_temp.sethand(r2, 0, array[1, 2]);
  perform pg_temp.sethand(r2, 1, array[3]);
  perform pg_temp.table_(r2, 9, 0, 0);
  update public.one_card_rooms set discard = array(select q from generate_series(10, 107) q) || 9, deck = array[0, 4, 5, 6, 7, 8] where id = r2;
  ok := pg_temp.whole(r2);
  for k in 1..6 loop perform public.one_card_give(r2, 1, 1); end loop;
  ok := ok and cardinality((pg_temp.st(r2)).deck) = 0;
  perform public.one_card_give(r2, 1, 1);
  g := pg_temp.st(r2);
  res := res || case when ok and g.discard = array[9] and cardinality(g.deck) = 97 and pg_temp.whole(r2) then 'ok 13' else 'FAIL 13' end || E'\n';
  update public.one_card_rooms set status = 'finished' where id = r2;

  -- 14. лимит в час, ограничение, тестовая — только админу, плохая настройка
  update public.app_settings set value = '1' where key = 'one_card_rooms_per_hour';
  perform pg_temp.login(u[2]);
  t := pg_temp.try('select public.one_card_leave(' || r || ')');
  t := pg_temp.try('select public.one_card_create(''one'', false)');
  r2 := (select max(id) from public.one_card_rooms where opened_by = u[2]);
  perform public.one_card_leave(r2);
  t := pg_temp.try('select public.one_card_create(''one'', false)');
  insert into public.user_restrictions (user_id) values (u[2]);
  ok := t like '%one_card_limit%' and pg_temp.try('select public.one_card_create(''one'', false)') like '%restricted%';
  delete from public.user_restrictions where user_id = u[2];
  update public.app_settings set value = '100' where key = 'one_card_rooms_per_hour';
  res := res || case when ok and pg_temp.try('select public.one_card_create(''one'', true)') like '%not_admin%'
      and pg_temp.try('select public.one_card_create(''777'', false)') like '%one_card_bad_settings%' then 'ok 14' else 'FAIL 14 ' || t end || E'\n';

  -- 15. чистка: забытое лобби закрыто, старое удалено; партия без людей — окончена
  perform pg_temp.login(u[3]);
  r2 := public.one_card_create('one', false);
  update public.one_card_players set seen_at = now() - interval '11 minutes' where room_id = r2;
  perform public.one_card_cleanup();
  ok := (pg_temp.st(r2)).status = 'cancelled';
  update public.one_card_rooms set finished_at = now() - interval '8 days' where id = r2;
  perform public.one_card_cleanup();
  ok := ok and not exists (select 1 from public.one_card_rooms where id = r2);
  perform pg_temp.login(adm);
  r2 := public.one_card_create('one', true);
  perform public.one_card_add_bot(r2);
  perform public.one_card_start(r2);
  update public.one_card_players set seen_at = now() - interval '11 minutes' where room_id = r2 and bot_name is null;
  perform public.one_card_cleanup();
  res := res || case when ok and (pg_temp.st(r2)).status = 'finished' and (pg_temp.st(r2)).end_reason = 'idle' then 'ok 15' else 'FAIL 15' end || E'\n';

  -- 16. боты: 12 партий (админ + 1…5 ботов), админ ходит случайно; партии кончаются, карты целы
  games := 0;
  for i in 1..12 loop
    perform pg_temp.login(adm);
    r2 := public.one_card_create(case when i % 3 = 0 then '500' else 'one' end, true);
    for k in 1..(1 + i % 5) loop perform public.one_card_add_bot(r2); end loop;
    perform public.one_card_start(r2);
    for k in 1..3000 loop
      exit when (pg_temp.st(r2)).status <> 'play';
      update public.one_card_rooms set turn_at = now() - interval '5 seconds',
        deadline = case when phase = 'pause' or random() < 0.03 then now() - interval '1 second' else deadline end where id = r2;
      update public.one_card_players set seen_at = now() where room_id = r2;
      g := pg_temp.st(r2);
      s := (select seat from public.one_card_players where room_id = r2 and user_id = adm);
      if g.phase = 'turn' and g.turn = s and (select out from public.one_card_players where room_id = r2 and user_id = adm) is null then
        v := public.one_card_view(r2);
        if not (v -> 'my' ->> 'turn')::boolean then t := 'ok';
        elsif (v -> 'my' ->> 'need_color')::boolean then t := pg_temp.try('select public.one_card_color(' || r2 || ', ' || floor(random() * 4) || ')');
        elsif (v -> 'my' ->> 'w4')::boolean then
          t := pg_temp.try('select public.one_card_' || case when random() < 0.5 then 'challenge' else 'accept' end || '(' || r2 || ')');
        elsif jsonb_array_length(v -> 'my' -> 'playable') > 0 and random() < 0.9 then
          if (v -> 'my' ->> 'can_say')::boolean and random() < 0.7 then perform pg_temp.try('select public.one_card_say(' || r2 || ')'); end if;
          c := (v -> 'my' -> 'playable' ->> floor(random() * jsonb_array_length(v -> 'my' -> 'playable'))::integer)::integer;
          t := pg_temp.try('select public.one_card_play(' || r2 || ', ' || c || ', ' || floor(random() * 4) || ')');
        elsif (v -> 'my' ->> 'drawn') is not null then t := pg_temp.try('select public.one_card_keep(' || r2 || ')');
        else t := pg_temp.try('select public.one_card_draw(' || r2 || ')');
        end if;
        if t <> 'ok' then bad := bad + 1; ends := ends || ' ' || t; end if;
      else
        if g.catch_seat is not null and g.catch_seat <> s and random() < 0.3 then perform pg_temp.try('select public.one_card_catch(' || r2 || ')'); end if;
        perform public.one_card_view(r2);
      end if;
      if not pg_temp.whole(r2) then bad := bad + 1000; exit; end if;
    end loop;
    if (pg_temp.st(r2)).status = 'finished' then games := games + 1; end if;
    update public.one_card_rooms set status = 'finished' where id = r2;
  end loop;
  res := res || case when games = 12 and bad = 0 then 'ok 16 (12 партий с ботами)' else 'FAIL 16 ' || games || ' ' || bad || left(ends, 300) end || E'\n';

  if exists (select 1 from public.whats_new where title = 'Настольная игра «Одна карта»') then
    update public.app_settings set value = 'false' where key = 'one_card_enabled';
    update public.app_settings set value = 'true' where key = 'one_card_enabled';
    res := res || case when exists (select 1 from public.whats_new w where w.title = 'Настольная игра «Одна карта»' and not w.hidden and w.seq is not null)
      and not exists (select 1 from public.whats_new_on_switch where setting_key = 'one_card_enabled') then 'ok 17 (что нового)' else 'FAIL 17' end || E'\n';
  end if;

  raise exception E'ИТОГ:\n%', res;
end $test$;
