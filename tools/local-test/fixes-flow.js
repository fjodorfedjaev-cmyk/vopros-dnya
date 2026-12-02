// Правки после выкладки опыта (01.12, выкладка A), ТОЛЬКО тестовый проект Supabase. Сайт + прямые запросы к API.
// Лавка без вкладки «Продать»; B продаёт карточку из Коллекции («Продать в Лавке») за 100,5 → A покупает → B: +90,45 монеты (комиссия 10%),
// опыт продавцу +0,02 × цена; «Что может выпасть» — редкости по названию, новый текст про цену, без «1 случайная карточка»;
// с дробным балансом ответ на «Слово» даёт уведомление «+50 монет» (без хвостов); Профиль без «Участников»;
// у B нет «Админ», admin_suggestions прямым запросом — отказ; у M (админ) в Профиле «Админ» и «Модерация», страница «Админ»,
// тестовая комната Дурака из «Админ», проверка паков. Перед запуском — company-reset.sql на тестовом проекте.
// Запуск: node server.js &   NODE_USE_ENV_PROXY=1 TEST_SUPABASE_URL=… TEST_SUPABASE_KEY=… TS_KEY=1x00000000000000000000AA node fixes-flow.js
const { chromium } = require('playwright');
const SITE = 'http://localhost:8099/';
const URL_ = process.env.TEST_SUPABASE_URL, KEY = process.env.TEST_SUPABASE_KEY, TS = process.env.TS_KEY || '';
if (!URL_ || !KEY || /zbjhayjnxlvmpzxpiktg/.test(URL_)) { console.log('Нужен ТЕСТОВЫЙ проект'); process.exit(1); }
const CONFIG = `window.APP_CONFIG = { SUPABASE_URL: ${JSON.stringify(URL_)}, SUPABASE_KEY: ${JSON.stringify(KEY)}, APP_NAME: 'Вопрос дня',
  SITE_URL: 'http://localhost:8099/', TURNSTILE_SITE_KEY: ${JSON.stringify(TS)}, CONTACT_EMAIL: 'test@example.com' };`;
const U = {
  A: { email: 'old-friend@ethereal.email', pass: 'OldFriend-2026', id: '11111111-1111-4111-8111-111111111111', name: 'Старый друг' },
  B: { email: 'b-friend@ethereal.email', pass: 'BFriend-2026', id: '22222222-2222-4222-8222-222222222222', name: 'Друг Б' },
  C: { email: 'c-new@ethereal.email', pass: 'CNew-2026x', id: '33333333-3333-4333-8333-333333333333', name: 'Новичок Ц' },
  D: { email: 'd-new@ethereal.email', pass: 'DNew-2026x', id: '44444444-4444-4444-8444-444444444444', name: 'Новичок Д' },
  M: { email: 'admin@test.invalid', pass: 'TestAdmin-12345', id: 'b32760ec-071c-48a0-8468-fa669ea1cb74', name: 'Модератор' }
};
const results = [], errors = [];
const ok = (c, t) => { results.push((c ? 'ok   ' : 'FAIL ') + t); if (!c) console.log('FAIL ' + t); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function login(browser, who) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await ctx.addInitScript(() => { localStorage.setItem('install-hint-seen', '1'); localStorage.setItem('push-hint-seen', '1'); localStorage.setItem('docs-seen', '2026-12-02'); localStorage.setItem('game-mode', 'sector'); });
  await ctx.route('**/config.js*', r => r.fulfill({ contentType: 'text/javascript', body: CONFIG }));
  const p = await ctx.newPage();
  p.on('pageerror', e => errors.push(who + ': ' + e.message));
  p.on('dialog', d => d.accept());
  await p.goto(SITE);
  await p.fill('#email', U[who].email); await p.fill('#password', U[who].pass);
  await p.click('button[type=submit]');
  await p.waitForSelector('.bn-item', { timeout: 25000 });
  return p;
}
const api = (p, fn, arg) => p.evaluate(async ([src, a]) => {
  const sb = window.AppAPI.sb(); const f = new Function('sb', 'a', 'return (async () => {' + src + '})()');
  try { return await f(sb, a); } catch (e) { return { thrown: String(e && e.message || e) }; }
}, [fn, arg]);
const tab = (p, name) => p.locator('.bn-item', { hasText: name }).click();
async function reload(p) { await p.reload(); await p.waitForSelector('.bn-item', { timeout: 25000 }); }
const rpcv = (p, name, args) => api(p, `const r = await sb.rpc(a.n, a.x || {}); return r.error ? { err: r.error.message } : r.data;`, { n: name, x: args });
const bal = async (p) => { const r = await rpcv(p, 'my_points'); return Number((Array.isArray(r) ? r[0] : r).balance); };
const shot = (p, n) => p.screenshot({ path: __dirname + '/shots/fx_' + n + '.png' });
async function toColl(p, mode) {
  await tab(p, 'Профиль'); await tab(p, 'Коллекция');
  await p.waitForSelector('.coll-switch', { timeout: 15000 });
  const b = p.locator('.coll-switch button', { hasText: mode === 'market' ? 'Лавка' : 'Коллекция' });
  if ((await b.getAttribute('aria-pressed')) !== 'true') await b.click();
  await sleep(600);
}

