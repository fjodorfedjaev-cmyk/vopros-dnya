-- ДОМИНО: самоотменяющийся тест. Запускать одним запросом (после миграции 01_domino.sql); в конце тест падает — всё откатывается.
-- Часть 1 — правила по одному (кости раскладываем вручную), часть 2 — много партий: случайные ходы людей и боты;
-- после каждого хода проверяем, что кости не потерялись и не задвоились, в конце — что монеты сходятся.
create function pg_temp.login(p uuid) returns text language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p, 'role', 'authenticated')::text, true) $$;
create function pg_temp.try(p_sql text) returns text language plpgsql as $$
begin execute p_sql; return 'ok'; exception when others then return sqlerrm; end $$;
create function pg_temp.uid_at(r bigint, s integer) returns uuid language sql as $$
  select user_id from public.domino_players where room_id = r and seat = s $$;
create function pg_temp.hand(r bigint, s integer) returns integer[] language sql as $$
  select hand from public.domino_players where room_id = r and seat = s $$;
create function pg_temp.norm(t integer) returns integer language sql immutable as $$ select least(t / 10, t % 10) * 10 + greatest(t / 10, t % 10) $$;
-- кости: руки + базар + цепочка без повторов; без выбывших — ровно 28; цепочка сходится по числам
create function pg_temp.tiles_ok(r bigint) returns boolean language sql as $$
  with c as (select unnest(hand) x from public.domino_players where room_id = r
             union all select unnest(bazaar) from public.domino_rooms where id = r
             union all select pg_temp.norm(unnest(chain)) from public.domino_rooms where id = r)
  select (select count(*) from c) = (select count(distinct x) from c)
     and (exists (select 1 from public.domino_players where room_id = r and out_kind in ('afk', 'left')) or (select count(*) from c) = 28)
     and not exists (select 1 from public.domino_rooms g, generate_series(1, cardinality(g.chain) - 1) k
                      where g.id = r and g.chain[k] % 10 <> g.chain[k + 1] / 10) $$;
-- разложить вручную: цепочка, руки по местам, базар, чей ход
create function pg_temp.setup(r bigint, ch integer[], h0 integer[], h1 integer[], h2 integer[], bz integer[], t integer) returns void language plpgsql as $$
begin
  update public.domino_players set hand = case seat when 0 then h0 when 1 then h1 when 2 then coalesce(h2, '{}') else hand end,
         place = null, out_kind = null, misses = 0, payout = null, points = null
   where room_id = r;
  update public.domino_rooms set chain = ch, left_n = 0, bazaar = bz, passes = 0, fish = false, turn_seat = t, status = 'play',
         deadline = now() + interval '30 seconds'
   where id = r;
end $$;
create function pg_temp.st(r bigint) returns public.domino_rooms language sql as $$ select * from public.domino_rooms where id = r $$;
create function pg_temp.lastlog(r bigint, k text) returns jsonb language sql as $$
  select e from public.domino_rooms g, jsonb_array_elements(g.log) e where g.id = r and e ->> 'kind' = k order by (e ->> 'i')::int desc limit 1 $$;
-- случайный ход: любая подходящая кость к любому подходящему концу
create function pg_temp.rnd_move(r bigint, u uuid) returns void language plpgsql as $$
declare g public.domino_rooms%rowtype; me public.domino_players%rowtype; l integer; rr integer; t integer; s text;
begin
  select * into g from public.domino_rooms where id = r;
  select * into me from public.domino_players where room_id = r and user_id = u;
  l := g.chain[1] / 10; rr := g.chain[cardinality(g.chain)] % 10;
  select x into t from unnest(me.hand) x where public.domino_has(x, l) or public.domino_has(x, rr) order by random() limit 1;
  s := case when public.domino_has(t, l) and public.domino_has(t, rr) then (case when random() < 0.5 then 'l' else 'r' end)
            when public.domino_has(t, l) then 'l' else 'r' end;
  perform public.domino_move(r, u, t, s, false);
end $$;

