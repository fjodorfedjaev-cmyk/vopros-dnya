// Домино: N живых игроков (2–4) со ставкой играют до конца, ещё один наблюдает. Проверка: монеты не теряются и не берутся из ниоткуда,
// у каждого результат, «Ещё раз» собирает новую комнату.   node domino-players.js 3   (WIDTH=360 — узкий телефон)
// Нужно: база с ../../supabase/domino/01_domino.sql и DB=… node server.js
const { execFileSync } = require('child_process');
const B = require('./browser');
const N = Math.max(2, Math.min(4, parseInt(process.argv[2], 10) || 3));
const STAKE = 50;
const shot = B.shooter(__dirname + '/shots');
const q = (sql) => execFileSync('psql', ['-h', '/tmp', '-p', '5433', '-U', 'postgres', '-d', process.env.DB || 'e2e', '-qAt', '-c', sql]).toString().trim();
const ids = q(`select string_agg(id::text, ',' order by created_at) from (select id, created_at from public.profiles order by created_at limit ${N + 1}) t`).split(',');
const players = ids.slice(0, N), watcher = ids[N];
const sum = () => +q(`select sum(public.coins_of(id)) from public.profiles where id in (${players.map(x => `'${x}'`).join(',')})`);
(async () => {
  const browser = await B.launch(), errors = [];
  const before = sum();
  const P = [];
  for (let i = 0; i < N; i++) { P.push(await B.phone(browser, players[i], errors, { tag: 'игрок' + (i + 1) })); await B.openDomino(P[i]); }
  const W = await B.phone(browser, watcher, errors, { tag: 'наблюдатель' }); await B.openDomino(W);
  await P[0].getByRole('button', { name: 'Новая комната' }).click();
  await P[0].locator('.duel-quick button', { hasText: String(STAKE) }).click();
  await P[0].getByRole('button', { name: /Открыть комнату/ }).click();
  await P[0].waitForSelector('.duel-lobby');
  for (let i = 1; i < N; i++) {
    await P[i].waitForSelector('.duel-row button:has-text("Войти")', { timeout: 10000 });
    await P[i].locator('.duel-row button:has-text("Войти")').first().click();
    await P[i].waitForSelector('.duel-lobby');
  }
  await B.sleep(1500);
  await shot(P[0], 'dmp_room');
  await P[0].getByRole('button', { name: 'Начать' }).click();
  for (let i = 0; i < N; i++) { await P[i].getByRole('button', { name: 'Готово' }).click({ timeout: 8000 }).catch(() => {}); }
  await P[0].waitForSelector('.dm-table', { timeout: 15000 });
  await W.waitForSelector('.duel-row button:has-text("Наблюдать")', { timeout: 10000 });
  await W.locator('.duel-row button:has-text("Наблюдать")').first().click();
  await W.waitForSelector('.dm-table', { timeout: 10000 });
  await B.sleep(1500);
  await shot(P[0], 'dmp_table'); await shot(W, 'dmp_watch');
  let moves = 0, done = false, t0 = Date.now(), ghostShot = false, didGhost = 0;
  while (!done && Date.now() - t0 < 900000) {
    for (let i = 0; i < N; i++) {
      const m = await B.dominoMove(P[i], { right: moves % 3 === 0, before: async () => {
        if (await P[i].locator('.dm-ghost').count() > 1) { didGhost++; if (!ghostShot) { ghostShot = true; await shot(P[i], 'dmp_ghosts'); } }
      } });
      if (m) { moves++; if (moves === 5) await shot(P[i], 'dmp_play'); }
    }
    if (await P[0].locator('.dm-result').count()) done = true;
    await B.sleep(150);
  }
  await B.sleep(2000);
  const res = [];
  for (let i = 0; i < N; i++) res.push(await P[i].locator('.dm-result').count());
  const wres = await W.locator('.dm-result').count();
  await shot(P[0], 'dmp_result'); await shot(W, 'dmp_watch_result');
  const after = sum();
  const room = q("select id || ' рыба=' || fish || ' места=' || (select string_agg(place::text || ':' || payout, ' ' order by place) from public.domino_players where room_id = r.id) from public.domino_rooms r order by id desc limit 1");
  // «Ещё раз»: первый открывает, второй видит «уже 1 в комнате» и заходит
  await P[0].getByRole('button', { name: /Ещё раз/ }).click();
  await P[0].waitForSelector('.duel-lobby', { timeout: 8000 });
  await B.sleep(2500);
  const btn2 = P[1].getByRole('button', { name: /Ещё раз/ });
  const label2 = await btn2.textContent();
  await btn2.click();
  await P[1].waitForSelector('.duel-lobby', { timeout: 8000 });
  await B.sleep(1500);
  const seats = await P[0].locator('.dk-seat').count();
  // выйти из новой комнаты — ставки возвращаются
  for (const p of [P[1], P[0]]) { await p.getByRole('button', { name: /Выйти/ }).click(); await B.sleep(800); }
  const after2 = sum();
  console.log((done ? 'партия на ' + N + ' закончена' : 'НЕ закончена') + ', ходов: ' + moves + ', выбор конца на столе: ' + didGhost + ' раз; ' + room);
  console.log('итог у игроков: ' + res.join(',') + ', у наблюдателя: ' + wres + '; монеты игроков ' + before + ' → ' + after + ' → ' + after2
    + '; «Ещё раз» у второго: «' + label2.trim() + '», мест в новой: ' + seats);
  console.log(errors.length ? errors.slice(0, 20).join('\n') : 'ошибок на страницах нет');
  await browser.close();
  const ok = done && res.every(x => x) && wres && Math.abs(before - after) < 0.001 && Math.abs(before - after2) < 0.001 && seats === 2 && !errors.length;
  process.exit(ok ? 0 : 1);
})().catch(e => { console.error('СБОЙ', e); process.exit(1); });
