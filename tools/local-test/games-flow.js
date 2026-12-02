// Меню игр и переключатель казино (01.12), ТОЛЬКО тестовый проект Supabase.
// Дуэли (01.12 — выключены): в «Сектор» нет дуэлей, прямой duel_create / duel_join — «duels_off».
// PHASE=on  (app_settings.casino_enabled = 'true'): «Соло · Карты · Настольные · Казино», «Фермы» нет; «Настольные» — «Скоро»;
//            «Карты» → Дурак, Покер, «Верю — не верю»; Казино открывается, ставка в Дабле проходит.
// PHASE=off (casino_enabled = 'false'): «Казино» в меню нет, старая ссылка на казино ведёт в «Сектор»; прямой запрос ставки — «casino_off»,
//            монеты не изменились; остальное как было.
// Запуск: node server.js &   NODE_USE_ENV_PROXY=1 TEST_SUPABASE_URL=… TEST_SUPABASE_KEY=… TS_KEY=1x00000000000000000000AA PHASE=on node games-flow.js
const { chromium } = require('playwright');
const SITE = 'http://localhost:8099/';
const URL_ = process.env.TEST_SUPABASE_URL, KEY = process.env.TEST_SUPABASE_KEY, TS = process.env.TS_KEY || '', PHASE = process.env.PHASE || 'on';
if (!URL_ || !KEY || /zbjhayjnxlvmpzxpiktg/.test(URL_)) { console.log('Нужен ТЕСТОВЫЙ проект'); process.exit(1); }
const CONFIG = `window.APP_CONFIG = { SUPABASE_URL: ${JSON.stringify(URL_)}, SUPABASE_KEY: ${JSON.stringify(KEY)}, APP_NAME: 'Вопрос дня',
  SITE_URL: 'http://localhost:8099/', TURNSTILE_SITE_KEY: ${JSON.stringify(TS)}, CONTACT_EMAIL: 'test@example.com' };`;
