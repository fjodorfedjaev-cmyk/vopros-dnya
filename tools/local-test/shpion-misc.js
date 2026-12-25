// «Шпион»: остальное. 1) Админ: тестовая комната с ботами (из «Админ» → «Тестовые комнаты»), боты сами голосуют, партия до конца.
// 2) Выключатель shpion_enabled: игры нет в «Настольных», ссылка не работает; админу видна. 3) Блокировка: комнату не видно в списке,
// по коду не войти. 4) Лимит комнат в час. 5) Выход из партии: меньше трёх — игра окончена.   node shpion-misc.js
const { execFileSync } = require('child_process');
const B = require('./browser');
const shot = B.shooter(__dirname + '/shots');
const q = (sql) => execFileSync('psql', ['-h', '/tmp', '-p', '5433', '-U', 'postgres', '-d', process.env.DB || 'md', '-qAt', '-c', sql]).toString().trim();
q(`update public.shpion_rooms set status = 'cancelled', finished_at = now() where status in ('open', 'play')`);
q(`update public.app_settings set value = 'true' where key = 'shpion_enabled'; update public.app_settings set value = '100' where key = 'shpion_rooms_per_hour'`);
const adm = q(`select user_id from public.admins limit 1`);
const ids = q(`select string_agg(id::text, ',' order by created_at, id) from (select id, created_at from public.profiles
  where not exists (select 1 from public.admins a where a.user_id = id) order by created_at, id limit 4) t`).split(',');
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
  // 1. тестовая комната админа
  const A = await B.phone(browser, adm, errors, { tag: 'админ' });
  await A.locator('.bn-item', { hasText: 'Профиль' }).click();
  await A.getByRole('button', { name: 'Админ' }).click();
  await A.locator('.adm-tab', { hasText: 'Тестовые комнаты' }).click();
  await A.locator('.co-play-acts button', { hasText: 'Шпион' }).click();
  await A.waitForSelector('.sp .dk-test-chip');
  await A.getByRole('button', { name: 'Открыть тестовую комнату' }).click();
  await A.waitForSelector('.sp-lobby');
  for (let i = 0; i < 3; i++) { await A.getByRole('button', { name: 'Добавить бота' }).click(); await B.sleep(700); }
  check(await A.locator('.sp-lobby .dk-seat').count() === 4, 'в тестовой комнате админ и 3 бота');
  await A.getByRole('button', { name: 'Начать' }).click();
  await A.waitForSelector('.sp-card');
  const room = +q(`select max(id) from public.shpion_rooms where test`);
  for (let r = 1; r <= 3; r++) {
    q(`update public.shpion_rooms set deadline = now() - interval '1 second' where id = ${room} and phase = 'talk'`);
    await A.waitForSelector('.sp-vote', { timeout: 15000 });
    await A.locator('.sp-vote .sp-seatbtn').first().click();
    await A.locator('.sp-vote .btn.primary').click();
    await A.waitForSelector('.sp-result', { timeout: 15000 });
    if (r < 3) { await A.getByRole('button', { name: 'Следующий раунд' }).click(); await A.waitForSelector('.sp-card', { timeout: 15000 }); }
  }
  await A.waitForSelector('text=Итоги игры');
  await shot(A, 'sp_bots_final');
  check(q(`select status from public.shpion_rooms where id = ${room}`) === 'finished', 'тестовая партия с ботами закончилась (боты голосовали сами)');

  // 2. выключатель
  q(`update public.app_settings set value = 'false' where key = 'shpion_enabled'`);
  const U = await B.phone(browser, ids[0], errors, { tag: 'участник' });
  const offList = await boardList(U);
  const admList = await boardList(await B.phone(browser, adm, errors, { tag: 'админ2' }));
  check(!/Шпион/.test(offList) && /Шпион/.test(admList), 'выключено: у участника нет «Шпиона», у админа есть');
  await U.goto('http://localhost:8099/?tab=shpion&room=ABCDEF');
  await U.waitForSelector('.bn-item');
  await U.waitForSelector('text=«Шпион» пока недоступен', { timeout: 5000 }).then(() => check(true, 'ссылка при выключенной игре — «пока недоступен»'), () => check(false, 'ссылка при выключенной игре'));
  q(`update public.app_settings set value = 'true' where key = 'shpion_enabled'`);

  // 3. блокировка: ids[1] заблокировал ids[0]
  q(`insert into public.user_blocks (blocker, blocked) values ('${ids[1]}', '${ids[0]}') on conflict do nothing`);
  const P1 = await B.phone(browser, ids[1], errors, { tag: 'блокирующий' });
  await B.openShpion(P1);
  await P1.getByRole('button', { name: 'Новая комната' }).click();
  await P1.getByRole('button', { name: /^Открыть комнату/ }).click();
  await P1.waitForSelector('.sp-code-big');
  const code = (await P1.locator('.sp-code-big').textContent()).trim();
  const P0 = await B.phone(browser, ids[0], errors, { tag: 'заблокированный' });
  await B.openShpion(P0);
  await B.sleep(1500);
  const seen = await P0.locator('.duel-row').count();
  await P0.locator('#sp-code').fill(code);
  await P0.getByRole('button', { name: 'Войти по коду' }).click();
  await P0.waitForSelector('.sp-code .msg.err');
  const why = await P0.locator('.sp-code .msg.err').textContent();
  check(seen === 0 && /недоступна/.test(why), 'блокировка: комнаты нет в списке, по коду — «' + why + '»');
  q(`delete from public.user_blocks where blocker = '${ids[1]}' and blocked = '${ids[0]}'`);

  // 5. выход из партии: трое, один выходит — игра окончена
  await P0.locator('#sp-code').fill(code);
  await P0.getByRole('button', { name: 'Войти по коду' }).click();
  await P0.waitForSelector('.sp-lobby');
  const P2 = await B.phone(browser, ids[2], errors, { tag: 'третий' });
  await B.openShpion(P2);
  await P2.locator('#sp-code').fill(code);
  await P2.getByRole('button', { name: 'Войти по коду' }).click();
  await P2.waitForSelector('.sp-lobby');
  await B.sleep(1200);
  await P1.getByRole('button', { name: 'Начать' }).click();
  await P2.waitForSelector('.sp-card');
  await P2.getByRole('button', { name: 'Выйти' }).click();
  await P2.waitForSelector('.dk-quit-pop');
  await shot(P2, 'sp_quit');
  await P2.locator('.dk-quit-pop').getByRole('button', { name: 'Выйти' }).click();
  await P2.waitForSelector('.sp .duel-head', { timeout: 8000 });
  await P1.waitForSelector('text=Игроков осталось меньше трёх', { timeout: 8000 });
  await shot(P1, 'sp_few');
  check(true, 'вышел один из трёх — у остальных «Игроков осталось меньше трёх»');

  // 4. лимит комнат в час
  q(`update public.app_settings set value = '1' where key = 'shpion_rooms_per_hour'`);
  await P1.getByRole('button', { name: 'К комнатам' }).first().click();
  await P1.getByRole('button', { name: 'Новая комната' }).click();
  await P1.getByRole('button', { name: /^Открыть комнату/ }).click();
  await P1.waitForSelector('.sp-form .msg.err');
  check(/много комнат/.test(await P1.locator('.sp-form .msg.err').textContent()), 'лимит комнат в час');
  q(`update public.app_settings set value = '5' where key = 'shpion_rooms_per_hour'`);

  console.log(errors.length ? errors.slice(0, 20).join('\n') : 'ошибок на страницах нет');
  if (errors.length) fail.push('ошибки на страницах');
  await browser.close();
  console.log(fail.length ? 'ПРОВАЛ: ' + fail.join('; ') : 'ВСЁ ХОРОШО');
  process.exit(fail.length ? 1 : 0);
})().catch(e => { console.error('СБОЙ', e); process.exit(1); });
