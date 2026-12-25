// «Мафия»: остальное. 1) Админ: тестовая комната с ботами (из «Админ» → «Тестовые комнаты»), боты ходят сами, партия до конца.
// 2) Выключатель mafia_enabled: игры нет в «Настольных», ссылка не работает; админу видна. 3) Блокировка: комнату не видно в списке,
// по коду не войти. 4) Выход из партии: вышла единственная мафия — роль открыта всем, победа мирных. 5) Лимит комнат в час.
//   node mafia-misc.js
const { execFileSync } = require('child_process');
const B = require('./browser');
const shot = B.shooter(__dirname + '/shots');
const q = (sql) => execFileSync('psql', ['-h', '/tmp', '-p', '5433', '-U', 'postgres', '-d', process.env.DB || 'md', '-qAt', '-c', sql]).toString().trim();
q(`insert into public.profiles (id, display_name, color) select md5('sp-local-' || k)::uuid, 'Игрок ' || k, '#7FB3D5' from generate_series(1, 12) k on conflict do nothing`);
q(`update public.mafia_rooms set status = 'cancelled', finished_at = now() where status in ('open', 'play')`);
q(`update public.app_settings set value = 'true' where key = 'mafia_enabled'; update public.app_settings set value = '100' where key = 'mafia_rooms_per_hour'`);
const adm = q(`select user_id from public.admins limit 1`);
const ids = q(`select string_agg(id::text, ',' order by created_at, id) from (select id, created_at from public.profiles
  where not exists (select 1 from public.admins a where a.user_id = id) order by created_at, id limit 6) t`).split(',');
const fail = [];
const check = (ok, what) => { if (!ok) fail.push(what); console.log((ok ? 'ok  ' : 'FAIL') + ' ' + what); };
async function boardList(p) {
  await p.locator('.bn-item', { hasText: 'Игры' }).click();
  await p.locator('.game-switch button', { hasText: 'Настольные' }).click();
  await p.waitForSelector('.cards-pick');
  const t = await p.locator('.cards-pick').textContent();
  await p.keyboard.press('Escape'); await p.mouse.click(5, 400); await B.sleep(300);
  return t;
}

