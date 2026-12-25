// «Одна карта»: N живых игроков (2–6) играют через сайт.   node one-card-players.js 4   (WIDTH=360 — узкий телефон)
// Вход: хозяин открывает комнату, второй — по коду, третий — по ссылке ?tab=one_card&room=КОД, остальные — из списка; режим «До 500 очков».
// Проверки: у каждого на экране только свои карты (столько, сколько в базе), у соперников — только число карт; «Правила» закрываются
// «Назад»; «Джокер +4» нечестно и честно (итог словами); забыл «Одна карта!» — двое жмут «Поймать» одновременно, штраф один раз;
// сказал заранее — поймать нельзя; три пропуска хода — вне игры; игрок закрывает сайт и возвращается; раунд — пауза с руками и очками,
// «Следующий раунд»; партия до 500 — победитель; «Сыграть ещё»; на 360 px ничего не вылезает; все 108 карт на месте; ошибок нет.
// Часть положений на столе задаём прямо в базе (вспомогательные функции oc_t_* создаются здесь же, только в локальной базе).
const { execFileSync } = require('child_process');
const B = require('./browser');
const N = Math.max(2, Math.min(6, parseInt(process.argv[2], 10) || 4));
const shot = B.shooter(__dirname + '/shots');
const q = (sql) => execFileSync('psql', ['-h', '/tmp', '-p', '5433', '-U', 'postgres', '-d', process.env.DB || 'oc', '-qAt', '-c', sql]).toString().trim();
q(`insert into public.profiles (id, display_name, color) select md5('sp-local-' || k)::uuid, 'Игрок ' || k, '#7FB3D5' from generate_series(1, 12) k on conflict do nothing`);
q(`update public.one_card_rooms set status = 'cancelled', finished_at = now() where status in ('open', 'play')`);
q(`update public.app_settings set value = 'true' where key = 'one_card_enabled'; update public.app_settings set value = '100' where key = 'one_card_rooms_per_hour'`);
q(`create or replace function public.oc_t_hand(r bigint, u uuid, h int[]) returns void language plpgsql as $$
declare old int[];
begin
  select hand into old from public.one_card_players where room_id = r and user_id = u;
  update public.one_card_players set hand = array(select c from unnest(hand) c where not c = any (h)) where room_id = r and user_id <> u;
  update public.one_card_rooms set deck = array(select c from unnest(deck) c where not c = any (h)) || array(select c from unnest(old) c where not c = any (h)),
    discard = array(select c from unnest(discard) c where not c = any (h)) where id = r;
  update public.one_card_players set hand = h, said = false where room_id = r and user_id = u;
  update public.one_card_rooms set version = version + 1 where id = r;
end $$;
create or replace function public.oc_t_top(r bigint, top int, col int, s int) returns void language plpgsql as $$
begin
  update public.one_card_players set hand = array_remove(hand, top) where room_id = r;
  update public.one_card_rooms set deck = array_remove(deck, top), discard = array_remove(discard, top) || top, color = col, turn = s, phase = 'turn',
    turn_at = now(), deadline = now() + interval '60 seconds', drawn = null, w4_by = null, w4_fair = null, catch_seat = null, version = version + 1 where id = r;
  update public.one_card_players set misses = 0 where room_id = r;
end $$;`);
const ids = q(`select string_agg(id::text, ',' order by created_at, id) from (select id, created_at from public.profiles
  where not exists (select 1 from public.admins a where a.user_id = id) order by created_at, id limit ${N}) t`).split(',');
if (ids.length < N) throw new Error('в базе мало участников');
const fail = [];
const check = (ok, what) => { if (!ok) fail.push(what); console.log((ok ? 'ok  ' : 'FAIL') + ' ' + what); };
let room = 0;
const seatOf = (i) => +q(`select seat from public.one_card_players where room_id = ${room} and user_id = '${ids[i]}'`);
const idxOfSeat = (s) => ids.indexOf(q(`select user_id from public.one_card_players where room_id = ${room} and seat = ${s}`));
const handN = (i) => +q(`select cardinality(hand) from public.one_card_players where room_id = ${room} and user_id = '${ids[i]}'`);
const R = (col) => q(`select ${col} from public.one_card_rooms where id = ${room}`);
const whole = () => q(`select count(*) = 108 and count(distinct c) = 108 from (select unnest(deck) c from public.one_card_rooms where id = ${room}
  union all select unnest(discard) from public.one_card_rooms where id = ${room} union all select unnest(hand) from public.one_card_players where room_id = ${room}) t`) === 't';
