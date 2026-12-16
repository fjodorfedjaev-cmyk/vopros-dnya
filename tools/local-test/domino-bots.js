// Домино: админ (первый участник локальной базы) открывает тестовую комнату и играет против ботов.
//   node domino-bots.js 3        — трое ботов (1–3)
// Нужно: база с ../../supabase/domino/01_domino.sql (без тестов) и DB=… node server.js
const { execFileSync } = require('child_process');
const B = require('./browser');
const BOTS = Math.max(1, Math.min(3, parseInt(process.argv[2], 10) || 3));
const shot = B.shooter(__dirname + '/shots');
const q = (sql) => execFileSync('psql', ['-h', '/tmp', '-p', '5433', '-U', 'postgres', '-d', process.env.DB || 'e2e', '-qAt', '-c', sql]).toString().trim();
const admin = q('select user_id from public.admins limit 1');
const other = q('select id from public.profiles where id not in (select user_id from public.admins) order by created_at limit 1');
(async () => {
  const browser = await B.launch(), errors = [];
  const coins0 = q(`select public.coins_of('${admin}')`);
  const A = await B.phone(browser, admin, errors, { tag: 'админ' });
  const O = await B.phone(browser, other, errors, { tag: 'друг' });
  await B.openDomino(A); await B.openDomino(O);
  await shot(A, 'dm_lobby');
  await A.getByRole('button', { name: 'Новая комната' }).click();
  await shot(A, 'dm_form');
  await B.testMode(A);
  await A.getByRole('button', { name: 'Открыть тестовую комнату' }).click();
  await A.waitForSelector('.duel-lobby');
  const extra = BOTS < 3 ? 1 : 0;
  for (let i = 0; i < BOTS + extra; i++) { await A.getByRole('button', { name: 'Добавить бота' }).click(); await B.sleep(500); }
  if (extra) await A.locator('.dk-seat-x').last().click();
  await B.sleep(1200);
  await shot(A, 'dm_room');
  await B.sleep(5500);
  const seenByOther = await O.locator('.duel-row', { hasText: 'Тестовая' }).count() + await O.locator('.duel-row button:has-text("Войти")').count();
  await A.getByRole('button', { name: 'Начать' }).click();
  await A.waitForSelector('.dm-table', { timeout: 10000 });
  await B.sleep(2500);
  await shot(A, 'dm_table');
  const did = {}; let moves = 0, done = false, t0 = Date.now(), selShot = false;
  while (!done && Date.now() - t0 < 600000) {
    if (await A.locator('.dm-result').count()) { done = true; break; }
    const m = await B.dominoMove(A, { right: moves % 2 === 1, before: async () => { if (!selShot && await A.locator('.dm-ghost').count() > 1) { selShot = true; await shot(A, 'dm_ghosts'); } } });
    if (m) { moves++; did[m] = (did[m] || 0) + 1; if (moves === 4) await shot(A, 'dm_play'); }
    await B.sleep(200);
  }
  await B.sleep(1200);
  await shot(A, 'dm_result');
  const coins1 = q(`select public.coins_of('${admin}')`);
  const chain = q("select cardinality(chain) || ' костей в цепочке, рыба: ' || fish from public.domino_rooms order by id desc limit 1");
  await A.getByRole('button', { name: /Ещё раз/ }).click();
  await B.sleep(1800);
  const again = await A.locator('.dk-seat', { hasText: 'Бот' }).count();
  await shot(A, 'dm_again');
  await A.getByRole('button', { name: 'Закрыть' }).click();
  await B.sleep(800);
  console.log((done ? 'партия против ' + BOTS + ' ботов закончена' : 'НЕ закончена') + ' (' + chain + '), ходов админа: ' + moves + ' ' + JSON.stringify(did)
    + '; другу тестовая комната ' + (seenByOther ? 'ВИДНА (плохо)' : 'не видна') + '; «Ещё раз» — ботов: ' + again
    + '; монеты админа ' + coins0 + ' → ' + coins1);
  console.log(errors.length ? errors.slice(0, 20).join('\n') : 'ошибок на страницах нет');
  await browser.close();
  process.exit(done && !seenByOther && again === BOTS && coins0 === coins1 && !errors.length ? 0 : 1);
})().catch(e => { console.error('СБОЙ', e); process.exit(1); });