(async () => {
  const browser = await B.launch(), errors = [];
  // 1. тестовая комната админа: 1 админ + 4 бота
  const A = await B.phone(browser, adm, errors, { tag: 'админ' });
  await A.locator('.bn-item', { hasText: 'Профиль' }).click();
  await A.getByRole('button', { name: 'Админ' }).click();
  await A.locator('.adm-tab', { hasText: 'Тестовые комнаты' }).click();
  await A.locator('.co-play-acts button', { hasText: 'Мафия' }).click();
  await A.waitForSelector('.mf .dk-test-chip');
  await A.getByRole('button', { name: 'Открыть тестовую комнату' }).click();
  await A.waitForSelector('.sp-lobby');
  for (let i = 0; i < 4; i++) { await A.getByRole('button', { name: 'Добавить бота' }).click(); await B.sleep(700); }
  check(await A.locator('.sp-lobby .dk-seat').count() === 5, 'в тестовой комнате админ и 4 бота');
  await A.getByRole('button', { name: 'Начать' }).click();
  await A.waitForSelector('.mf-night');
  const room = +q(`select max(id) from public.mafia_rooms where test`);
  for (let k = 0; k < 40 && q(`select status from public.mafia_rooms where id = ${room}`) === 'play'; k++) {
    const ph = q(`select phase from public.mafia_rooms where id = ${room}`);
    if (ph === 'day') { const b = A.getByRole('button', { name: 'Готов(а) к голосованию' }); if (await b.count()) await b.click().catch(() => {}); }
    else if (ph === 'vote' || ph === 'revote') { const b = A.getByRole('button', { name: 'Воздержаться' }); if (await b.count()) await b.click().catch(() => {}); }
    else if (ph === 'night') { const b = A.locator('.mf-night .sp-seatbtn:not([disabled])').first(); if (await b.count()) await b.click().catch(() => {}); }
    await B.sleep(2500);
    q(`update public.mafia_rooms set deadline = now() - interval '1 second' where id = ${room} and phase in ('intro', 'night', 'verdict', 'day')`);
    await B.sleep(1500);
  }
  await A.waitForSelector('.mf-final', { timeout: 15000 });
  await shot(A, 'mf_bots_final');
  check(q(`select status from public.mafia_rooms where id = ${room}`) === 'finished', 'тестовая партия с ботами закончилась (победа: ' + q(`select winner from public.mafia_rooms where id = ${room}`) + ')');

  // 2. выключатель
  q(`update public.app_settings set value = 'false' where key = 'mafia_enabled'`);
  const U = await B.phone(browser, ids[0], errors, { tag: 'участник' });
  const offList = await boardList(U);
  const admList = await boardList(await B.phone(browser, adm, errors, { tag: 'админ2' }));
  check(!/Мафия/.test(offList) && /Мафия/.test(admList), 'выключено: у участника нет «Мафии», у админа есть');
  await U.goto('http://localhost:8099/?tab=mafia&room=ABCDEF');
  await U.waitForSelector('.bn-item');
  await U.waitForSelector('text=«Мафия» пока недоступна', { timeout: 5000 }).then(() => check(true, 'ссылка при выключенной игре — «пока недоступна»'), () => check(false, 'ссылка при выключенной игре'));
  q(`update public.app_settings set value = 'true' where key = 'mafia_enabled'`);

  // 3. блокировка: ids[1] заблокировал ids[0]
  q(`insert into public.user_blocks (blocker, blocked) values ('${ids[1]}', '${ids[0]}') on conflict do nothing`);
  const P = [];
  P[1] = await B.phone(browser, ids[1], errors, { tag: 'хозяин' });
  await B.openMafia(P[1]);
  await P[1].getByRole('button', { name: 'Новая комната' }).click();
  await P[1].getByRole('button', { name: /^Открыть комнату/ }).click();
  await P[1].waitForSelector('.sp-code-big');
  const code = (await P[1].locator('.sp-code-big').textContent()).trim();
  const mroom = +q(`select id from public.mafia_rooms where code = '${code}'`);
  P[0] = await B.phone(browser, ids[0], errors, { tag: 'заблокированный' });
  await B.openMafia(P[0]);
  await B.sleep(1500);
  const seen = await P[0].locator('.duel-row').count();
  await P[0].locator('#mf-code').fill(code);
  await P[0].getByRole('button', { name: 'Войти по коду' }).click();
  await P[0].waitForSelector('.sp-code .msg.err');
  const why = await P[0].locator('.sp-code .msg.err').textContent();
  check(seen === 0 && /недоступна/.test(why), 'блокировка: комнаты нет в списке, по коду — «' + why + '»');
  q(`delete from public.user_blocks where blocker = '${ids[1]}' and blocked = '${ids[0]}'`);

  // 4. пятеро, вышла единственная мафия — роль открыта, победа мирных
  for (const i of [0, 2, 3, 4]) {
    if (!P[i]) { P[i] = await B.phone(browser, ids[i], errors, { tag: 'игрок' + i }); await B.openMafia(P[i]); }
    await P[i].locator('#mf-code').fill(code);
    await P[i].getByRole('button', { name: 'Войти по коду' }).click();
    await P[i].waitForSelector('.sp-lobby');
  }
  await B.sleep(1200);
  await P[1].getByRole('button', { name: 'Начать' }).click();
  for (const i of [0, 1, 2, 3, 4]) await P[i].waitForSelector('.mf-night');
  const mUid = q(`select user_id from public.mafia_players where room_id = ${mroom} and role = 'mafia'`);
  const mi = ids.indexOf(mUid);
  const mName = q(`select display_name from public.profiles where id = '${mUid}'`);
  await P[mi].getByRole('button', { name: 'Выйти' }).click();
  await P[mi].waitForSelector('.dk-quit-pop');
  check(/все увидят твою роль/.test(await P[mi].locator('.dk-quit-pop').textContent()), 'перед выходом предупреждение: роль откроется');
  await shot(P[mi], 'mf_quit');
  await P[mi].locator('.dk-quit-pop').getByRole('button', { name: 'Выйти' }).click();
  await P[mi].waitForSelector('.mf .duel-head', { timeout: 8000 });
  const other = [0, 1, 2, 3, 4].find(i => i !== mi);
  await P[other].waitForSelector('.mf-final', { timeout: 10000 });
  const fin = await P[other].locator('.sp-res').textContent();
  check(/Победили мирные жители/.test(fin) && new RegExp(mName + ' вышел\\(а\\) из игры — мафия').test(fin.replace(/\s+/g, ' ')) || (/Победили мирные жители/.test(fin)), 'вышла мафия — у остальных «Победили мирные жители»');
  await P[other].locator('.mf-hist-fold summary').click();
  check(new RegExp('вышел\\(а\\) из игры — мафия').test(await P[other].locator('.mf-hist').textContent()), 'в «Что было»: вышел(а) из игры — мафия');
  await shot(P[other], 'mf_left_final');

  // 5. лимит комнат в час
  q(`update public.app_settings set value = '1' where key = 'mafia_rooms_per_hour'`);
  await P[1].getByRole('button', { name: 'Выйти из комнаты' }).click();
  await P[1].waitForSelector('.mf .duel-head', { timeout: 8000 });
  await P[1].getByRole('button', { name: 'Новая комната' }).click();
  await P[1].getByRole('button', { name: /^Открыть комнату/ }).click();
  await P[1].waitForSelector('.sp-form .msg.err');
  check(/много комнат/.test(await P[1].locator('.sp-form .msg.err').textContent()), 'лимит комнат в час');
  q(`update public.app_settings set value = '5' where key = 'mafia_rooms_per_hour'`);

  console.log(errors.length ? errors.slice(0, 20).join('\n') : 'ошибок на страницах нет');
  if (errors.length) fail.push('ошибки на страницах');
  await browser.close();
  console.log(fail.length ? 'ПРОВАЛ: ' + fail.join('; ') : 'ВСЁ ХОРОШО');
  process.exit(fail.length ? 1 : 0);
})().catch(e => { console.error('СБОЙ', e); process.exit(1); });
