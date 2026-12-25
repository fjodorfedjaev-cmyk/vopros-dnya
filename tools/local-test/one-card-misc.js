// «Одна карта»: остальное. 1) Админ: тестовая комната с ботами (из «Админ» → «Тестовые комнаты»), админ ходит через сайт,
// боты сами (и ловят, если админ забыл «Одна карта!»), партия до конца. 2) Выключатель one_card_enabled: игры нет в «Настольных»
// и в «Позвать в игру», ссылка не работает; админу видна. 3) Блокировка: комнату не видно в списке, по коду не войти.
// 4) Вдвоём: один вышел — второй победил без очков. 5) Лимит комнат в час.   node one-card-misc.js
const { execFileSync } = require('child_process');
const B = require('./browser');
const shot = B.shooter(__dirname + '/shots');
const q = (sql) => execFileSync('psql', ['-h', '/tmp', '-p', '5433', '-U', 'postgres', '-d', process.env.DB || 'oc', '-qAt', '-c', sql]).toString().trim();
q(`insert into public.profiles (id, display_name, color) select md5('sp-local-' || k)::uuid, 'Игрок ' || k, '#7FB3D5' from generate_series(1, 12) k on conflict do nothing`);
q(`update public.one_card_rooms set status = 'cancelled', finished_at = now() where status in ('open', 'play')`);
q(`update public.app_settings set value = 'true' where key = 'one_card_enabled'; update public.app_settings set value = '100' where key = 'one_card_rooms_per_hour'`);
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
  // 1. тестовая комната админа: админ + 3 бота
  const A = await B.phone(browser, adm, errors, { tag: 'админ' });
  await A.locator('.bn-item', { hasText: 'Профиль' }).click();
  await A.getByRole('button', { name: 'Админ' }).click();
  await A.locator('.adm-tab', { hasText: 'Тестовые комнаты' }).click();
  await A.locator('.co-play-acts button', { hasText: 'Одна карта' }).click();
  await A.waitForSelector('.oc .dk-test-chip');
  await A.getByRole('button', { name: 'Открыть тестовую комнату' }).click();
  await A.waitForSelector('.sp-lobby');
  for (let i = 0; i < 3; i++) { await A.getByRole('button', { name: 'Добавить бота' }).click(); await B.sleep(700); }
  check(await A.locator('.sp-lobby .dk-seat').count() === 4, 'в тестовой комнате админ и 3 бота');
  await A.getByRole('button', { name: 'Начать' }).click();
  await A.waitForSelector('.oc-play');
  const room = +q(`select id from public.one_card_rooms where test order by id desc limit 1`);
  const R = (c) => q(`select ${c} from public.one_card_rooms where id = ${room}`);
  const aSeat = q(`select seat from public.one_card_players where room_id = ${room} and user_id = '${adm}'`);
  // руки покороче, чтобы партия кончилась быстро
  q(`update public.one_card_rooms g set deck = g.deck || coalesce((select array_agg(c) from public.one_card_players x, unnest(x.hand[4:]) c where x.room_id = ${room}), '{}') where id = ${room};
     update public.one_card_players set hand = hand[1:3] where room_id = ${room}`);
  let moves = 0, botMoves = 0, lastTurn = null, forgot = false;
  for (let k = 0; k < 300 && R('status') === 'play'; k++) {
    if (R('phase') === 'pause') { await A.getByRole('button', { name: 'Следующий раунд' }).click().catch(() => {}); await B.sleep(800); continue; }
    const turn = R('turn');
    if (turn !== lastTurn && lastTurn != null && lastTurn !== aSeat) botMoves++;
    lastTurn = turn;
    if (turn === aSeat && await A.locator('.oc-turn.mine').count()) {
      const v0 = R('version');
      if (await A.locator('.oc-act button:has-text("Проверить «+4»")').count()) await A.locator('.oc-act button', { hasText: 'Проверить «+4»' }).click();
      else if (await A.locator('.oc-act .oc-colbtn').count()) await A.locator('.oc-act .oc-colbtn').first().click();
      else if (await A.locator('.oc-act button:has-text("Сыграть её")').count()) {
        await A.locator('.oc-act button:has-text("Сыграть её")').click(); await B.sleep(200);
        if (await A.locator('.oc-act .oc-colbtn').count()) await A.locator('.oc-act .oc-colbtn').first().click();
      } else if (await A.locator('.oc-hand button.oc-c.ok').count()) {
        if (await A.locator('.oc-say').count()) { if (!forgot) forgot = true; else { await A.locator('.oc-say').click().catch(() => {}); await B.sleep(300); } }
        await A.locator('.oc-hand button.oc-c.ok').first().click();
        await A.locator('.oc-act button', { hasText: /^Сыграть: / }).click();
        await B.sleep(200);
        if (await A.locator('.oc-act .oc-colbtn').count()) await A.locator('.oc-act .oc-colbtn').first().click();
      } else await A.locator('.oc-act button', { hasText: 'Взять карту' }).click();
      moves++;
      for (let t = 0; t < 30 && R('version') === v0; t++) await B.sleep(200);
    }
    await B.sleep(700);
  }
  await A.waitForSelector('.sp-result', { timeout: 15000 });
  await shot(A, 'oc_bots_final');
  check(R('status') === 'finished' && moves > 0 && botMoves > 0, 'тестовая партия с ботами закончилась (ходов админа ' + moves + ', ботов ' + botMoves + ')');
  console.log('     поймали ботами: ' + q(`select count(*) from public.one_card_rooms g, jsonb_array_elements(g.log) e where g.id = ${room} and e ->> 'kind' = 'catch'`));

  // 2. выключатель
  q(`update public.app_settings set value = 'false' where key = 'one_card_enabled'`);
  const U = await B.phone(browser, ids[0], errors, { tag: 'участник' });
  const offList = await boardList(U);
  const admList = await boardList(await B.phone(browser, adm, errors, { tag: 'админ2' }));
  check(!/Одна карта/.test(offList) && /Одна карта/.test(admList), 'выключено: у участника нет «Одной карты», у админа есть');
  await U.goto('http://localhost:8099/?tab=one_card&room=ABCDEF');
  await U.waitForSelector('.bn-item');
  await U.waitForSelector('text=«Одна карта» пока недоступна', { timeout: 5000 }).then(() => check(true, 'ссылка при выключенной игре — «пока недоступна»'), () => check(false, 'ссылка при выключенной игре'));
  q(`update public.app_settings set value = 'true' where key = 'one_card_enabled'`);
  const U2 = await B.phone(browser, ids[0], errors, { tag: 'участник2' });
  check(/Одна карта/.test(await boardList(U2)), 'включено: у участника «Одна карта» есть');

  // 3. блокировка: ids[1] заблокировал ids[0]
  q(`insert into public.user_blocks (blocker, blocked) values ('${ids[1]}', '${ids[0]}') on conflict do nothing`);
  const P = [];
  P[1] = await B.phone(browser, ids[1], errors, { tag: 'хозяин' });
  await B.openOneCard(P[1]);
  await P[1].getByRole('button', { name: 'Новая комната' }).click();
  await P[1].getByRole('button', { name: /^Открыть комнату/ }).click();
  await P[1].waitForSelector('.sp-code-big');
  const code = (await P[1].locator('.sp-code-big').textContent()).trim();
  const r2 = +q(`select id from public.one_card_rooms where code = '${code}'`);
  P[0] = await B.phone(browser, ids[0], errors, { tag: 'заблокированный' });
  await B.openOneCard(P[0]);
  await B.sleep(1500);
  const seen = await P[0].locator('.duel-row').count();
  await P[0].locator('#oc-code').fill(code);
  await P[0].getByRole('button', { name: 'Войти по коду' }).click();
  await P[0].waitForSelector('.sp-code .msg.err');
  const why = await P[0].locator('.sp-code .msg.err').textContent();
  check(seen === 0 && /недоступна/.test(why), 'блокировка: комнаты нет в списке, по коду — «' + why + '»');
  q(`delete from public.user_blocks where blocker = '${ids[1]}' and blocked = '${ids[0]}'`);

  // 4. вдвоём: второй вышел — первый победил без очков
  P[2] = await B.phone(browser, ids[2], errors, { tag: 'второй' });
  await B.openOneCard(P[2]);
  await P[2].locator('#oc-code').fill(code);
  await P[2].getByRole('button', { name: 'Войти по коду' }).click();
  await P[2].waitForSelector('.sp-lobby');
  await B.sleep(1200);
  await P[1].getByRole('button', { name: 'Начать' }).click();
  await P[2].waitForSelector('.oc-play');
  await P[2].getByRole('button', { name: 'Выйти' }).click();
  await P[2].waitForSelector('.dk-quit-pop');
  check(/карты уйдут в колоду/.test(await P[2].locator('.dk-quit-pop').textContent()), 'перед выходом предупреждение');
  await P[2].locator('.dk-quit-pop').getByRole('button', { name: 'Выйти' }).click();
  await P[2].waitForSelector('.oc .duel-head', { timeout: 8000 });
  await P[1].waitForSelector('.sp-result', { timeout: 10000 });
  const fin = await P[1].locator('.sp-res').textContent();
  check(/Ты победил\(а\)!/.test(fin) && /победа без очков/.test(fin) && q(`select end_reason from public.one_card_rooms where id = ${r2}`) === 'alone', 'один остался — «Ты победил(а)!», без очков');
  await shot(P[1], 'oc_alone');

  // 5. лимит комнат в час
  q(`update public.app_settings set value = '1' where key = 'one_card_rooms_per_hour'`);
  await P[1].getByRole('button', { name: 'Выйти из комнаты' }).click();
  await P[1].waitForSelector('.oc .duel-head', { timeout: 8000 });
  await P[1].getByRole('button', { name: 'Новая комната' }).click();
  await P[1].getByRole('button', { name: /^Открыть комнату/ }).click();
  await P[1].waitForSelector('.sp-form .msg.err');
  check(/много комнат/.test(await P[1].locator('.sp-form .msg.err').textContent()), 'лимит комнат в час');
  q(`update public.app_settings set value = '5' where key = 'one_card_rooms_per_hour'`);

  console.log(errors.length ? errors.slice(0, 20).join('\n') : 'ошибок на страницах нет');
  if (errors.length) fail.push('ошибки на страницах');
  await browser.close();
  console.log(fail.length ? 'ПРОВАЛ: ' + fail.join('; ') : 'ВСЁ ХОРОШО');
  process.exit(fail.length ? 1 : 0);
})().catch(e => { console.error('СБОЙ', e); process.exit(1); });
