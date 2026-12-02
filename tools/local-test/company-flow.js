// Компании (01.12), ТОЛЬКО тестовый проект Supabase. Сайт + прямые запросы к API.
// A, B — старые участники, C, D — новые; M — модератор. Друзья: A–B, A–C, A–D. Перед запуском — сброс (company-reset.sql на тестовом проекте).
// A создаёт компанию, переименовывает, зовёт друга C из списка → C видит приглашение во «Друзьях», экран с предупреждением, «Вступить»;
// ответ A «Компания»: C видит, D (друг, но не в компании) и B — нет; D вступает по ссылке — видит прошлый ответ только после вступления;
// смена ссылки — старая не работает; B жалуется на компанию с экрана вступления → модератор «Переименовать» (в журнале);
// «Позвать в игру» (Дурак; кнопки «Дуэль» нет), мини-профиль, «Компания» в выборе видимости только у участника; владелец A вышел — владелец C;
// C исключает D; C выходит последним — компании нет; ответы «Компания» у всех стали «Только я».
// Запуск: node server.js &   NODE_USE_ENV_PROXY=1 TEST_SUPABASE_URL=… TEST_SUPABASE_KEY=… TS_KEY=1x00000000000000000000AA node company-flow.js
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
const DAY = `const q = await sb.rpc('ensure_today_question'); const d = (Array.isArray(q.data) ? q.data[0] : q.data).q_day;`;
const seeAnswersOf = (p, uid) => api(p, DAY + `const r = await sb.from('answers').select('id').eq('user_id', a).eq('day', d).eq('kind', 'question'); return (r.data || []).length;`, uid);
const myAnswer = (p, uid) => api(p, DAY + `const r = await sb.from('answers').select('id, visibility').eq('user_id', a).eq('day', d).eq('kind', 'question'); return r.data && r.data[0];`, uid);
const answerApi = (p, uid, body, vis) => api(p, DAY + `const r = await sb.from('answers').insert({ user_id: a.u, day: d, kind: 'question', body: a.b, visibility: a.v }).select('id'); return r.error ? r.error.message : r.data[0].id;`, { u: uid, b: body, v: vis });
const rpcv = (p, name, args) => api(p, `const r = await sb.rpc(a.n, a.x || {}); return r.error ? { err: r.error.message } : r.data;`, { n: name, x: args });
async function companyTab(p) {
  await tab(p, 'Друзья');
  await p.waitForSelector('.fr-tabs', { timeout: 15000 });
  await p.click('.fr-tabs button:has-text("Компания")');
  await p.waitForSelector('.co-body .card', { timeout: 15000 });
  await sleep(700);
}

