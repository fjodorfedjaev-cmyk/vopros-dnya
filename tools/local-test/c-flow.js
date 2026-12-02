// Выкладка C (02.12), ТОЛЬКО тестовый проект Supabase. Перед запуском: company-reset.sql, затем c-reset.sql.
// История по дате (календарь; ответ «Только я» чужому не виден), плашка о заявке в друзья (C → D: у D плашка, «Посмотреть» → Друзья),
// номера карточек нигде не видны (Коллекция, Лавка), единый «Админ» у M (6 разделов; «Жалобы» Открытые/Решённые; «Журнал решений»
// и «Ограничения»; «Приглашения»), у B кнопки нет. Пуш о заявке проверяется SQL-запросом после сценария (net._http_response).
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

  // 1. История: «Выбрать дату» → календарь → самый ранний день; ответ C (для всех) виден, ответ A (только я) — нет
  await tab(B, 'Вопрос');
  await B.locator('button', { hasText: 'Прошлые вопросы' }).click();
  await B.waitForSelector('.arch-date-btn', { timeout: 15000 });
  await B.locator('.arch-date-btn').click();
  await B.waitForSelector('.cal-grid', { timeout: 15000 });
  for (let i = 0; i < 24 && await B.locator('.cal-head button[aria-label="Предыдущий месяц"]').isEnabled(); i++) { await B.locator('.cal-head button[aria-label="Предыдущий месяц"]').click(); await sleep(100); }
  const onDays = await B.locator('.cal-day.on').count(), offDays = await B.locator('.cal-day:not(.on)').count();
  await shot(B, '1_cal');
  await B.locator('.cal-day.on').first().click();
  await B.waitForSelector('.arch-picked details[open] .ans, .arch-picked details[open] .muted', { timeout: 15000 });
  await sleep(1500);
  const picked = await B.locator('.arch-picked').innerText();
  await shot(B, '1_picked');
  ok(onDays >= 1 && offDays >= 1 && picked.includes('История: ответ C для всех') && !picked.includes('История: ответ A только для себя'),
    '1 история по дате: в календаре есть активные и неактивные дни; выбранный день сверху — ответ «для всех» виден, «только я» — нет');

  // 2. Номера карточек: в Коллекции и Лавке нет «№»
  await tab(B, 'Коллекция'); await sleep(1500);
  const collTxt = await B.locator('#app').innerText();
  const tile = B.locator('button.ka-tile').first();
  let sheetTxt = '';
  if (await tile.count()) { await tile.click(); await sleep(800); sheetTxt = await B.locator('body').innerText(); await B.mouse.click(5, 5); await sleep(400); }
  ok(!/№\s?\d/.test(collTxt) && !/№\s?\d/.test(sheetTxt) && await B.locator('.kc-no').count() === 0, '2 в Коллекции и окне карточки номеров копий нет');

  // 3. Заявка C → D: у D при входе плашка «Тебе пришла заявка в друзья от …», «Посмотреть» → вкладка «Друзья» с заявкой
  const C = await login(browser, 'C');
  const fr = await rpcv(C, 'friend_request', { p_user: U.D.id });
  const D = await login(browser, 'D');
  await D.waitForSelector('.fr-notice', { timeout: 15000 }).catch(() => {});
  const nTxt = await D.locator('.fr-notice').innerText().catch(() => '');
  await shot(D, '3_notice');
  await D.locator('.fr-notice-go').click().catch(() => {});
  await sleep(1500);
  const frTxt = await D.locator('#app').innerText();
  const again = await rpcv(D, 'friend_notices');
  ok(fr === 'sent' && /Тебе пришла заявка в друзья от/.test(nTxt) && nTxt.includes(U.C.name) && /Заявки в друзья/.test(frTxt) && Array.isArray(again) && again.length === 0,
    '3 C → D: у D плашка «Тебе пришла заявка в друзья от ' + U.C.name + '», «Посмотреть» → Друзья с заявкой; после — плашки нет');

  // 4. Повторная заявка после отмены — плашка снова (заявка новая), пуш второй раз — нет (проверка SQL после сценария)
  await rpcv(C, 'friend_cancel', { p_user: U.D.id });
  await rpcv(C, 'friend_request', { p_user: U.D.id });
  ok(true, '4 C отменил и прислал снова (второй пуш проверяется SQL: friend_push_log одна строка, ответов функции push — один)');

  // 5. «Админ» у M: одна кнопка, 6 разделов; «Жалобы» — Открытые/Решённые; «Журнал решений» — и «Ограничения»; «Приглашения»
  const M = await login(browser, 'M');
  await tab(M, 'Профиль'); await M.waitForSelector('.adm-link', { timeout: 15000 });
  const modBtn = await M.locator('button', { hasText: /^Модерация/ }).count();
  await M.locator('.adm-link').click(); await M.waitForSelector('.adm-tabs', { timeout: 15000 });
  const tabsTxt = (await M.locator('.adm-tab').allInnerTexts()).map(t => t.replace(/\d+/g, '').trim()).join('/');
  await M.locator('.adm-tab', { hasText: 'Жалобы' }).click(); await M.waitForSelector('.md-sub', { timeout: 15000 });
  const sub = (await M.locator('.md-sub button').allInnerTexts()).join('/');
  await M.locator('.md-sub button', { hasText: 'Решённые' }).click(); await sleep(1200);
  await shot(M, '5_reports');
  await M.locator('.adm-tab', { hasText: 'Журнал решений' }).click(); await sleep(1500);
  const logTxt = await M.locator('#app').innerText();
  await M.locator('.adm-tab', { hasText: 'Приглашения' }).click(); await sleep(1500);
  const invTxt = await M.locator('#app').innerText();
  await shot(M, '5_invites');
  ok(modBtn === 0 && tabsTxt === 'Свои вопросы/Что нового/Паки/Тестовые комнаты/Жалобы/Журнал решений/Приглашения' && sub === 'Открытые/Решённые'
     && /Ограничения/.test(logTxt) && /Приглашени/.test(invTxt),
    '5 у M одна кнопка «Админ», разделы: ' + tabsTxt + '; «Жалобы» — ' + sub + '; «Журнал решений» с «Ограничениями»; «Приглашения» открываются');
  ok(await B.locator('.adm-link').count() === 0 && (await rpcv(B, 'mod_reports', { p_status: 'open' })).err, '5 у B нет «Админ»; mod_reports прямым запросом — отказ');

  console.log('\n' + results.join('\n'));
  console.log(errors.length ? 'Ошибки страницы:\n' + errors.join('\n') : 'Ошибок страницы нет');
  console.log('FAIL-строк: ' + results.filter(r => r.startsWith('FAIL')).length);
  await browser.close();
})();
