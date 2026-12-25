// «Мафия»: N живых игроков (5–12) играют партию через сайт.   node mafia-players.js 5   (WIDTH=360 — узкий телефон)
// Вход: хозяин открывает комнату, второй — по коду, третий — по ссылке ?tab=mafia&room=КОД, остальные — из списка.
// Партия: вводная ночь (мафия видит команду) → день 1: все «Готов», голосование вничью → переголосование → выбыл мирный →
// ночь: мафия выбирает комиссара, доктор его лечит, комиссар проверяет мафию → «никто не выбыл», комиссар видит «мафия» →
// дальше днём голосуем мафию, ночью мафия выбирает мирного (доктор лечит другого) — пока не победят мирные. Один игрок закрывает
// сайт и возвращается. Проверки: ночь у всех одинаковая (тот же заголовок и столько же кнопок), чужих ролей на экране нет
// (у выбывших — только роли выбывших), итог и роли в конце, «Сыграть ещё», «Правила» закрываются «Назад», ошибок нет.
// Сроки не ждём — переводим их в базе. Нужно: база с ../../supabase/mafia/01_mafia.sql и DB=… node server.js
const { execFileSync } = require('child_process');
const B = require('./browser');
const N = Math.max(5, Math.min(12, parseInt(process.argv[2], 10) || 5));
const shot = B.shooter(__dirname + '/shots');
const q = (sql) => execFileSync('psql', ['-h', '/tmp', '-p', '5433', '-U', 'postgres', '-d', process.env.DB || 'md', '-qAt', '-c', sql]).toString().trim();
q(`insert into public.profiles (id, display_name, color) select md5('sp-local-' || k)::uuid, 'Игрок ' || k, '#7FB3D5' from generate_series(1, 12) k on conflict do nothing`);
q(`update public.mafia_rooms set status = 'cancelled', finished_at = now() where status in ('open', 'play')`);
q(`update public.app_settings set value = 'true' where key = 'mafia_enabled'; update public.app_settings set value = '100' where key = 'mafia_rooms_per_hour'`);
const ids = q(`select string_agg(id::text, ',' order by created_at, id) from (select id, created_at from public.profiles
  where not exists (select 1 from public.admins a where a.user_id = id) order by created_at, id limit ${N}) t`).split(',');
if (ids.length < N) throw new Error('в базе мало участников');
const fail = [];
const check = (ok, what) => { if (!ok) fail.push(what); console.log((ok ? 'ok  ' : 'FAIL') + ' ' + what); };
let room = 0;
const seatOf = (i) => +q(`select seat from public.mafia_players where room_id = ${room} and user_id = '${ids[i]}'`);
const roleOf = (i) => q(`select role from public.mafia_players where room_id = ${room} and user_id = '${ids[i]}'`);
const isAlive = (i) => q(`select alive from public.mafia_players where room_id = ${room} and user_id = '${ids[i]}'`) === 't';
const nameOfI = (i) => q(`select coalesce(display_name, 'Игрок') from public.profiles where id = '${ids[i]}'`);
const phase = () => q(`select status || ':' || coalesce(phase, '-') from public.mafia_rooms where id = ${room}`);
const expire = () => q(`update public.mafia_rooms set deadline = now() - interval '1 second' where id = ${room}`);
const byRole = (r) => ids.map((u, i) => i).filter(i => roleOf(i) === r);
const living = () => ids.map((u, i) => i).filter(i => isAlive(i));
const ROLEW = { citizen: 'мирный', mafia: 'мафия', commissar: 'комиссар', doctor: 'доктор' };