const nextSeat = (s) => +q(`select public.one_card_step(${room}, ${s}, 1, dir) from public.one_card_rooms where id = ${room}`);
const active = () => ids.map((u, i) => i).filter(i => q(`select out is null and left_at is null from public.one_card_players where room_id = ${room} and user_id = '${ids[i]}'`) === 't');
const waitDb = async (cond, ms) => { const t = Date.now(); while (Date.now() - t < (ms || 8000)) { if (cond()) return true; await B.sleep(200); } return false; };
const hset = (i, h) => q(`select public.oc_t_hand(${room}, '${ids[i]}', array[${h.join(',')}]::int[])`);
const top = (c, col, i) => q(`select public.oc_t_top(${room}, ${c}, ${col}, ${seatOf(i)})`);

// Ход через сайт за игрока i: цвет / ответ на «+4» / взятая карта / подходящая карта / взять из колоды
async function uiTurn(p, opts) {
  opts = opts || {};
  const v0 = R('version');
  await p.waitForSelector('.oc-turn.mine', { timeout: 8000 });
  await B.sleep(150);
  if (await p.locator('.oc-act button:has-text("Проверить «+4»")').count()) {
    await p.locator('.oc-act button', { hasText: opts.accept ? 'Взять 4' : 'Проверить «+4»' }).click();
  } else if (await p.locator('.oc-act .oc-colbtn').count()) {
    await p.locator('.oc-act .oc-colbtn').nth(opts.color || 0).click();
  } else if (await p.locator('.oc-act button:has-text("Сыграть её")').count()) {
    await p.locator('.oc-act button:has-text("Сыграть её")').click();
    await B.sleep(200);
    if (await p.locator('.oc-act .oc-colbtn').count()) await p.locator('.oc-act .oc-colbtn').nth(opts.color || 0).click();
  } else if (await p.locator('.oc-hand button.oc-c.ok').count() && !opts.draw) {
    if (opts.say && await p.locator('.oc-say').count()) { await p.locator('.oc-say').click(); await waitDb(() => R('version') !== v0); }
    if (opts.pick != null) await p.locator('.oc-hand button.oc-c[data-card="' + opts.pick + '"]').click();
    else await p.locator('.oc-hand button.oc-c.ok').nth(opts.card || 0).click();
    await p.locator('.oc-act button', { hasText: /^Сыграть: / }).click();
    await B.sleep(200);
    if (await p.locator('.oc-act .oc-colbtn').count()) await p.locator('.oc-act .oc-colbtn').nth(opts.color || 0).click();
  } else {
    await p.locator('.oc-act button', { hasText: 'Взять карту' }).click();
  }
  return waitDb(() => R('version') !== v0);
}

