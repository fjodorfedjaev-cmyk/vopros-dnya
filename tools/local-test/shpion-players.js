// «Шпион»: N живых игроков (3–10) играют партию из 3 раундов через сайт.   node shpion-players.js 4   (WIDTH=360 — узкий телефон)
// Вход: хозяин открывает комнату, второй — по коду, третий — по ссылке ?tab=shpion&room=КОД, остальные — из списка.
// Раунд 1 — успешное обвинение шпиона; раунд 2 — шпион раскрывается и называет место (один игрок отключается и возвращается);
// раунд 3 — время вышло, все выбирают шпиона. Проверка: карточки (шпион не знает места), очередь вопросов, очки в базе = на экране,
// «Правила» закрываются «Назад», ошибок на страницах нет.
// Нужно: база с ../../supabase/shpion/01_shpion.sql и DB=… node server.js
const { execFileSync } = require('child_process');
const B = require('./browser');
const N = Math.max(3, Math.min(10, parseInt(process.argv[2], 10) || 4));
const shot = B.shooter(__dirname + '/shots');
const q = (sql) => execFileSync('psql', ['-h', '/tmp', '-p', '5433', '-U', 'postgres', '-d', process.env.DB || 'md', '-qAt', '-c', sql]).toString().trim();
// игроков не хватает — добавить тестовых участников (только в локальной базе)
q(`insert into public.profiles (id, display_name, color) select md5('sp-local-' || k)::uuid, 'Игрок ' || k, '#7FB3D5' from generate_series(1, 10) k on conflict do nothing`);
q(`update public.shpion_rooms set status = 'cancelled', finished_at = now() where status in ('open', 'play')`);
q(`update public.app_settings set value = 'true' where key = 'shpion_enabled'; update public.app_settings set value = '100' where key = 'shpion_rooms_per_hour'`);
const ids = q(`select string_agg(id::text, ',' order by created_at, id) from (select id, created_at from public.profiles
  where not exists (select 1 from public.admins a where a.user_id = id) order by created_at, id limit ${N}) t`).split(',');
const seatOf = (room, uid) => +q(`select seat from public.shpion_players where room_id = ${room} and user_id = '${uid}'`);
const spySeats = (room) => q(`select string_agg(seat::text, ',' order by seat) from public.shpion_players where room_id = ${room} and spy and left_at is null`).split(',').map(Number);
const fail = [];
const check = (ok, what) => { if (!ok) fail.push(what); console.log((ok ? 'ok  ' : 'FAIL') + ' ' + what); };