const U = { email: 'b-friend@ethereal.email', pass: 'BFriend-2026' };
const results = [], errors = [];
const ok = (c, t) => { results.push((c ? 'ok   ' : 'FAIL ') + t); if (!c) console.log('FAIL ' + t); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await ctx.addInitScript(() => { localStorage.setItem('install-hint-seen', '1'); localStorage.setItem('push-hint-seen', '1'); localStorage.setItem('docs-seen', '2026-12-02'); localStorage.setItem('game-mode', 'farm'); });
  await ctx.route('**/config.js*', r => r.fulfill({ contentType: 'text/javascript', body: CONFIG }));
  const p = await ctx.newPage();
  p.on('pageerror', e => errors.push(e.message));
  await p.goto(SITE);
  await p.fill('#email', U.email); await p.fill('#password', U.pass);
  await p.click('button[type=submit]');
  await p.waitForSelector('.bn-item', { timeout: 25000 });
  const api = (src, a) => p.evaluate(async ([s, x]) => { const sb = window.AppAPI.sb(); return await (new Function('sb', 'a', 'return (async () => {' + s + '})()'))(sb, x); }, [src, a]);
  const shot = n => p.screenshot({ path: __dirname + '/shots/games_' + PHASE + '_' + n + '.png' });

  await p.locator('.bn-item', { hasText: 'Игры' }).click();
  await p.waitForSelector('.game-switch', { timeout: 15000 });
  const labels = (await p.locator('.game-switch button').allInnerTexts()).map(s => s.trim()).join(' · ');
  const startMode = await p.locator('.game-switch button[aria-pressed="true"]').innerText().catch(() => '');
  await shot('1_menu');

  if (PHASE === 'on') {
    ok(labels === 'Соло · Карты · Настольные · Казино', '1 в «Играх»: ' + labels + ' (Фермы нет)');
    await p.click('.game-switch button:has-text("Соло")');
    await p.waitForSelector('.solo-pick', { timeout: 5000 });
    const solo = (await p.locator('.solo-pick button').allInnerTexts()).join(' / ');
    await p.click('.solo-pick button:has-text("Зигзаг")');
    await sleep(1500);
    const zz = await p.locator('.game-switch button[aria-pressed="true"]').innerText();
    await p.click('.game-switch button:has-text("Соло")');
    await p.click('.solo-pick button:has-text("Сектор")');
    await sleep(2000);
    ok(/Сектор/.test(solo) && /Зигзаг/.test(solo) && /Соло/.test(zz) && await p.locator('#duel-sect').count() === 0 && await p.getByRole('button', { name: /дуэл/i }).count() === 0 && !/дуэл/i.test(await p.locator('#app').innerText()), '1 «Соло» → окошко «Сектор / Зигзаг»; Зигзаг открывается, Сектор — без дуэлей');
    const dr = await api(`const c0 = (await sb.rpc('my_points')).data; const r1 = await sb.rpc('duel_create', { p_opponent: null, p_stake: 10 });
      const r2 = await sb.rpc('duel_join', { p_id: 1 }); const c1 = (await sb.rpc('my_points')).data;
      return [r1.error && r1.error.message, r2.error && r2.error.message, JSON.stringify(c0) === JSON.stringify(c1)];`);
    ok(dr[0] === 'duels_off' && dr[1] === 'duels_off' && dr[2], '1 дуэль прямым запросом не создать и не войти — «duels_off», монеты не изменились (' + dr.join(', ') + ')');
    await p.click('.game-switch button:has-text("Настольные")');
    await sleep(800);
    ok(/Настольные/.test(startMode) && /Скоро/.test(await p.locator('.board-soon').innerText()), '2 запомненная «Ферма» открывается как «Настольные игры» — страница «Скоро»');
    await shot('2_board');
    await p.click('.game-switch button:has-text("Карты")');
    await p.waitForSelector('.cards-pick', { timeout: 5000 });
    const picks = (await p.locator('.cards-pick button').allInnerTexts()).join(' / ');
    await p.click('.cards-pick button:has-text("Китайский дурак")');
    await sleep(2500);
    ok(/Китайский дурак/.test(picks) && /Покер/.test(picks) && /Верю/.test(picks) && await p.locator('text=Новая комната').count() > 0, '3 «Карты»: ' + picks + '; Дурак открывается со списком комнат');
    await p.click('.game-switch button:has-text("Казино")');
    await sleep(2000);
    const c0 = await api(`const r = await sb.rpc('my_points'); return r.data;`);
    const bet = await api(`const r = await sb.rpc('casino_double', { p_bet: 1, p_color: 'red' }); return r.error ? r.error.message : 'ok';`);
    ok(await p.locator('.game-switch button[aria-pressed="true"]:has-text("Казино")').count() === 1 && bet === 'ok', '4 казино включено: раздел открыт, ставка в Дабле проходит');
    await shot('4_casino');
  } else {
    ok(labels === 'Соло · Карты · Настольные', '1 казино выключено — в меню: ' + labels);
    await p.evaluate(() => window.AppAPI.go('casino'));
    await sleep(1500);
    ok(/Соло/.test(await p.locator('.game-switch button[aria-pressed="true"]').innerText()) && await p.locator('#duel-sect').count() === 0, '2 старая ссылка на казино ведёт в «Соло» → Сектор');
    const before = await api(`const r = await sb.rpc('my_points'); return JSON.stringify(r.data);`);
    const r1 = await api(`const r = await sb.rpc('casino_double', { p_bet: 1, p_color: 'red' }); return r.error ? r.error.message : 'ПРОШЛА';`);
    const r2 = await api(`const r = await sb.rpc('casino_crash_start', { p_bet: 1, p_auto: 2 }); return r.error ? r.error.message : 'ПРОШЛА';`);
    const r3 = await api(`const r = await sb.rpc('casino_mines_start', { p_bet: 1, p_mines: 3 }); return r.error ? r.error.message : 'ПРОШЛА';`);
    const after = await api(`const r = await sb.rpc('my_points'); return JSON.stringify(r.data);`);
    ok(r1 === 'casino_off' && r2 === 'casino_off' && r3 === 'casino_off' && before === after, '3 прямые запросы ставок (Дабл, Краш, Сапёр) — «casino_off», монеты не изменились');
    await p.click('.game-switch button:has-text("Настольные")');
    await sleep(800);
    ok(/Скоро/.test(await p.locator('.board-soon').innerText()), '4 «Настольные» — «Скоро»');
  }

  console.log('\n' + results.join('\n'));
  console.log(errors.length ? 'Ошибки страницы:\n' + errors.join('\n') : 'Ошибок страницы нет');
  console.log('FAIL-строк: ' + results.filter(r => r.startsWith('FAIL')).length);
  await browser.close();
})().catch(e => { console.log(results.join('\n')); console.log('СЦЕНАРИЙ УПАЛ: ' + e.message); process.exit(1); });