(async () => {
  const browser = await B.launch(), errors = [];
  const P = [];
  for (let i = 0; i < N; i++) P.push(await B.phone(browser, ids[i], errors, { tag: 'игрок' + (i + 1) }));
  for (let i = 0; i < N; i++) if (i !== 2) await B.openOneCard(P[i]);
  await P[0].getByRole('button', { name: 'Новая комната' }).click();
  await P[0].getByRole('button', { name: /^Открыть комнату/ }).click();
  await P[0].waitForSelector('.sp-code-big');
  const code = (await P[0].locator('.sp-code-big').textContent()).trim();
  room = +q(`select id from public.one_card_rooms where code = '${code}'`);
  check(/^[A-Z0-9]{6}$/.test(code) && room > 0 && R('mode') === 'one', 'комната открыта, код ' + code + ', «Одна партия»');
  await P[0].locator('.sp-lobby .oc-modes button', { hasText: 'До 500 очков' }).click();
  check(await waitDb(() => R('mode') === '500'), 'хозяин выбрал «До 500 очков»');
  if (N > 1) {
    await P[1].locator('#oc-code').fill(code.toLowerCase());
    await P[1].getByRole('button', { name: 'Войти по коду' }).click();
    await P[1].waitForSelector('.sp-lobby');
  }
  if (N > 2) {
    await P[2].goto('http://localhost:8099/?tab=one_card&room=' + code);
    await P[2].waitForSelector('.sp-lobby', { timeout: 15000 });
  }
  for (let i = 3; i < N; i++) {
    await P[i].waitForSelector('.duel-row button:has-text("Войти")', { timeout: 25000 });
    await P[i].locator('.duel-row button:has-text("Войти")').first().click();
    await P[i].waitForSelector('.sp-lobby');
  }
  await B.sleep(1500);
  check(await P[0].locator('.sp-lobby .dk-seat').count() === N, 'в лобби ' + N + ' игроков');
  check(!(await P[1].getByRole('button', { name: 'Начать' }).count()), 'у не-хозяина нет «Начать»');
  check(/до 500/.test(await P[1].locator('.sp-lobby').textContent()), 'гость видит режим «до 500»');
  await shot(P[0], 'oc_lobby');
  await P[0].getByRole('button', { name: 'Начать' }).click();
  for (const p of P) await p.waitForSelector('.oc-play', { timeout: 25000 });
  await B.sleep(1500);

  // свои карты — как в базе; у соперников — только число; чужих рук нет
  let handsOk = true;
  for (let i = 0; i < N; i++) {
    const onScreen = await P[i].locator('.oc-hand button.oc-c').count();
    const counts = await P[i].locator('.oc-count b').allTextContents();
    const dbCounts = q(`select string_agg(cardinality(hand)::text, ',' order by seat) from public.one_card_players where room_id = ${room}`).split(',');
    if (onScreen !== handN(i) || counts.join(',') !== dbCounts.join(',') || await P[i].locator('.oc-res').count()) {
      handsOk = false; console.log('игрок ' + (i + 1) + ': на экране ' + onScreen + ', в базе ' + handN(i) + '; счётчики ' + counts + ' / ' + dbCounts);
    }
  }
  check(handsOk, 'у каждого на экране свои карты (как в базе), у соперников — только число карт');
  check(whole(), 'все 108 карт на месте');
  const wide = async (p) => p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
  check(await wide(P[0]), 'по ширине ничего не вылезает (' + (+process.env.WIDTH || 390) + ' px)');
  await shot(P[idxOfSeat(+R('turn'))], 'oc_turn');

  // «Правила» закрываются «Назад»
  await P[1 % N].locator('.dk-gamebar button', { hasText: 'Правила' }).click();
  await P[1 % N].waitForSelector('.sp-rules-sheet');
  await P[1 % N].goBack(); await B.sleep(500);
  check(!(await P[1 % N].locator('.sp-rules-sheet').count()) && await P[1 % N].locator('.oc-play').count(), '«Правила» закрываются «Назад», игра на месте');

  // «Джокер +4» нечестно: у сыгравшего есть карта текущего цвета → берёт 4 он
  let a = 0, b = idxOfSeat(nextSeat(seatOf(0)));
  hset(a, [104, 1, 26]);
  top(9, 0, a);   // сверху красная 5
  await B.sleep(1300);
  await uiTurn(P[a], { pick: 104, color: 2 });
  check(R('w4_by') === String(seatOf(a)), '«Джокер +4» сыгран, ждём ответа следующего');
  await P[b].waitForSelector('.oc-act button:has-text("Проверить «+4»")', { timeout: 8000 });
  await shot(P[b], 'oc_w4');
  await uiTurn(P[b]);
  await B.sleep(1300);
  check(handN(a) === 6 && R('turn') === String(seatOf(b)), 'проверка «+4»: нечестно — сыгравший взял 4, ход у проверявшего');
  check(/Проверка «\+4»: нечестно/.test(await P[a].locator('.oc-news').textContent()), 'итог словами: «Проверка «+4»: нечестно»');
  // честно: у сыгравшего нет карт текущего цвета → проверявший берёт 6 и пропускает ход
  const c = idxOfSeat(nextSeat(seatOf(b)));
  hset(b, [105, 27, 28]);   // цвет сейчас зелёный, у игрока только жёлтые
  hset(c, [3, 4, 29]);
  await B.sleep(1300);
  await uiTurn(P[b], { pick: 105, color: 3 });
  await P[c].waitForSelector('.oc-act button:has-text("Проверить «+4»")', { timeout: 8000 });
  await uiTurn(P[c]);
  await B.sleep(1300);
  check(handN(c) === 9 && R('turn') !== String(seatOf(c)) && /Проверка «\+4»: честно/.test(await P[c].locator('.oc-news').textContent()),
    'проверка «+4»: честно — проверявший взял 6 и пропустил ход');
  check(whole(), 'все 108 карт на месте');

  // забыл «Одна карта!»: соперники жмут «Поймать» одновременно — штраф ровно 2 карты, один раз
  a = 0; b = idxOfSeat(nextSeat(seatOf(0)));
  hset(a, [12, 77]); top(10, 0, a);   // красная 5; играем красную 6, остаётся синяя 1
  await B.sleep(1300);
  check(await P[a].locator('.oc-say').count() === 1, 'перед последней картой у игрока есть «Одна карта!»');
  await uiTurn(P[a]);   // не сказал
  const others = ids.map((u, i) => i).filter(i => i !== a).slice(0, 2);
  for (const i of others) await P[i].waitForSelector('.oc-catch', { timeout: 8000 });
  await shot(P[others[0]], 'oc_catch');
  check(await P[a].locator('.oc-say').count() === 1 && !(await P[a].locator('.oc-catch').count()), 'у забывшего — «Одна карта!», у соперников — «Поймать»');
  await Promise.all(others.map(i => P[i].locator('.oc-catch').click().catch(() => {})));
  await B.sleep(1500);
  check(handN(a) === 3 && +q(`select count(*) from jsonb_array_elements((select log from public.one_card_rooms where id = ${room})) e where e ->> 'kind' = 'catch'`) === 1,
    'поймали один раз: +2 карты (нажимали ' + others.length + ')');
  check(!(await P[others[0]].locator('.oc-catch').count()), 'кнопка «Поймать» исчезла');
  // сказал заранее — поймать нельзя
  hset(a, [12, 77]); top(10, 0, a);
  await B.sleep(1300);
  await uiTurn(P[a], { say: true });
  await B.sleep(1300);
  check(R('catch_seat') === '' && !(await P[b].locator('.oc-catch').count()) && /«Одна карта!»/.test(await P[b].locator('.oc-seats').textContent()),
    'сказал «Одна карта!» заранее — поймать нельзя, соперники видят отметку');
  // окно «Поймать» закрывается, как только сходил следующий
  hset(a, [12, 77]); top(10, 0, a);
  await B.sleep(1300);
  await uiTurn(P[a]);
  await P[b].waitForSelector('.oc-catch', { timeout: 8000 });
  await uiTurn(P[b], { draw: true });
  await B.sleep(1300);
  check(R('catch_seat') === '' && handN(a) === 1 && !(await P[b].locator('.oc-catch').count()), 'следующий сходил — ловить поздно');
  check(whole(), 'все 108 карт на месте');

  // игрок закрывает сайт и возвращается
  const k = N - 1;
  await P[k].context().close();
  q(`update public.one_card_players set seen_at = now() - interval '30 seconds' where room_id = ${room} and user_id = '${ids[k]}'`);
  await B.sleep(1500);
  check(/нет связи/.test(await P[0].locator('.oc-seats').textContent()), 'у остальных: «нет связи»');
  P[k] = await B.phone(browser, ids[k], errors, { tag: 'вернулся' });
  await B.openOneCard(P[k]);
  await P[k].locator('.duel-row button', { hasText: 'Вернуться' }).click();
  await P[k].waitForSelector('.oc-play', { timeout: 10000 });
  check(await P[k].locator('.oc-hand button.oc-c').count() === handN(k), 'вернулся(ась) — карты на месте');

  // три раза не успел — вне игры, карты в колоду (если игроков больше двух)
  if (N > 2) {
    const z = 2;
    for (let t = 0; t < 3; t++) {
      q(`select public.oc_t_top(${room}, 9, 0, ${seatOf(z)}); update public.one_card_players set misses = ${t} where room_id = ${room} and user_id = '${ids[z]}';
         update public.one_card_rooms set deadline = now() - interval '1 second' where id = ${room}`);
      await B.sleep(1500);
    }
    check(q(`select out from public.one_card_players where room_id = ${room} and user_id = '${ids[z]}'`) === 'afk' && handN(z) === 0 && whole(), 'трижды не успел(а) — вне игры, карты в колоду');
    await P[z].waitForSelector('text=Ты вне игры', { timeout: 8000 });
    check(/вне игры/.test(await P[0].locator('.oc-seats').textContent()), 'остальные видят «вне игры»');
  }

  // доигрываем раунд через сайт (руки укорачиваем до 2 карт)
  async function playOut(maxMoves) {
    for (let m = 0; m < maxMoves; m++) {
      if (R('status') !== 'play' || R('phase') !== 'turn') return true;
      const t = idxOfSeat(+R('turn'));
      if (Math.random() < 0.15 && R('catch_seat') !== '') {
        const hunter = active().find(i => String(seatOf(i)) !== R('catch_seat'));
        if (hunter != null && await P[hunter].locator('.oc-catch').count()) await P[hunter].locator('.oc-catch').click().catch(() => {});
      }
      await uiTurn(P[t], { say: Math.random() < 0.8, color: Math.floor(Math.random() * 4), accept: Math.random() < 0.5 });
      await B.sleep(300);
    }
    return R('status') !== 'play' || R('phase') !== 'turn';
  }
  for (const i of active()) hset(i, q(`select array_to_string(hand[1:2], ',') from public.one_card_players where room_id = ${room} and user_id = '${ids[i]}'`).split(',').map(Number));
  await B.sleep(1200);
  check(await playOut(200), 'раунд доигран через сайт');
  const w1 = idxOfSeat(+R('winner_seat'));
  check(R('phase') === 'pause' && R('status') === 'play', 'режим «До 500»: после раунда пауза');
  await P[0].waitForSelector('.sp-result', { timeout: 8000 });
  const pts = +q(`select round_pts from public.one_card_players where room_id = ${room} and user_id = '${ids[w1]}'`);
  const sum = +q(`select coalesce(sum(p), 0) from (select (select sum(case when c >= 100 then 50 when c % 25 >= 19 then 20 when c % 25 = 0 then 0 else ((c % 25) - 1) / 2 + 1 end)
     from unnest(hand) c) p from public.one_card_players where room_id = ${room} and user_id <> '${ids[w1]}' and out is null and left_at is null) t`);
  check(pts === sum, 'очки победителю раунда = сумма карт соперников (' + pts + ')');
  check(await P[(w1 + 1) % N].locator('.oc-res .oc-hand.small').count() >= 1 && /Раунд 1: выиграл\(а\)/.test(await P[(w1 + 1) % N].locator('.sp-result').textContent()),
    'в паузе видны руки соперников и итог раунда');
  await shot(P[0], 'oc_pause');
  await P[0].getByRole('button', { name: 'Следующий раунд' }).click();
  check(await waitDb(() => R('round_no') === '2' && R('phase') === 'turn'), '«Следующий раунд» — раунд 2');
  // раунд 2 — кто-то добирает до 500
  q(`update public.one_card_players set score = 499 where room_id = ${room}`);
  for (const i of active()) hset(i, q(`select array_to_string(hand[1:2], ',') from public.one_card_players where room_id = ${room} and user_id = '${ids[i]}'`).split(',').map(Number));
  await B.sleep(1200);
  check(await playOut(200), 'раунд 2 доигран');
  check(R('status') === 'finished' && R('end_reason') === 'done', 'набрали 500 — партия окончена');
  const w2 = idxOfSeat(+R('winner_seat'));
  await P[w2].waitForSelector('.sp-result', { timeout: 8000 });
  const loser = active().find(i => i !== w2);
  await P[loser].waitForSelector('.sp-result', { timeout: 8000 });
  check(/Ты победил\(а\)!/.test(await P[w2].locator('.sp-result').textContent()) && /Победил\(а\)/.test(await P[loser].locator('.sp-result').textContent()), 'итог: победителю «Ты победил(а)!», остальным — кто победил');
  check(await wide(P[loser]), 'итог по ширине не вылезает');
  await shot(P[loser], 'oc_final');
  check(!(await P[loser].getByRole('button', { name: 'Сыграть ещё' }).count()) || loser === 0, 'у не-хозяина нет «Сыграть ещё»');
  await P[0].getByRole('button', { name: 'Сыграть ещё' }).click();
  check(await waitDb(() => R('status') === 'play' && R('game_no') === '2'), '«Сыграть ещё» — новая партия');
  await P[1 % N].waitForSelector('.oc-play', { timeout: 8000 });
  check(whole(), 'все 108 карт на месте');

  console.log(errors.length ? errors.slice(0, 20).join('\n') : 'ошибок на страницах нет');
  if (errors.length) fail.push('ошибки на страницах');
  await browser.close();
  console.log(fail.length ? 'ЕСТЬ ОШИБКИ: ' + fail.join('; ') : 'ВСЁ ХОРОШО');
  process.exit(fail.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