(async () => {
  const browser = await B.launch(), errors = [];
  const P = [];
  for (let i = 0; i < N; i++) P.push(await B.phone(browser, ids[i], errors, { tag: 'игрок' + (i + 1) }));
  for (let i = 0; i < N; i++) if (i !== 2) await B.openMafia(P[i]);
  await P[0].getByRole('button', { name: 'Новая комната' }).click();
  await P[0].locator('.sp-step-btn[aria-label="Обсуждение днём: меньше"]').click();   // 2 минуты
  await P[0].getByRole('button', { name: /^Открыть комнату/ }).click();
  await P[0].waitForSelector('.sp-code-big');
  const code = (await P[0].locator('.sp-code-big').textContent()).trim();
  room = +q(`select id from public.mafia_rooms where code = '${code}'`);
  check(/^[A-Z0-9]{6}$/.test(code) && room > 0 && q(`select day_min from public.mafia_rooms where id = ${room}`) === '2', 'комната открыта, код ' + code + ', день 2 мин');
  await P[1].locator('#mf-code').fill(code.toLowerCase());
  await P[1].getByRole('button', { name: 'Войти по коду' }).click();
  await P[1].waitForSelector('.sp-lobby');
  await P[2].goto('http://localhost:8099/?tab=mafia&room=' + code);
  await P[2].waitForSelector('.sp-lobby', { timeout: 15000 });
  for (let i = 3; i < N; i++) {
    await P[i].waitForSelector('.duel-row button:has-text("Войти")', { timeout: 25000 });
    await P[i].locator('.duel-row button:has-text("Войти")').first().click();
    await P[i].waitForSelector('.sp-lobby');
  }
  await B.sleep(1500);
  check(await P[0].locator('.sp-lobby .dk-seat').count() === N, 'в лобби ' + N + ' игроков');
  check(!(await P[1].getByRole('button', { name: 'Начать' }).count()), 'у не-хозяина нет «Начать»');
  check(new RegExp('Мафии будет: ' + Math.floor(N / 3)).test(await P[1].locator('.sp-lobby').textContent()), 'в лобби сказано, сколько будет мафии');
  await shot(P[0], 'mf_lobby');
  await P[0].getByRole('button', { name: 'Начать' }).click();
  for (const p of P) await p.waitForSelector('.mf-night', { timeout: 25000 });

  // вводная ночь: роли на карточках = в базе; мафия видит команду, остальные — нет
  const mafia = byRole('mafia');
  check(mafia.length === Math.floor(N / 3) && byRole('commissar').length === 1 && byRole('doctor').length === 1, 'роли: мафии ' + mafia.length + ', комиссар и доктор');
  let cardsOk = true;
  for (let i = 0; i < N; i++) {
    const p = P[i];
    await p.locator('.mf-card').click();
    await p.waitForSelector('.mf-card.open');
    const t = await p.locator('.mf-card').textContent();
    const want = { citizen: 'Мирный житель', mafia: 'Мафия', commissar: 'Комиссар', doctor: 'Доктор' }[roleOf(i)];
    const team = /Твоя команда/.test(t);
    if (t.indexOf(want) < 0 || team !== (roleOf(i) === 'mafia')) { cardsOk = false; console.log('карточка игрока ' + (i + 1) + ': ' + t); }
    if (roleOf(i) === 'mafia' && mafia.length > 1) { const mate = mafia.find(j => j !== i); if (t.indexOf(nameOfI(mate)) < 0) { cardsOk = false; console.log('нет напарника: ' + t); } }
    if (i === mafia[0]) await shot(p, 'mf_intro_mafia');
    await p.locator('.mf-card').click();
  }
  check(cardsOk, 'карточки ролей верные, команду мафии видит только мафия');
  // «Правила» в игре закрываются «Назад»
  await P[1].getByRole('button', { name: 'Правила' }).first().click();
  await P[1].waitForSelector('.sp-rules-sheet');
  await P[1].goBack(); await B.sleep(500);
  check(!(await P[1].locator('.sp-rules-sheet').count()) && await P[1].locator('.mf-night').count(), '«Правила» закрываются «Назад», игра на месте');

  // утро → день 1
  expire();
  for (const p of P) await p.waitForSelector('.mf-day', { timeout: 25000 });
  check(/Город проснулся/.test(await P[0].locator('.mf-day').textContent()), 'день 1: «Город проснулся»');
  await shot(P[0], 'mf_day');
  // один игрок закрывает сайт и возвращается
  const k = N - 1;
  await P[k].context().close();
  P[k] = await B.phone(browser, ids[k], errors, { tag: 'вернулся' });
  await B.openMafia(P[k]);
  await P[k].waitForSelector('.duel-row button:has-text("Вернуться")', { timeout: 20000 });
  await P[k].locator('.duel-row button:has-text("Вернуться")').click();
  await P[k].waitForSelector('.mf-day', { timeout: 20000 });
  check(true, 'игрок закрыл сайт и вернулся в партию');

  async function allReady() {
    for (const i of living()) { const b = P[i].getByRole('button', { name: 'Готов(а) к голосованию' }); if (await b.count()) await b.click(); }
    for (const p of P) await p.waitForSelector('.mf-vote', { timeout: 25000 });
  }
  async function vote(i, target) {   // target — индекс игрока или -1
    const p = P[i];
    await p.waitForSelector('.mf-vote .sp-seatbtn, .mf-vote :text("Твой голос")', { timeout: 20000 });
    if (target === -1) await p.getByRole('button', { name: 'Воздержаться' }).click();
    else { await p.locator('.mf-vote .sp-seatbtn', { hasText: nameOfI(target) }).first().click(); await p.locator('.mf-vote .btn.primary').click(); }
    await p.waitForSelector('.mf-vote :text("Твой голос"), .mf-verdict, .mf-final, .mf-vote :text("Переголосование")', { timeout: 20000 });
  }

  // день 1: голосуем вничью между двумя мирными → переголосование → выбывает мирный c1
  await allReady();
  const cit = byRole('citizen');
  const c1 = cit[0], c2 = cit[1];
  const voters = living();
  for (let n = 0; n < voters.length; n++) {
    const i = voters[n];
    let t = n % 2 === 0 ? c1 : c2;
    if (t === i) t = -1;
    await vote(i, t);
    if (n === 0) await shot(P[i], 'mf_vote');
  }
  // если голоса не разошлись вничью — голосование уже окончено; проверим
  let ph = phase();
  if (ph === 'play:revote') {
    for (const p of P) await p.waitForSelector('text=Переголосование', { timeout: 20000 });
    check(/Как голосовали в первый раз/.test(await P[0].locator('.mf-vote').textContent()), 'ничья → переголосование, первые голоса видны всем');
    await shot(P[0], 'mf_revote');
    for (const i of living()) await vote(i, i === c1 ? c2 : c1);
  } else console.log('(ничьей не вышло: ' + ph + ')');
  for (const p of P) await p.waitForSelector('.mf-verdict', { timeout: 25000 });
  const vt = await P[0].locator('.mf-verdict').textContent();
  const out1 = ids.map((u, i) => i).find(i => !isAlive(i));
  check(/покидает город/.test(vt) && /Кто за кого/.test(vt) && out1 != null && vt.indexOf(nameOfI(out1)) >= 0, 'итог голосования открыт, выбыл(а) ' + (out1 != null ? nameOfI(out1) : '—'));
  await shot(P[0], 'mf_verdict');
  // выбывший видит роли только выбывших; у живых на экране чужих ролей нет
  const roleWords = async (p) => (await p.locator('.mf-seats .dk-seat-tag').allTextContents()).join(' | ').match(/мирный|мафия|комиссар|доктор/g) || [];
  check((await roleWords(P[out1])).length === 0 && (await roleWords(P[living()[0]])).length === 1, 'на экранах видна только роль выбывшего');

  // ночь 1: мафия выбирает комиссара, доктор лечит комиссара, комиссар проверяет мафию, мирные — «пустышка»
  expire();
  for (const p of P) await p.waitForSelector('.mf-night', { timeout: 25000 });
  const com = byRole('commissar')[0], doc = byRole('doctor')[0];
  // одинаковый вид у всех живых: заголовок и число кнопок
  const looks = [];
  for (const i of living()) looks.push((await P[i].locator('.mf-phase-title').textContent()) + '/' + (await P[i].locator('.mf-night .sp-seatbtn').count()));
  check(new Set(looks).size === 1, 'ночью у всех живых одинаковый экран: ' + looks[0]);
  const pickBtn = async (i, t) => { await P[i].locator('.mf-night .sp-seatbtn', { hasText: nameOfI(t) }).first().click(); await B.sleep(300); };
  for (const i of byRole('mafia')) await pickBtn(i, com);
  await pickBtn(doc, com);
  await pickBtn(com, mafia[0]);
  for (const i of living()) if (roleOf(i) === 'citizen') await pickBtn(i, mafia[0]);
  if (mafia.length > 1) {
    await B.sleep(1500);
    check(/Отметки команды/.test(await P[mafia[1]].locator('.mf-night').textContent()), 'мафия видит отметки команды');
    await shot(P[mafia[1]], 'mf_night_mafia');
  }
  await shot(P[cit[2] != null && isAlive(cit[2]) ? cit[2] : com], 'mf_night_town');
  const verBefore = q(`select version from public.mafia_rooms where id = ${room}`);
  check(phase() === 'play:night', 'все выбрали, а ночь идёт до конца срока (версия ' + verBefore + ')');
  expire();
  for (const p of P) await p.waitForSelector('.mf-day', { timeout: 25000 });
  check(/никто не выбыл/.test(await P[0].locator('.mf-day').textContent()) && isAlive(com), 'доктор спас: «этой ночью никто не выбыл»');
  await P[com].locator('.mf-card').click();
  check(new RegExp(nameOfI(mafia[0]) + ' — мафия').test(await P[com].locator('.mf-card').textContent()), 'комиссар видит результат проверки');
  await shot(P[com], 'mf_commissar');
  await P[com].locator('.mf-card').click();

  // дальше: днём выгоняем мафию, ночью мафия выбирает мирного (доктор лечит себя или другого)
  let guard = 0;
  while (phase().startsWith('play') && guard++ < 10) {
    const ph2 = phase();
    if (ph2 === 'play:day') {
      await allReady();
      const target = byRole('mafia').find(i => isAlive(i));
      for (const i of living()) await vote(i, i === target ? -1 : target);
      await B.sleep(1500);
      if (phase() === 'play:verdict') { expire(); for (const i of living()) await P[i].waitForSelector('.mf-night', { timeout: 25000 }); }
    } else if (ph2 === 'play:night') {
      const victim = living().find(i => roleOf(i) === 'citizen' || roleOf(i) === 'commissar');
      for (const i of living().filter(i => roleOf(i) === 'mafia')) await pickBtn(i, victim);
      const d = living().find(i => roleOf(i) === 'doctor');
      if (d != null) { const ht = living().find(i => i !== victim && i !== +q(`select coalesce(last_heal, -9) from public.mafia_players where room_id = ${room} and role = 'doctor'`)); try { await pickBtn(d, ht); } catch (e) { /* лечить некого */ } }
      expire();
      await B.sleep(2500);
    } else { expire(); await B.sleep(2000); }
  }
  for (const p of P) await p.waitForSelector('.mf-final', { timeout: 25000 });
  const fin = await P[0].locator('.mf-final').textContent();
  check(/Победили мирные жители/.test(fin) && q(`select winner from public.mafia_rooms where id = ${room}`) === 'town', 'итог: победили мирные');
  // в конце все роли видны всем и совпадают с базой
  const tags = await P[1].locator('.mf-final .mf-role-tag').allTextContents();
  const want = ids.map((u, i) => i).sort((a, b) => seatOf(a) - seatOf(b)).map(i => ROLEW[roleOf(i)]);
  check(JSON.stringify(tags) === JSON.stringify(want), 'в конце все роли видны: ' + tags.join(', '));
  await shot(P[0], 'mf_final');
  // «Сыграть ещё»
  await P[0].getByRole('button', { name: 'Сыграть ещё' }).click();
  for (const p of P) await p.waitForSelector('.mf-night', { timeout: 25000 });
  check(q(`select game_no || ' ' || phase from public.mafia_rooms where id = ${room}`) === '2 intro', '«Сыграть ещё»: новая партия с теми же игроками');
  console.log(errors.length ? errors.slice(0, 20).join('\n') : 'ошибок на страницах нет');
  if (errors.length) fail.push('ошибки на страницах');
  await browser.close();
  console.log(fail.length ? 'ПРОВАЛ: ' + fail.join('; ') : 'ВСЁ ХОРОШО');
  process.exit(fail.length ? 1 : 0);
})().catch(e => { console.error('СБОЙ', e); process.exit(1); });