(async () => {
  const browser = await chromium.launch();
  const B = await login(browser, 'B');

  // 1. Коллекция: без «1 случайная карточка», «Что может выпасть» по редкостям
  await toColl(B, 'coll');
  await B.waitForSelector('.ko', { timeout: 15000 });
  ok(!(await B.locator('.ko-sub', { hasText: '1 случайная' }).count()), '1 над кнопкой открытия нет «1 случайная карточка»');
  if (await B.locator('.ko-odds').count()) {
    await B.locator('.ko-odds').click(); await B.waitForSelector('.kx-list');
    const t = await B.locator('.kx-list').locator('..').innerText();
    await sleep(300); await shot(B, '1_odds');
    ok(!(await B.locator('.kx-cards').count()) && /Обычная[\s\S]*Необычная[\s\S]*Редкая[\s\S]*Эпическая[\s\S]*Легендарная/.test(t) && !/золот|фиолет|синяя|зелён|серые/.test(t)
      && t.includes('пока осталась хоть одна Легендарная — 300 монет'), '1 «Что может выпасть»: редкости по названию, без списков карточек и цветов, новый текст про цену');
    await B.mouse.click(8, 8); await sleep(400);
  } else ok(false, '1 нет ссылки «Что может выпасть»');

  // 2. B открывает карточку (запрос) и продаёт её из Коллекции за 100,5
  const opened = await api(B, `const d = await sb.rpc('cards_deck', { p_series: 1 }); const dk = Array.isArray(d.data) ? d.data[0] : d.data;
    const r = await sb.rpc('cards_open', { p_series: 1, p_price: dk.price }); if (r.error) return { err: r.error.message };
    const o = Array.isArray(r.data) ? r.data[0] : r.data; return o;`);
  ok(opened && !opened.err && opened.name, '2 B открыл карточку: ' + (opened && (opened.name || opened.err)));
  await reload(B); await toColl(B, 'market');
  const tabsTxt = (await B.locator('.mk-tabs button').allInnerTexts()).map(t => t.replace(/\d+/g, '').trim()).join('/');
  ok(tabsTxt === 'Рынок/Мои сделки', '2 в Лавке вкладки: ' + tabsTxt);
  await toColl(B, 'coll');
  await B.locator('button.ka-tile', { hasText: opened.name }).first().click();
  await B.getByRole('button', { name: 'Продать в Лавке' }).click();
  await B.waitForSelector('#mk-p', { timeout: 10000 });
  await B.fill('#mk-p', '100,5'); await sleep(200);
  await shot(B, '2_sell');
  await B.locator('.kb-sheet .kc-actions .btn.primary').click(); await sleep(2000);
  const lots = await rpcv(B, 'market_lots');
  const lot = (Array.isArray(lots) ? lots : []).find(l => l.seller_id === U.B.id || l.mine) || null;
  ok(lot && Number(lot.price) === 100.5, '2 лот выставлен из Коллекции за 100,5 (' + (lot ? lot.price : JSON.stringify(lots).slice(0, 200)) + ')');

  // 3. A покупает → B +90,45, опыт продавцу +2,01
  const A = await login(browser, 'A');
  const b0 = await bal(B), x0 = await rpcv(B, 'my_xp');
  const buy = lot ? await rpcv(A, 'market_buy', { p_listing: lot.listing_id, p_price: lot.price }) : { err: 'нет лота' };
  await sleep(800);
  const b1 = await bal(B), x1 = await rpcv(B, 'my_xp');
  const dx = Math.round((Number(x1.xp) - Number(x0.xp)) * 100) / 100;
  ok(!buy.err && Math.round((b1 - b0) * 100) === 9045, '3 A купил: B получил ' + (b1 - b0).toFixed(2) + ' (100,5 − 10% комиссии = 90,45)');
  ok(dx === 2.01, '3 опыт продавцу: +' + dx + ' (0,02 × 100,5 = 2,01)');

  // 4. Баланс B теперь с копейками — ответ на «Слово» даёт «+50 монет» без хвостов
  ok(Math.round(b1 * 100) % 100 !== 0, '4 у B дробный баланс: ' + b1);
  await reload(B);
  await tab(B, 'Вопрос');
  await B.click('.day-switch button:has-text("Слово")');
  await B.waitForSelector('#answer', { timeout: 15000 });
  await B.fill('#answer', 'копейка');
  await B.click('form button[type=submit]');
  if (await B.locator('.fr-vis-sheet').count()) await B.click('.fr-vis-opt:has-text("Все")');
  await B.waitForSelector('.toast', { timeout: 15000 });
  const toasts = [];
  for (let i = 0; i < 12; i++) { const t = await B.locator('.toast').innerText().catch(() => ''); if (t && !toasts.includes(t)) toasts.push(t); await sleep(250); }
  if (await B.locator('.lvl-sheet').count()) await B.locator('.lvl-sheet button').first().click().catch(() => {});
  const coinToast = toasts.find(t => /^\+/.test(t)) || '';
  ok(/^\+50 монет\s*(🪙)?$/.test(coinToast.trim()), '4 уведомление о монетах: «' + coinToast + '»');

  // 5. Профиль B: без «Участников» и без «Админ»; очередь админа прямым запросом — отказ
  await tab(B, 'Профиль'); await B.waitForSelector('.me-cards'); await sleep(800);
  ok(!(await B.locator('table.board, .members-wrap').count()) && !(await B.locator('.adm-link').count()), '5 у B в Профиле нет «Участников» и кнопки «Админ»');
  const adm = await rpcv(B, 'admin_suggestions');
  ok(adm && adm.err, '5 B: admin_suggestions прямым запросом — отказ (' + (adm && adm.err) + ')');
  await api(B, `window.AppAPI.go('admin'); return 1;`); await sleep(1500);
  ok((await B.locator('#app').innerText()).includes('только для админа'), '5 B: страница «Админ» — «только для админа»');

  // 6. M (админ): «Админ» и «Модерация» в Профиле, страница, тестовая комната, проверка паков
  const M = await login(browser, 'M');
  await tab(M, 'Профиль'); await M.waitForSelector('.adm-link', { timeout: 15000 });
  ok(await M.locator('.mod-link', { hasText: 'Модерация' }).count() === 0 && (await M.locator('.adm-link').innerText()).startsWith('Админ'), '6 у M в Профиле одна кнопка «Админ» (без отдельной «Модерации»)');
  await M.evaluate(() => localStorage.setItem('adm-tab', 'sug'));
  await M.locator('.adm-link').click();
  await M.waitForSelector('#adm-sug', { timeout: 15000 }); await sleep(500);
  await shot(M, '6_admin');
  ok(/«Свои вопросы» на проверке/.test(await M.locator('#adm-sug').textContent()), '6 страница «Админ»: «Свои вопросы» на проверке');
  await M.locator('.adm-tab', { hasText: 'Тестовые комнаты' }).click();
  await M.locator('.adm-card .co-play-acts button', { hasText: 'Дурак' }).click();
  await M.waitForSelector('.dk-test-chip[aria-pressed="true"]', { timeout: 15000 });
  ok(await M.getByRole('button', { name: 'Открыть тестовую комнату' }).count() === 1, '6 «Дурак» из «Админ» — форма тестовой комнаты');
  await api(M, `window.AppAPI.go('admin'); return 1;`); await M.waitForSelector('.adm-tabs', { timeout: 15000 });
  await M.locator('.adm-tab', { hasText: 'Паки' }).click();
  await M.getByRole('button', { name: 'Открыть проверку паков' }).click(); await sleep(2500);
  const pv = await M.locator('section.kpv').count(), pvToast = await M.locator('.toast').innerText().catch(() => '');
  ok(pv === 1 || /Проверка паков недоступна/.test(pvToast), '6 «Открыть проверку паков»: ' + (pv ? 'режим проверки' : pvToast));
  await shot(M, '6_pv');

  console.log('\n' + results.join('\n'));
  console.log(errors.length ? 'Ошибки страницы:\n' + errors.join('\n') : 'Ошибок страницы нет');
  console.log('FAIL-строк: ' + results.filter(r => r.startsWith('FAIL')).length);
  await browser.close();
})();