(async () => {
  const browser = await chromium.launch();
  const A = await login(browser, 'A'), B = await login(browser, 'B'), C = await login(browser, 'C'), D = await login(browser, 'D');
  const shot = (p, n) => p.screenshot({ path: __dirname + '/shots/co_' + n + '.png' });

  // 1. Подвкладки и место под рейтинг
  await tab(C, 'Друзья');
  await C.waitForSelector('.fr-tabs', { timeout: 15000 });
  await C.waitForSelector('.rt-card', { timeout: 15000 });
  const soonF = await C.locator('.rt-card').innerText();
  await companyTab(C);
  await C.waitForSelector('.co-intro', { timeout: 15000 });
  const soonC = await C.locator('.co-body').innerText();
  ok(/Рейтинг друзей/.test(soonF) && /Собери свою компанию/.test(soonC) && /только в одной компании/.test(soonC) && !/Рейтинг компании/.test(soonC)
      && await C.locator('.co-create').count() === 0 && await C.locator('.co-intro button:has-text("Создать компанию")').count() === 1,
    '1 «Друзья» / «Компания»: рейтинг друзей есть; без компании — «Собери свою компанию», «Создать» / «Вступить», рейтинга компании нет, поле названия скрыто');
  await shot(C, '1_empty');

  // 2. A создаёт и переименовывает
  await companyTab(A);
  await A.click('.co-intro button:has-text("Создать компанию")');
  await A.fill('#co-name', 'Тестовая   компания');
  await A.click('.co-create button[type=submit]');
  await A.waitForSelector('.co-head', { timeout: 15000 });
  await A.click('.co-head .fr-more .fr-ibtn');
  await A.click('.fr-menu .menu-item:has-text("Переименовать")');
  await A.fill('.co-rename input', 'Наша компания');
  await A.click('.co-rename button[type=submit]');
  await A.waitForSelector('.co-name:has-text("Наша компания")', { timeout: 15000 });
  const headA = await A.locator('.co-head').innerText();
  await A.click('.co-body button:has-text("Пригласить участника")');
  await A.waitForSelector('.fr-sheet .co-link', { timeout: 10000 });
  const linkA = await A.locator('.fr-sheet .co-link').innerText();
  ok(/1 из 20 участников/.test(headA) && /ты владелец/.test(headA) && /\?company=[0-9a-f]{16}/.test(linkA), '2 A создал компанию и переименовал; «1 из 20 участников», «ты владелец», ссылка — в окне «Пригласить участника» (видит владелец)');
  await shot(A, '2_owner');

  // 3. A зовёт друга C из списка → C видит приглашение во «Друзьях» → экран с предупреждением → «Вступить»
  await A.waitForSelector('.fr-sheet .fr-row:has-text("' + U.C.name + '") button:has-text("Позвать")', { timeout: 15000 });
  await A.click('.fr-sheet .fr-row:has-text("' + U.C.name + '") button:has-text("Позвать")');
  await A.waitForSelector('.fr-sheet:has-text("Ждём ответа")', { timeout: 15000 });
  await A.keyboard.press('Escape');
  await reload(C);
  await tab(C, 'Друзья');
  await C.click('.fr-tabs button:has-text("Друзья")');
  await C.waitForSelector('.fr-co-note', { timeout: 15000 });
  ok(true, '3 у C во вкладке «Друзья» — «Тебя зовут в компанию»');
  await C.click('.fr-co-note');
  await C.waitForSelector('.co-inv button:has-text("Посмотреть")', { timeout: 15000 });
  await C.click('.co-inv button:has-text("Посмотреть")');
  await C.waitForSelector('.co-join-sheet', { timeout: 10000 });
  const sheetC = await C.locator('.co-join-sheet').innerText();
  await sleep(400); await shot(C, '3_join_invite');
  ok(/Наша компания/.test(sheetC) && /1 из 20/.test(sheetC) && /владелец: Старый друг/.test(sheetC) && /прошлые ответы участников, которые они показали компании/.test(sheetC),
    '3 экран вступления: название, «1 из 20», владелец и предупреждение про прошлые ответы');
  await C.click('.co-join-sheet button:has-text("Вступить")');
  await C.waitForSelector('.co-head:has-text("2 из 20")', { timeout: 15000 });
  ok(true, '3 C вступил по приглашению — «2 из 20»');

  // 4. Ответ A «Компания» через сайт: C видит, D (друг A, не в компании) и B — нет
  await reload(A);
  await tab(A, 'Вопрос');
  await A.waitForSelector('#answer', { timeout: 15000 });
  await A.click('form .fr-vis-btn');
  const menuA = await A.locator('form .fr-vis-menu').innerText();
  await A.click('form .fr-vis-item:has-text("Компания")');
  await A.fill('#answer', 'Ответ A только для компании');
  await A.click('form button[type=submit]');
  await A.waitForSelector('.ans.mine', { timeout: 15000 });
  const vA = (await myAnswer(A, U.A.id) || {}).visibility;
  ok(/Компания/.test(menuA) && vA === 'company', '4 у участника в выборе видимости есть «Компания»; ответ A сохранён как «Компания» (' + vA + ')');
  await tab(C, 'Вопрос');
  await C.waitForSelector('#answer', { timeout: 15000 });
  await C.fill('#answer', 'Ответ C для всех');
  await C.click('form button[type=submit]');
  await C.waitForSelector('#friends .ans', { timeout: 15000 });
  const feedC = await C.locator('#friends').innerText();
  ok(feedC.includes('Ответ A только для компании'), '4 C (в компании) видит ответ A в «Других ответах»');
  await shot(C, '4_feed');
  await answerApi(D, U.D.id, 'Ответ D', 'all');
  await answerApi(B, U.B.id, 'Ответ B', 'all');
  ok(await seeAnswersOf(C, U.A.id) === 1 && await seeAnswersOf(D, U.A.id) === 0 && await seeAnswersOf(B, U.A.id) === 0,
    '4 API: ответ «Компания» видит участник C; друг A вне компании (D) и B — нет');
  await tab(B, 'Профиль');
  await B.waitForSelector('.vis-card .fr-vis-btn', { timeout: 15000 });
  await B.click('.vis-card .fr-vis-btn');
  ok(!/Компания/.test(await B.locator('.vis-card .fr-vis-menu').innerText()), '4 у B (не в компании) в выборе видимости «Компании» нет');

  // 5. D вступает по ссылке: до вступления прошлый ответ не виден, после — виден
  const code = (await rpcv(A, 'my_company')).join_code;
  await D.goto(SITE + '?company=' + code);
  await D.waitForSelector('.co-join-sheet', { timeout: 25000 });
  const sheetD = await D.locator('.co-join-sheet').innerText();
  const before = await seeAnswersOf(D, U.A.id);
  await sleep(400); await shot(D, '5_join_link');
  await D.click('.co-join-sheet button:has-text("Вступить")');
  await D.waitForSelector('.co-head:has-text("3 из 20")', { timeout: 15000 });
  const after = await seeAnswersOf(D, U.A.id);
  await D.waitForSelector('.co-answers .co-ans', { timeout: 15000 });
  const ansD = await D.locator('.co-answers').innerText();
  ok(/прошлые ответы/.test(sheetD) && before === 0 && after === 1 && ansD.includes('Ответ A только для компании'),
    '5 D по ссылке: предупреждение показано; до вступления ответ A не виден, после — виден (и в «Ответах участников»)');
  await shot(D, '5_member');
  const two = await rpcv(D, 'company_create', { p_name: 'Вторая' });
  ok(two && two.err === 'already_in_company', '5 быть в двух компаниях нельзя (' + JSON.stringify(two) + ')');

  // 6. Смена ссылки: старая не работает; B жалуется на компанию с экрана вступления
  await reload(A); await companyTab(A);
  await A.click('.co-head .fr-more .fr-ibtn');
  await A.click('.fr-menu .menu-item:has-text("Поменять ссылку")');
  await sleep(1500);
  const code2 = (await rpcv(A, 'my_company')).join_code;
  const oldP = await rpcv(B, 'company_preview', { p_code: code });
  ok(code2 && code2 !== code && oldP && oldP.err === 'company_not_found', '6 владелец поменял ссылку — старая не работает');
  await B.goto(SITE + '?company=' + code2);
  await B.waitForSelector('.co-join-sheet', { timeout: 25000 });
  await B.click('.co-join-sheet .co-report');
  await B.waitForSelector('.md-reasons', { timeout: 10000 });
  await B.click('.md-reason:has-text("Оскорбления")');
  await B.click('.md-sheet button:has-text("Отправить")');
  await B.waitForSelector('.md-title:has-text("Спасибо")', { timeout: 10000 });
  ok(await seeAnswersOf(B, U.A.id) === 0, '6 B пожаловался на компанию с экрана вступления; сам не вступил — ответ A ему не виден');
  await B.keyboard.press('Escape');

  // 7. Модератор: жалоба на компанию → «Переименовать» → в журнале
  const M = await login(browser, 'M');
  await tab(M, 'Профиль');
  await M.click('.adm-link');   // «Модерация» — раздел «Жалобы» в «Админ»
  await M.click('.adm-tab:has-text("Жалобы")');
  await M.waitForSelector('.md-card:has-text("Компания")', { timeout: 15000 });
  await shot(M, '7_mod');
  await M.locator('.md-card', { hasText: 'Наша компания' }).first().locator('button:has-text("Переименовать")').click();
  await sleep(2000);
  const coName = (await rpcv(A, 'my_company')).name;
  const log = await rpcv(M, 'mod_log', { p_limit: 5 });
  ok(/^Компания №\d+$/.test(coName) && Array.isArray(log) && log.some(x => x.action === 'company_rename'), '7 модератор переименовал компанию (' + coName + '); решение в журнале');

  // 8. «Позвать в игру» и мини-профиль
  await companyTab(C);
  await C.click('.co-play button:has-text("Дурак")');
  await sleep(2500);
  const durak = await C.locator('.game-switch button[aria-pressed="true"]').innerText().catch(() => '');
  ok(/Карты|Дурак/.test(durak) || await C.locator('text=Новая комната').count() > 0, '8 «Позвать в игру» → Дурак: открылся список комнат');
  await companyTab(C);
  ok(await C.locator('.co-body button:has-text("Дуэль")').count() === 0 && !/дуэл/i.test(await C.locator('.co-body').innerText()),
    '8 в компании нет кнопки «Дуэль» и слов про дуэли (дуэли выключены)');
  await C.locator('.co-play').scrollIntoViewIfNeeded();
  await shot(C, '8_play');
  await companyTab(C);
  await C.locator('.co-body .fr-row .fr-who', { hasText: U.D.name }).first().click();
  await C.waitForSelector('.pf-name', { timeout: 10000 });
  ok((await C.locator('.pf-name').innerText()).includes(U.D.name), '8 мини-профиль участника открывается из списка компании');
  await C.keyboard.press('Escape');

  // 9. Владелец A вышел → владелец C; ответ A «Компания» → «Только я»
  await rpcv(D, 'set_answer_visibility', { p_answer: (await myAnswer(D, U.D.id)).id, p_visibility: 'company' });
  await rpcv(C, 'set_answer_visibility', { p_answer: (await myAnswer(C, U.C.id)).id, p_visibility: 'company' });
  await companyTab(A);
  await A.click('.co-head .fr-more .fr-ibtn');
  await A.click('.fr-menu .menu-item:has-text("Выйти из компании")');
  await A.waitForSelector('.co-intro', { timeout: 15000 });
  const cco = await rpcv(C, 'my_company');
  ok(cco && cco.is_owner === true && (await myAnswer(A, U.A.id)).visibility === 'private' && await seeAnswersOf(C, U.A.id) === 0,
    '9 владелец A вышел: владелец — C (вступил раньше D); ответ A стал «Только я», C его больше не видит');

  // 10. C исключает D; D — «Только я»
  await reload(C); await companyTab(C);
  await C.locator('.fr-row', { hasText: U.D.name }).locator('.fr-more .fr-ibtn').click();
  await C.click('.fr-menu .menu-item:has-text("Исключить")');
  await C.waitForSelector('.co-head:has-text("1 из 20")', { timeout: 15000 });
  ok((await myAnswer(D, U.D.id)).visibility === 'private' && (await rpcv(D, 'my_company')) === null, '10 владелец C исключил D: D не в компании, его ответ «Только я»');

  // 11. C выходит последним → компании нет
  await C.click('.co-head .fr-more .fr-ibtn');
  await C.click('.fr-menu .menu-item:has-text("Выйти из компании")');
  await C.waitForSelector('.co-intro', { timeout: 15000 });
  const gone = await rpcv(B, 'company_preview', { p_code: code2 });
  ok((await myAnswer(C, U.C.id)).visibility === 'private' && gone && gone.err === 'company_not_found', '11 последний вышел — компании нет, его ответы «Только я»');
  await shot(C, '11_after');

  console.log('\n' + results.join('\n'));
  console.log(errors.length ? 'Ошибки страницы:\n' + errors.join('\n') : 'Ошибок страницы нет');
  console.log('FAIL-строк: ' + results.filter(r => r.startsWith('FAIL')).length);
  await browser.close();
})().catch(e => { console.log(results.join('\n')); console.log('СЦЕНАРИЙ УПАЛ: ' + e.message); process.exit(1); });