(async () => {
  const browser = await B.launch(), errors = [];
  const P = [];
  for (let i = 0; i < N; i++) P.push(await B.phone(browser, ids[i], errors, { tag: 'игрок' + (i + 1) }));
  for (let i = 0; i < N; i++) if (i !== 2) await B.openShpion(P[i]);
  // хозяин открывает комнату
  await P[0].getByRole('button', { name: 'Новая комната' }).click();
  await P[0].getByRole('button', { name: /^Открыть комнату/ }).click();
  await P[0].waitForSelector('.sp-code-big');
  const code = (await P[0].locator('.sp-code-big').textContent()).trim();
  const room = +q(`select id from public.shpion_rooms where code = '${code}'`);
  check(/^[A-Z0-9]{6}$/.test(code) && room > 0, 'комната открыта, код ' + code);
  // второй — по коду
  await P[1].locator('#sp-code').fill(code.toLowerCase());
  await P[1].getByRole('button', { name: 'Войти по коду' }).click();
  await P[1].waitForSelector('.sp-lobby');
  // третий — по ссылке
  await P[2].goto('http://localhost:8099/?tab=shpion&room=' + code);
  await P[2].waitForSelector('.sp-lobby', { timeout: 15000 });
  // остальные — из списка
  for (let i = 3; i < N; i++) {
    await P[i].waitForSelector('.duel-row button:has-text("Войти")', { timeout: 25000 });
    await P[i].locator('.duel-row button:has-text("Войти")').first().click();
    await P[i].waitForSelector('.sp-lobby');
  }
  await B.sleep(1500);
  check(await P[0].locator('.sp-lobby .dk-seat').count() === N, 'в лобби ' + N + ' игроков');
  check(!(await P[1].getByRole('button', { name: 'Начать' }).count()), 'у не-хозяина нет «Начать»');
  await P[0].locator('.sp-step-btn[aria-label="Раунды: больше"]').click();      // 4 раунда
  await B.sleep(600);
  await P[0].locator('.sp-step-btn[aria-label="Раунды: меньше"]').click();      // снова 3
  await B.sleep(1500);
  check(/3 раунда/.test(await P[1].locator('.sp-lobby').textContent()), 'настройки хозяина видны остальным');
  await shot(P[0], 'sp_lobby');
  await P[0].getByRole('button', { name: 'Начать' }).click();
  for (const p of P) await p.waitForSelector('.sp-card', { timeout: 25000 });

  // карточки: шпион(ы) видят только «Ты шпион», остальные — одно место
  async function cards() {
    const out = [];
    for (const p of P) {
      if (!(await p.locator('.sp-card.open').count())) await p.locator('.sp-card').click();
      await p.waitForSelector('.sp-card.open');
      out.push((await p.locator('.sp-card').textContent()).trim());
      await p.locator('.sp-card').click();   // закрыть обратно
    }
    return out;
  }
  const spiesNeed = N >= 9 ? 2 : 1;
  async function checkCards(r) {
    const cs = await cards();
    const spyCards = cs.filter(t => /Ты шпион/.test(t));
    const place = q(`select l.name from public.shpion_rooms g join public.shpion_places l on l.id = g.place_id where g.id = ${room}`);
    const town = cs.filter(t => !/Ты шпион/.test(t));
    check(spyCards.length === spiesNeed && spyCards.every(t => t.indexOf(place) < 0) && town.every(t => t.indexOf(place) >= 0),
      'раунд ' + r + ': шпионов ' + spyCards.length + ', место «' + place + '» видят только не-шпионы');
  }
  await checkCards(1);
  await shot(P[0], 'sp_round');
  if (process.env.WIDTH) { await P[0].locator('.sp-card').click(); await shot(P[0], 'sp_card_open'); await P[0].locator('.sp-card').click(); }

  // «Правила» в игре: окно, закрывается кнопкой «Назад»
  await P[1].getByRole('button', { name: 'Правила' }).first().click();
  await P[1].waitForSelector('.sp-rules-sheet');
  await shot(P[1], 'sp_rules');
  await P[1].goBack(); await B.sleep(500);
  check(!(await P[1].locator('.sp-rules-sheet').count()) && await P[1].locator('.sp-card').count(), '«Правила» закрываются «Назад», игра на месте');

  // очередь вопросов
  const askerSeat = +q(`select asker from public.shpion_rooms where id = ${room}`);
  const pAsker = P[ids.indexOf(q(`select user_id from public.shpion_players where room_id = ${room} and seat = ${askerSeat}`))];
  await pAsker.waitForSelector('text=Твоя очередь спрашивать');
  await pAsker.locator('.sp-ask .sp-seatbtn:not([disabled])').first().click();
  await B.sleep(1500);
  const asker2 = +q(`select asker from public.shpion_rooms where id = ${room}`);
  check(asker2 !== askerSeat && +q(`select asked_by from public.shpion_rooms where id = ${room}`) === askerSeat, 'очередь вопросов перешла');
  const pAsker2 = P[ids.indexOf(q(`select user_id from public.shpion_players where room_id = ${room} and seat = ${asker2}`))];
  await pAsker2.waitForSelector('text=Твоя очередь спрашивать');
  const dis = await pAsker2.locator('.sp-ask .sp-seatbtn[disabled]').textContent({ timeout: 5000 }).catch(async () => 'НЕТ: ' + (await pAsker2.locator('.sp-ask').textContent()) + ' / ' + q(`select asker || ' ' || asked_by from public.shpion_rooms where id = ${room}`));
  console.log('выключена: ' + dis);
  check(/спросил\(а\) тебя/.test(dis), 'спросившего спросить нельзя');

  // Раунд 1: обвинение шпиона — все «да»
  let spies = spySeats(room);
  const townIdx = () => P.map((p, i) => i).filter(i => spies.indexOf(seatOf(room, ids[i])) < 0);
  let acc = P[townIdx()[0]];
  const spyName = q(`select coalesce(p.display_name, 'Игрок') from public.shpion_players x join public.profiles p on p.id = x.user_id where x.room_id = ${room} and x.seat = ${spies[0]}`);
  await acc.getByRole('button', { name: 'Обвинить…' }).click();
  await acc.locator('.sp-acts .sp-seatbtn', { hasText: spyName }).click();
  for (const p of P) await p.waitForSelector('.sp-accuse', { timeout: 20000 });
  await shot(P[townIdx()[1]], 'sp_accuse');
  for (const p of P) { const b = p.getByRole('button', { name: 'Да, шпион' }); if (await b.count()) await b.click(); }
  for (const p of P) await p.waitForSelector('.sp-result', { timeout: 25000 });
  await B.sleep(800);
  let t = await P[0].locator('.sp-result .duel-title').textContent();
  check(spiesNeed === 1 ? /Шпион пойман/.test(t) : /шпион пойман/.test(t), 'раунд 1: «' + t + '»');
  await shot(acc, 'sp_result');

  // Раунд 2: хозяин — «Следующий раунд»; один игрок отключается и возвращается; шпион называет место
  await P[0].getByRole('button', { name: 'Следующий раунд' }).click();
  for (const p of P) await p.waitForSelector('.sp-card', { timeout: 25000 });
  await checkCards(2);
  const k = N - 1;
  await P[k].context().close();
  P[k] = await B.phone(browser, ids[k], errors, { tag: 'вернулся' });
  await B.openShpion(P[k]);
  await P[k].waitForSelector('.duel-row button:has-text("Вернуться")', { timeout: 20000 });
  await P[k].locator('.duel-row button:has-text("Вернуться")').click();
  await P[k].waitForSelector('.sp-card', { timeout: 20000 });
  check(true, 'игрок закрыл сайт и вернулся в партию');
  spies = spySeats(room);
  const pSpy = P[ids.indexOf(q(`select user_id from public.shpion_players where room_id = ${room} and seat = ${spies[0]}`))];
  const place2 = q(`select l.name from public.shpion_rooms g join public.shpion_places l on l.id = g.place_id where g.id = ${room}`);
  await pSpy.getByRole('button', { name: 'Я шпион — назвать место' }).click();
  await pSpy.getByRole('button', { name: 'Да, назвать место' }).click();
  for (const p of P) await p.waitForSelector('.sp-guess', { timeout: 20000 });
  await shot(pSpy, 'sp_guess');
  await pSpy.locator('.sp-places.pick button', { hasText: new RegExp('^' + place2 + '( ✓)?$') }).click();
  await pSpy.getByRole('button', { name: 'Назвать: ' + place2 }).click();
  if (spiesNeed === 2) {   // второй шпион тоже называет (наугад первое место)
    const p2 = P[ids.indexOf(q(`select user_id from public.shpion_players where room_id = ${room} and seat = ${spies[1]}`))];
    // первый угадал — раунд уже окончен, второму называть не нужно
    await p2.waitForSelector('.sp-result', { timeout: 20000 });
  }
  for (const p of P) await p.waitForSelector('.sp-result', { timeout: 25000 });
  await B.sleep(800);
  t = await P[0].locator('.sp-result .duel-title').textContent();
  check(/угадал/.test(t), 'раунд 2: «' + t + '»');

  // Раунд 3: время вышло — все выбирают шпиона
  await P[0].getByRole('button', { name: 'Следующий раунд' }).click();
  for (const p of P) await p.waitForSelector('.sp-card', { timeout: 25000 });
  spies = spySeats(room);
  q(`update public.shpion_rooms set deadline = now() - interval '1 second' where id = ${room}`);
  for (const p of P) await p.waitForSelector('.sp-vote', { timeout: 25000 });
  const spyName3 = q(`select coalesce(p.display_name, 'Игрок') from public.shpion_players x join public.profiles p on p.id = x.user_id where x.room_id = ${room} and x.seat = ${spies[0]}`);
  for (let i = 0; i < N; i++) {
    const p = P[i];
    const mySeat = seatOf(room, ids[i]);
    const target = mySeat === spies[0] ? p.locator('.sp-vote .sp-seatbtn').first() : p.locator('.sp-vote .sp-seatbtn', { hasText: spyName3 });
    await target.click();
    if (i === 0) await shot(p, 'sp_vote');
    await p.locator('.sp-vote .btn.primary').click();
    if (i < N - 1) await p.waitForSelector('text=Твой выбор', { timeout: 5000 }).catch(async () => { console.log('нет «Твой выбор» у игрока ' + (i + 1) + ', место ' + mySeat + ': ' + (await p.locator('.sp-vote').textContent())); });
  }
  for (const p of P) await p.waitForSelector('text=Итоги игры', { timeout: 25000 });
  await B.sleep(800);
  t = await P[0].locator('.sp-result .duel-title').textContent();
  check(spiesNeed === 1 ? /Шпион пойман общим/.test(t) : true, 'раунд 3: «' + t + '»');
  await shot(P[0], 'sp_final');
  // очки на экране = в базе
  const dbScores = q(`select string_agg(coalesce(p.display_name, 'Игрок') || '=' || x.score, ' ' order by x.score desc, x.seat) from public.shpion_players x join public.profiles p on p.id = x.user_id where x.room_id = ${room}`);
  const ui = await P[1].locator('.sp-scores').textContent();
  const dbNums = q(`select string_agg(score::text, ',' order by score desc) from public.shpion_players where room_id = ${room}`);
  const okScores = [...ui.matchAll(/(\d+) очк/g)].map(m => m[1]).join(',') === dbNums;
  if (!okScores) console.log('на экране: ' + ui);
  check(okScores && q(`select status || ' ' || end_reason from public.shpion_rooms where id = ${room}`) === 'finished done', 'итоги: ' + dbScores);
  console.log(errors.length ? errors.slice(0, 20).join('\n') : 'ошибок на страницах нет');
  if (errors.length) fail.push('ошибки на страницах');
  await browser.close();
  console.log(fail.length ? 'ПРОВАЛ: ' + fail.join('; ') : 'ВСЁ ХОРОШО');
  process.exit(fail.length ? 1 : 0);
})().catch(e => { console.error('СБОЙ', e); process.exit(1); });