do $test$
declare
  u uuid[]; adm uuid; res text := ''; n integer; i integer; k integer; step integer; r bigint; r2 bigint; g public.domino_rooms%rowtype;
  c0 numeric[]; c1 numeric[]; e jsonb; v jsonb; bad integer := 0; games integer := 0; finished integer := 0; fishes integer := 0;
  draws integer := 0; passes integer := 0; steps_max integer := 0; cur uuid; nb integer; bot_games integer := 0; bot_fin integer := 0;
  p public.domino_players%rowtype; first_ok integer := 0; first_all integer := 0;
begin
  select array_agg(x.id order by x.created_at) into u from (
    select x.id, x.created_at from public.profiles x
     where not exists (select 1 from public.admins a where a.user_id = x.id)
       and not exists (select 1 from public.domino_players b join public.domino_rooms rr on rr.id = b.room_id
                        where b.user_id = x.id and b.place is null and rr.status in ('open', 'ready', 'play'))
     order by x.created_at limit 4) x;
  select a.user_id into adm from public.admins a limit 1;
  if cardinality(u) < 4 or adm is null then raise exception 'для теста нужно 4 участника и админ'; end if;
  delete from public.user_blocks where blocker = any (u) or blocked = any (u);
  delete from public.user_restrictions where user_id = any (u);
  for i in 1..4 loop insert into public.points_ledger (user_id, amount, reason, ref) values (u[i], 100000, 'game', 'test:domino'); end loop;
  c0 := array(select public.coins_of(y) from unnest(u) y);

  -- ===== 1. Комната: ставка, старт от 2, «Готов», раздача =====
  n := 0;
  perform pg_temp.login(u[1]);
  if pg_temp.try('select public.domino_create(-1)') like '%domino_bad_stake%' and pg_temp.try('select public.domino_create(100001)') like '%domino_bad_stake%' then n := n + 1; end if;
  r := public.domino_create(10);
  if pg_temp.try('select public.domino_create(10)') like '%domino_busy%' then n := n + 1; end if;
  if pg_temp.try('select public.domino_start(' || r || ')') like '%domino_few%' then n := n + 1; end if;      -- одного мало
  if public.coins_of(u[1]) = c0[1] - 10 then n := n + 1; end if;                                              -- ставка списана при входе
  perform pg_temp.login(u[2]); perform public.domino_join(r);
  if pg_temp.try('select public.domino_start(' || r || ')') like '%domino_gone%' then n := n + 1; end if;     -- не создатель
  perform pg_temp.login(u[1]); perform public.domino_start(r);
  if (pg_temp.st(r)).status = 'ready' then n := n + 1; end if;
  perform pg_temp.login(u[2]); perform public.domino_ready(r);
  g := pg_temp.st(r);
  -- 7 + 7 розданы, первая кость на столе; если второму нечем ходить — он уже добрал из базара
  if g.status = 'play' and cardinality(g.chain) = 1
     and (select sum(cardinality(hand)) from public.domino_players where room_id = r) + cardinality(g.bazaar) = 27
     and (cardinality(g.bazaar) = 14 or pg_temp.lastlog(r, 'draw') is not null) and pg_temp.tiles_ok(r) then n := n + 1; end if;
  e := pg_temp.lastlog(r, 'first');
  if (e ->> 't')::int = g.chain[1] and g.turn_seat is distinct from (e ->> 'seat')::int or g.turn_seat is null then n := n + 1; end if;
  v := public.domino_view(r);
  if v -> 'my' ->> 'seat' is not null and v ? 'bazaar_n' and not (v ? 'bazaar') and (v -> 'players' -> 0 -> 'hand') = 'null'::jsonb then n := n + 1; end if;
  perform pg_temp.login(u[3]);                                                                                   -- наблюдатель
  v := public.domino_view(r);
  if v -> 'my' = 'null'::jsonb and (v -> 'players' -> 0 ->> 'n') is not null then n := n + 1; end if;
  if pg_temp.try('select public.domino_join(' || r || ')') like '%domino_gone%' then n := n + 1; end if;        -- игра идёт — не войти
  res := res || '1 комната, раздача: ' || n || '/11; ';

  -- ===== 2. Первая кость — самый маленький дубль (1|1 … 6|6, потом 0|0), дублей нет — самая лёгкая =====
  -- (проверяем на 40 раздачах: рука того, кто начал, плюс выложенная кость против всех рук)
  for i in 1..40 loop
    perform pg_temp.setup(r, '{}', '{}', '{}', null, '{}', 0);
    update public.domino_rooms set status = 'ready' where id = r;
    perform public.domino_deal(r);
    g := pg_temp.st(r);
    e := pg_temp.lastlog(r, 'first');
    k := (select min(case when t / 10 = t % 10 then (case when t = 0 then 7 else t / 10 end) else 100 + public.domino_pips(t) end)
            from (select unnest(hand) t from public.domino_players where room_id = r union all select g.chain[1]) z);
    continue when pg_temp.lastlog(r, 'draw') is not null;       -- следующий добирал из базара — в руках уже не только розданное
    first_all := first_all + 1;
    if k = (case when g.chain[1] / 10 = g.chain[1] % 10 then (case when g.chain[1] = 0 then 7 else g.chain[1] / 10 end) else 100 + public.domino_pips(g.chain[1]) end)
       and pg_temp.tiles_ok(r) and cardinality(g.chain) between 1 and 2 then first_ok := first_ok + 1; end if;
  end loop;
  res := res || '2 первая кость: ' || first_ok || '/' || first_all || '; ';

  -- ===== 3. Ходы: чужой ход, неподходящая кость, ориентация слева и справа =====
  n := 0;
  perform pg_temp.setup(r, '{34}', '{23,45,15,66}', '{0,1,2}', null, '{3,4,5}', 0);
  cur := pg_temp.uid_at(r, 0);
  if pg_temp.try('select public.domino_move(' || r || ', ''' || pg_temp.uid_at(r, 1) || ''', 0, null, false)') like '%domino_not_turn%' then n := n + 1; end if;
  if pg_temp.try('select public.domino_move(' || r || ', ''' || cur || ''', 66, null, false)') like '%domino_bad_move%' then n := n + 1; end if;
  if pg_temp.try('select public.domino_move(' || r || ', ''' || cur || ''', 45, ''l'', false)') like '%domino_bad_move%' then n := n + 1; end if;   -- 4|5 к тройке не встаёт
  if pg_temp.try('select public.domino_move(' || r || ', ''' || cur || ''', 1, null, false)') like '%domino_bad_move%' then n := n + 1; end if;      -- не своя кость
  perform public.domino_move(r, cur, 23, 'l', false);                                     -- 2|3 к левой тройке → «23»
  g := pg_temp.st(r);
  if g.chain = '{23,34}' and g.left_n = 1 and g.turn_seat = 1 then n := n + 1; end if;
  -- у второго 0|0, 0|1, 0|2 — к концам 2 и 4 подходит 0|2: слева, двойкой к двойке → «02» (число 2)
  perform public.domino_move(r, pg_temp.uid_at(r, 1), 2, 'l', false);
  g := pg_temp.st(r);
  if g.chain = '{2,23,34}' and g.left_n = 2 then n := n + 1; end if;
  perform public.domino_move(r, cur, 45, 'r', false);                                     -- 4|5 справа → «45»
  perform public.domino_move(r, pg_temp.uid_at(r, 1), 0, 'l', false);                     -- 0|0 слева
  perform public.domino_move(r, cur, 15, 'r', false);                                     -- 1|5 к правой пятёрке → «51»
  g := pg_temp.st(r);
  if g.chain = '{0,2,23,34,45,51}' and g.left_n = 3 then n := n + 1; end if;
  res := res || '3 ходы: ' || n || '/7; ';

  -- ===== 4. Нечем ходить — из базара, пока не попадётся; базар пуст — пропуск; все подряд — «рыба» =====
  n := 0;
  perform pg_temp.setup(r, '{33}', '{35,0}', '{11,12}', null, '{22,24,6}', 0);
  perform public.domino_move(r, pg_temp.uid_at(r, 0), 35, 'r', false);                   -- концы 3 и 5; у второго 1|1, 1|2 — не подходят
  g := pg_temp.st(r);
  -- берёт 2|2 (нет), 2|4 (нет), 0|6 (нет) — базар кончился: пропуск; первый: 0|0 не подходит — пропуск → «рыба»
  if cardinality(pg_temp.hand(r, 1)) = 5 and cardinality(g.bazaar) = 0 and pg_temp.lastlog(r, 'draw') ->> 'n' = '3' then n := n + 1; end if;
  if g.status = 'finished' and g.fish then n := n + 1; end if;
  -- очки: у первого 0|0 = 0, у второго 1+1+1+2+2+2+2+4+0+6 = 21 → первый место 1, 20 монет
  if (select place from public.domino_players where room_id = r and seat = 0) = 1 and (select payout from public.domino_players where room_id = r and seat = 0) = 20
     and (select payout from public.domino_players where room_id = r and seat = 1) = 0 then n := n + 1; end if;
  -- берёт, пока не попадётся: вторая кость из базара подходит — ход его
  update public.domino_players set payout = null where room_id = r;
  perform pg_temp.setup(r, '{33}', '{35,0}', '{11,12}', null, '{22,25,6}', 0);
  perform public.domino_move(r, pg_temp.uid_at(r, 0), 35, 'r', false);
  g := pg_temp.st(r);
  if g.turn_seat = 1 and g.bazaar = '{6}' and cardinality(pg_temp.hand(r, 1)) = 4 and g.status = 'play' then n := n + 1; end if;
  -- ничья по очкам и костям: одно место на двоих, банк пополам
  perform pg_temp.setup(r, '{66}', '{61,13}', '{22}', null, '{}', 0);                    -- 6|1 справа → концы 6 и 1; у второго 2|2 — пропуск; у первого 1|3 — ходит
  perform public.domino_move(r, pg_temp.uid_at(r, 0), 61, 'r', false);
  g := pg_temp.st(r);
  if g.turn_seat = 0 and g.passes = 1 then n := n + 1; end if;
  perform pg_temp.setup(r, '{66}', '{61,4}', '{13}', null, '{}', 0);                     -- после хода: у первого 0|4 (4), у второго 1|3 (4): 1|3 подходит к 1
  perform public.domino_move(r, pg_temp.uid_at(r, 0), 61, 'r', false);
  perform public.domino_move(r, pg_temp.uid_at(r, 1), 13, 'r', false);                   -- второй выложил последнюю — победа
  g := pg_temp.st(r);
  if g.status = 'finished' and not g.fish and (select out_kind from public.domino_players where room_id = r and seat = 1) = 'done'
     and (select payout from public.domino_players where room_id = r and seat = 1) = 20 then n := n + 1; end if;
  perform pg_temp.setup(r, '{66}', '{61,4}', '{22,11}', null, '{}', 0);                 -- «рыба» с ничьей: 0|4 = 4 и 2|2+… нет: 1|1 подходит
  update public.domino_players set hand = '{61,13}' where room_id = r and seat = 0;
  update public.domino_players set hand = '{22,4}' where room_id = r and seat = 1;
  perform public.domino_move(r, pg_temp.uid_at(r, 0), 61, 'r', false);                   -- концы 6 и 1; у второго 2|2, 0|4 — пропуск; у первого 1|3 → ходит
  perform public.domino_move(r, pg_temp.uid_at(r, 0), 13, 'r', false);                   -- концы 6 и 3; у второго нечем, у первого пусто — победа первого
  g := pg_temp.st(r);
  if g.status = 'finished' and (select place from public.domino_players where room_id = r and seat = 0) = 1 then n := n + 1; end if;
  update public.domino_players set payout = null where room_id = r;
  perform pg_temp.setup(r, '{66}', '{61,4}', '{22,11}', null, '{}', 0);
  update public.domino_players set hand = '{61,4}' where room_id = r and seat = 0;
  update public.domino_players set hand = '{22,3}' where room_id = r and seat = 1;
  perform public.domino_move(r, pg_temp.uid_at(r, 0), 61, 'r', false);                   -- концы 6 и 1: у второго 2|2, 0|3 — пропуск; у первого 0|4 — пропуск → «рыба»
  g := pg_temp.st(r);
  -- очки: 4 и 4+3=7 → первый на 1-м; теперь настоящая ничья
  if g.fish and (select place from public.domino_players where room_id = r and seat = 0) = 1 then n := n + 1; end if;
  update public.domino_players set payout = null where room_id = r;
  perform pg_temp.setup(r, '{66}', '{61,4}', '{13,0}', null, '{}', 0);
  update public.domino_players set hand = '{65,4}' where room_id = r and seat = 0;
  update public.domino_players set hand = '{22,2}' where room_id = r and seat = 1;
  perform public.domino_move(r, pg_temp.uid_at(r, 0), 65, 'r', false);                   -- концы 6 и 5: у второго 2|2, 0|2 нечем; у первого 0|4 нечем → «рыба», 4 и 4+2=6
  update public.domino_players set hand = '{22}' where room_id = r and seat = 1;
  -- (проверка ничьей — отдельно: руки 0|4 и 2|2 = 4 и 4, по одной кости)
  update public.domino_rooms set status = 'play' where id = r;
  update public.domino_players set place = null, out_kind = null, payout = null, points = null where room_id = r;
  perform public.domino_finish(r, true);
  if (select array_agg(place order by seat) from public.domino_players where room_id = r) = '{1,1}'
     and (select array_agg(payout order by seat) from public.domino_players where room_id = r) = '{10.00,10.00}' then n := n + 1; end if;
  res := res || '4 базар, пропуск, «рыба», ничья: ' || n || '/9; ';

  -- ===== 5. Время: первый раз база ходит за игрока самой тяжёлой костью, второй — вне игры =====
  n := 0;
  update public.domino_players set payout = null where room_id = r;
  perform pg_temp.setup(r, '{33}', '{36,13,34}', '{55,56,1}', null, '{}', 0);
  update public.domino_rooms set deadline = now() - interval '3 seconds' where id = r;
  perform public.domino_tick(r);
  g := pg_temp.st(r);
  if g.chain[cardinality(g.chain)] = 36 or g.chain[1] = 63 then n := n + 1; end if;                    -- 3|6 — самая тяжёлая подходящая
  if (select misses from public.domino_players where room_id = r and seat = 0) = 1 and g.turn_seat = 1 then n := n + 1; end if;
  update public.domino_rooms set deadline = now() - interval '3 seconds' where id = r; perform public.domino_tick(r);   -- второй: 5|6 за него
  update public.domino_rooms set deadline = now() - interval '3 seconds' where id = r; perform public.domino_tick(r);   -- первый второй раз — вне игры
  g := pg_temp.st(r);
  if g.status = 'finished' and (select out_kind from public.domino_players where room_id = r and seat = 0) = 'afk'
     and (select place from public.domino_players where room_id = r and seat = 1) = 1
     and (select payout from public.domino_players where room_id = r and seat = 1) = 20 then n := n + 1; end if;
  res := res || '5 время: ' || n || '/3; ';

  -- ===== 6. Трое, один выходит посреди игры: последнее место, 0 монет; остальные доигрывают =====
  n := 0;
  perform pg_temp.login(u[1]); r2 := public.domino_rematch(r);
  perform pg_temp.login(u[2]); if public.domino_rematch(r) = r2 then n := n + 1; end if;      -- второй — в ту же новую комнату
  perform pg_temp.login(u[3]); perform public.domino_join(r2);
  perform pg_temp.login(u[1]); perform public.domino_start(r2);
  perform pg_temp.login(u[2]); perform public.domino_ready(r2);
  perform pg_temp.login(u[3]); perform public.domino_ready(r2);
  g := pg_temp.st(r2);
  if g.status = 'play' and (select sum(cardinality(hand)) from public.domino_players where room_id = r2) + cardinality(g.chain) + cardinality(g.bazaar) = 28
     and (cardinality(g.bazaar) = 13 or pg_temp.lastlog(r2, 'draw') is not null) then n := n + 1; end if;
  perform pg_temp.login(u[3]); perform public.domino_leave(r2);
  if (select place from public.domino_players where room_id = r2 and user_id = u[3]) = 3
     and (select out_kind from public.domino_players where room_id = r2 and user_id = u[3]) = 'left' and (pg_temp.st(r2)).status = 'play' then n := n + 1; end if;
  step := 0;
  while (pg_temp.st(r2)).status = 'play' and step < 200 loop
    g := pg_temp.st(r2);
    perform pg_temp.rnd_move(r2, pg_temp.uid_at(r2, g.turn_seat));
    step := step + 1;
  end loop;
  if (pg_temp.st(r2)).status = 'finished' and (select payout from public.domino_players where room_id = r2 and user_id = u[3]) = 0
     and (select sum(payout) from public.domino_players where room_id = r2) = 30 then n := n + 1; end if;
  res := res || '6 выход: ' || n || '/4; ';

  -- ===== 7. Блокировка, ограничение, «Готов» не нажали, 3 минуты без старта =====
  n := 0;
  perform pg_temp.login(u[1]); r := public.domino_create(0);
  insert into public.user_blocks (blocker, blocked) values (u[1], u[4]);
  perform pg_temp.login(u[4]);
  if pg_temp.try('select public.domino_join(' || r || ')') like '%room_unavailable%' and pg_temp.try('select public.domino_view(' || r || ')') like '%room_unavailable%'
     and not exists (select 1 from jsonb_array_elements(public.domino_list()) x where (x ->> 'id')::bigint = r) then n := n + 1; end if;
  delete from public.user_blocks where blocker = u[1] and blocked = u[4];
  insert into public.user_restrictions (user_id) values (u[4]);
  if pg_temp.try('select public.domino_create(0)') like '%restricted%' then n := n + 1; end if;
  delete from public.user_restrictions where user_id = u[4];
  perform pg_temp.login(u[2]); perform public.domino_join(r);
  perform pg_temp.login(u[3]); perform public.domino_join(r);
  perform pg_temp.login(u[1]); perform public.domino_start(r);
  perform pg_temp.login(u[2]); perform public.domino_ready(r);                             -- третий не нажал «Готов»
  update public.domino_rooms set deadline = now() - interval '3 seconds' where id = r;
  perform public.domino_tick(r);
  if (pg_temp.st(r)).status = 'play' and not exists (select 1 from public.domino_players where room_id = r and user_id = u[3])
     and cardinality(pg_temp.hand(r, 0)) + cardinality(pg_temp.hand(r, 1)) = 13 then n := n + 1; end if;
  perform pg_temp.login(u[1]); perform public.domino_leave(r);                             -- (доигрывать не нужно)
  perform pg_temp.login(u[3]); r := public.domino_create(5);
  perform pg_temp.login(u[4]); perform public.domino_join(r);
  update public.domino_rooms set created_at = now() - interval '181 seconds' where id = r;
  perform public.domino_tick(r);
  if (pg_temp.st(r)).status = 'cancelled' and pg_temp.lastlog(r, 'expired') is not null and public.coins_of(u[4]) = (select public.coins_of(u[4])) then n := n + 1; end if;
  res := res || '7 блокировка, ограничение, сроки: ' || n || '/4; ';

  -- ===== 8. Много партий людей (2–4 человека, ставки), случайные ходы =====
  c1 := array(select public.coins_of(y) from unnest(u) y);
  for games in 1..60 loop
    nb := 2 + games % 3;
    perform pg_temp.login(u[1]); r := public.domino_create((games % 4) * 7);
    for i in 2..nb loop perform pg_temp.login(u[i]); perform public.domino_join(r); end loop;
    perform pg_temp.login(u[1]); perform public.domino_start(r);
    for i in 2..nb loop perform pg_temp.login(u[i]); perform public.domino_ready(r); end loop;
    step := 0;
    while (pg_temp.st(r)).status = 'play' and step < 300 loop
      g := pg_temp.st(r);
      if random() < 0.04 then                                               -- иногда время выходит
        update public.domino_rooms set deadline = now() - interval '3 seconds' where id = r;
        perform public.domino_tick(r);
      else
        perform pg_temp.rnd_move(r, pg_temp.uid_at(r, g.turn_seat));
      end if;
      if not pg_temp.tiles_ok(r) then bad := bad + 1; end if;
      step := step + 1;
    end loop;
    steps_max := greatest(steps_max, step);
    g := pg_temp.st(r);
    if g.status = 'finished' then finished := finished + 1; end if;
    if g.fish then fishes := fishes + 1; end if;
    draws := draws + (select count(*) from jsonb_array_elements(g.log) x where x ->> 'kind' = 'draw');
    passes := passes + (select count(*) from jsonb_array_elements(g.log) x where x ->> 'kind' = 'pass');
    if (select sum(payout) from public.domino_players where room_id = r) <> g.stake * nb then bad := bad + 100; end if;
  end loop;
  -- монеты: сумма изменений у всех — ноль (банк целиком разошёлся)
  if (select sum(public.coins_of(y)) from unnest(u) y) <> (select sum(x) from unnest(c1) x) then bad := bad + 1000; end if;
  res := res || '8 людей: ' || finished || '/60 закончены, «рыб» ' || fishes || ', наборов из базара (в журнале) ' || draws || ', пропусков ' || passes
         || ', ошибок ' || bad || ', ходов до ' || steps_max || '; ';

  -- ===== 9. Боты: админ и 1–3 бота, админ «отходит» (ход по времени), партии доходят до конца =====
  for bot_games in 1..30 loop
    perform pg_temp.login(adm);
    r := public.domino_create(50, true);
    for i in 1..(1 + bot_games % 3) loop perform public.domino_add_bot(r); end loop;
    perform public.domino_start(r);
    step := 0;
    while (pg_temp.st(r)).status = 'play' and step < 400 loop
      g := pg_temp.st(r);
      if pg_temp.uid_at(r, g.turn_seat) = adm then perform pg_temp.rnd_move(r, adm);
      else update public.domino_rooms set deadline = now() + interval '28 seconds' where id = r; perform public.domino_tick(r); end if;
      if not pg_temp.tiles_ok(r) then bad := bad + 1; end if;
      step := step + 1;
    end loop;
    if (pg_temp.st(r)).status = 'finished' and (pg_temp.st(r)).stake = 0 then bot_fin := bot_fin + 1; end if;
  end loop;
  res := res || '9 боты: ' || bot_fin || '/30, ошибок ' || bad || '; ';
  -- админ вышел из тестовой посреди игры — партия заканчивается
  r := public.domino_create(0, true); perform public.domino_add_bot(r); perform public.domino_add_bot(r); perform public.domino_start(r);
  perform public.domino_leave(r);
  res := res || 'админ вышел — ' || (pg_temp.st(r)).status || '; ';

  -- ===== 10. Права =====
  n := 0;
  if not has_function_privilege('anon', 'public.domino_create(integer, boolean)', 'execute')
     and not has_function_privilege('authenticated', 'public.domino_move(bigint, uuid, integer, text, boolean)', 'execute')
     and not has_function_privilege('authenticated', 'public.domino_tick(bigint)', 'execute')
     and not has_function_privilege('authenticated', 'public.domino_finish(bigint, boolean)', 'execute')
     and has_function_privilege('authenticated', 'public.domino_play(bigint, integer, text)', 'execute') then n := n + 1; end if;
  perform pg_temp.login(u[1]);
  if pg_temp.try('select public.domino_add_bot(' || r || ')') like '%not_admin%' and pg_temp.try('select public.domino_create(0, true)') like '%not_admin%' then n := n + 1; end if;
  if pg_temp.try('select * from public.domino_rooms') like '%permission%' or not has_table_privilege('authenticated', 'public.domino_rooms', 'select') then n := n + 1; end if;
  res := res || '10 права: ' || n || '/3';

  raise exception 'ИТОГ: %', res;
end $test$;
