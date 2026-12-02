// Приглашения по ссылке (01.12), ТОЛЬКО тестовый проект Supabase: настоящий вход, настоящие письма (Ethereal) и база.
// Перед запуском на тестовом проекте: company-reset.sql и app_settings.invite_code_enabled = 'false'.
// Часть 1 (PHASE=1): без ссылки — «Нужно приглашение»; A берёт личную ссылку; новичок регистрируется по ней в одном браузере,
//   подтверждает почту в ДРУГОМ (без localStorage) → «Приглашение от A» → профиль → заявка в друзья A; подсказка «ещё в 2 дня» →
//   ответил — «ещё в 1 день»; по ссылке компании A — регистрация, подтверждение в другом браузере → экран вступления → «Вступить»;
//   у кого уже есть аккаунт (модератор) — «Приглашает тебя в друзья» → «Добавить в друзья».
// Между частями — «второй день» в базе (ответ вчера + invite_check_reward), см. README.
// Часть 2 (PHASE=2): новичок — «Подарок получен», пак в Коллекции; A — «награда выдана · +300», монеты +300; модератор —
//   вкладка «Приглашения», «Отключить награды» → в журнале.
// Запуск: node server.js &   NODE_USE_ENV_PROXY=1 TEST_SUPABASE_URL=… TEST_SUPABASE_KEY=… TS_KEY=1x00000000000000000000AA PHASE=1 node invite-flow.js
const { chromium } = require('playwright');
const fs = require('fs');
const SITE = 'http://localhost:8099/';
const URL_ = process.env.TEST_SUPABASE_URL, KEY = process.env.TEST_SUPABASE_KEY, TS = process.env.TS_KEY || '', PHASE = process.env.PHASE || '1';
if (!URL_ || !KEY || /zbjhayjnxlvmpzxpiktg/.test(URL_)) { console.log('Нужен ТЕСТОВЫЙ проект'); process.exit(1); }
const CONFIG = `window.APP_CONFIG = { SUPABASE_URL: ${JSON.stringify(URL_)}, SUPABASE_KEY: ${JSON.stringify(KEY)}, APP_NAME: 'Вопрос дня',
  SITE_URL: 'http://localhost:8099/', TURNSTILE_SITE_KEY: ${JSON.stringify(TS)}, CONTACT_EMAIL: 'test@example.com' };`;
const STATE = __dirname + '/shots/invite-state.json';
const U = {
  A: { email: 'old-friend@ethereal.email', pass: 'OldFriend-2026', id: '11111111-1111-4111-8111-111111111111', name: 'Старый друг' },
  M: { email: 'admin@test.invalid', pass: 'TestAdmin-12345', id: 'b32760ec-071c-48a0-8468-fa669ea1cb74', name: 'Модератор' }
};
const results = [], errors = [];
const ok = (c, t) => { results.push((c ? 'ok   ' : 'FAIL ') + t); if (!c) console.log('FAIL ' + t); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function rest(path, body) {
  const r = await fetch(URL_ + path, { method: 'POST', headers: { apikey: KEY, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return r.json();
}
async function tokens(email) { const r = await rest('/rest/v1/rpc/_test_tokens', { p_email: email }); return Array.isArray(r) ? r[0] : null; }
const verifyLink = (token) => `${URL_}/auth/v1/verify?token=${token}&type=signup&redirect_to=${encodeURIComponent(SITE + '?auth=signup')}`;
async function ctxNew(browser, who) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, permissions: ['clipboard-read', 'clipboard-write'] });
  await ctx.addInitScript(() => { localStorage.setItem('install-hint-seen', '1'); localStorage.setItem('push-hint-seen', '1'); localStorage.setItem('docs-seen', '2026-12-02'); localStorage.setItem('game-mode', 'sector'); });
  await ctx.route('**/config.js*', r => r.fulfill({ contentType: 'text/javascript', body: CONFIG }));
  const p = await ctx.newPage();
  p.on('pageerror', e => errors.push(who + ': ' + e.message));
  p.on('dialog', d => d.accept());
  return p;
}
async function login(browser, who, email, pass) {
  const p = await ctxNew(browser, who);
  await p.goto(SITE);
  await p.fill('#email', email); await p.fill('#password', pass);
  await p.click('button[type=submit]');
  await p.waitForSelector('.bn-item', { timeout: 25000 });
  return p;
}
const api = (p, fn, arg) => p.evaluate(async ([src, a]) => {
  const sb = window.AppAPI.sb(); const f = new Function('sb', 'a', 'return (async () => {' + src + '})()');
  try { return await f(sb, a); } catch (e) { return { thrown: String(e && e.message || e) }; }
}, [fn, arg]);
const rpcv = (p, name, args) => api(p, `const r = await sb.rpc(a.n, a.x || {}); return r.error ? { err: r.error.message } : r.data;`, { n: name, x: args });
const tab = (p, name) => p.locator('.bn-item', { hasText: name }).click();
// Регистрация по ссылке в браузере reg, «подтверждение почты» — в отдельном браузере conf (без localStorage).
// Письма тестового проекта сейчас не уходят (истёк ящик Ethereal), поэтому настоящий запрос регистрации перехватывается:
// его данные (почта, пароль, data с кодом приглашения) уходят в _test_create_user (test-helpers.sql) — аккаунт с подтверждённой почтой,
// как после письма; дальше чистый браузер входит и попадает на «Почти готово».
async function registerVia(browser, link, email, pass, who) {
  const reg = await ctxNew(browser, who + '-рег');
  let sent = null;
  await reg.route('**/auth/v1/signup**', async route => {
    const body = JSON.parse(route.request().postData() || '{}'); sent = body;
    const uid = await rest('/rest/v1/rpc/_test_create_user', { p_email: body.email, p_password: body.password, p_meta: body.data || {} });
    const now = new Date().toISOString();
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ id: uid, aud: 'authenticated', role: 'authenticated',
      email: body.email, confirmation_sent_at: now, created_at: now, updated_at: now, user_metadata: body.data || {}, app_metadata: { provider: 'email' }, identities: [] }) });
  });
  await reg.goto(link);
  await reg.waitForSelector('#email', { timeout: 20000 });
  await reg.locator('.segment button', { hasText: 'Регистрация' }).click();
  await reg.waitForSelector('#agree', { timeout: 10000 });
  const hint = await reg.locator('form').innerText();
  await reg.fill('#email', email); await reg.fill('#password', pass); await reg.check('#agree');
  await reg.click('button[type=submit]');
  await reg.waitForSelector('h1:text("Проверь почту")', { timeout: 25000 });
  await reg.context().close();
  const conf = await ctxNew(browser, who);
  await conf.goto(SITE);
  await conf.waitForSelector('#email', { timeout: 20000 });
  await conf.fill('#email', email); await conf.fill('#password', pass);
  await conf.click('button[type=submit]');
  await conf.waitForSelector('h1:text("Почти готово")', { timeout: 25000 });
  await conf.waitForSelector('#name', { timeout: 15000 });
  return { page: conf, hint, sent };
}
async function finishJoin(p, name) {
  await p.fill('#name', name);
  await p.locator('.zodiacs .zod').nth(3).click();
  await p.click('form button[type=submit]');
  await p.waitForSelector('.bn-item', { timeout: 25000 });
}

(async () => {
  const browser = await chromium.launch();
  const shot = (p, n) => p.screenshot({ path: __dirname + '/shots/inv_' + n + '.png' });
  const stamp = Date.now().toString(36);

  if (PHASE === '1') {
    // 1. Без ссылки: «Нужно приглашение»; вход как раньше
    const X = await ctxNew(browser, 'X');
    await X.goto(SITE);
    await X.waitForSelector('#email', { timeout: 20000 });
    await X.locator('.segment button', { hasText: 'Регистрация' }).click();
    await X.waitForSelector('.need-inv-title', { timeout: 10000 });
    ok(await X.locator('#email').count() === 0 && /Нужно приглашение от участника/.test(await X.locator('.card').innerText()), '1 без ссылки: «Нужно приглашение от участника», полей регистрации нет');
    await shot(X, '1_need');
    await X.context().close();

    // 2. A: личная ссылка в «Друзьях» и «Пригласить друга»
    const A = await login(browser, 'A', U.A.email, U.A.pass);
    await tab(A, 'Друзья');
    await A.click('.fr-tabs button:has-text("Друзья")');
    await A.click('.fr-invite');
    await A.waitForSelector('.fr-sheet .co-link', { timeout: 15000 });
    const link = (await A.locator('.fr-sheet .co-link').innerText()).trim();
    await A.click('.fr-sheet .inv-share');
    await sleep(800);
    const clip = await A.evaluate(() => navigator.clipboard.readText()).catch(() => '');
    ok(/\?invite=[0-9a-f]{12}$/.test(link) && clip.includes(link), '2 у A — личная ссылка в окне «Пригласи друга»; «Поделиться ссылкой» копирует её с приветствием');
    await A.keyboard.press('Escape');
    await shot(A, '2_my_link');
    const own = await rpcv(A, 'invite_preview', { p_code: link.split('invite=')[1] });
    ok(own && own.me === true, '2 своя ссылка — «это твоя»');

    // 3. Регистрация по личной ссылке, подтверждение почты в другом браузере → «Приглашение от A» → заявка в друзья
    const N = { email: `e2e-inv-${stamp}@ethereal.email`, pass: 'Novichok-2026', name: 'Новичок ' + stamp.slice(-4) };
    const r1 = await registerVia(browser, link, N.email, N.pass, 'N');
    ok(/Тебя пригласили/.test(r1.hint) && r1.sent && r1.sent.data && r1.sent.data.invite === link.split('invite=')[1],
      '3 по ссылке — форма регистрации, «Тебя пригласили»; код приглашения уходит на сервер вместе с регистрацией');
    const joinText = await r1.page.locator('form').innerText();
    ok(/Приглашение от Старый друг/.test(joinText) && await r1.page.locator('#code').count() === 0, '3 вход в другом браузере (без сохранённой ссылки) — «Приглашение от Старый друг», без поля кода');
    await shot(r1.page, '3_join');
    await finishJoin(r1.page, N.name);
    const Np = r1.page;
    const st = await rpcv(Np, 'friend_state', { p_user: U.A.id });
    const prog = await rpcv(Np, 'my_invite_progress');
    ok(st === 'sent' && prog && prog.inviter_name === U.A.name, '3 профиль создан; заявка в друзья A ушла сама; пригласивший — A');
    await tab(Np, 'Вопрос');
    await Np.waitForSelector('.gift-card', { timeout: 15000 });
    ok(/ещё в 2 дня/.test(await Np.locator('.gift-card').innerText()), '3 новичок видит «Ответь на вопрос дня ещё в 2 дня…»');
    await shot(Np, '3_gift');
    await Np.waitForSelector('#answer', { timeout: 15000 });
    await Np.fill('#answer', 'Первый ответ новичка');
    await Np.click('form button[type=submit]');
    await Np.waitForSelector('.fr-vis-sheet', { timeout: 10000 });
    await Np.click('.fr-vis-opt:has-text("Все")');
    await Np.waitForSelector('.ans.mine', { timeout: 15000 });
    await sleep(1500);
    ok(/ещё в 1 день/.test(await Np.locator('.gift-card').innerText()) && /засчитано/.test(await Np.locator('.gift-card').innerText()), '3 ответил — «ещё в 1 день», «Сегодня уже засчитано»');
    const again = await rpcv(Np, 'join_site', { p_name: 'Ещё', p_invite: link.split('invite=')[1] });
    ok(again && /already_joined/.test(again.err || ''), '3 второй раз создать профиль / поменять пригласившего — нельзя');

    // 4. Ссылка компании как приглашение: A создаёт компанию; новичок 2 → экран вступления после подтверждения
    await rpcv(A, 'company_create', { p_name: 'Компания приглашений' });
    const co = await rpcv(A, 'my_company');
    const N2 = { email: `e2e-co-${stamp}@ethereal.email`, pass: 'Novichok-2026', name: 'Ком ' + stamp.slice(-4) };
    const r2 = await registerVia(browser, SITE + '?company=' + co.join_code, N2.email, N2.pass, 'N2');
    ok(/Компания приглашений/.test(await r2.page.locator('form').innerText()) && r2.sent.data.company === co.join_code, '4 по ссылке компании: код компании ушёл на сервер; «Приглашение в компанию «Компания приглашений» от Старый друг»');
    await finishJoin(r2.page, N2.name);
    await r2.page.waitForSelector('.co-join-sheet', { timeout: 20000 });
    const sh = await r2.page.locator('.co-join-sheet').innerText();
    await sleep(400); await shot(r2.page, '4_company_join');
    await r2.page.click('.co-join-sheet button:has-text("Вступить")');
    await r2.page.waitForSelector('.co-head:has-text("2 из 20")', { timeout: 20000 });
    const prog2 = await rpcv(r2.page, 'my_invite_progress');
    ok(/прошлые ответы/.test(sh) && prog2 && prog2.inviter_name === U.A.name, '4 после регистрации — экран вступления с предупреждением → «Вступить»; пригласивший — владелец A');

    // 5. Уже есть аккаунт: модератор открывает ссылку A → «Добавить в друзья», без пригласившего
    const M = await login(browser, 'M', U.M.email, U.M.pass);
    await M.goto(link);
    await M.waitForSelector('.md-sheet:has-text("Приглашает тебя в друзья")', { timeout: 25000 });
    await M.click('.md-sheet button:has-text("Добавить в друзья")');
    await sleep(1500);
    const stM = await rpcv(M, 'friend_state', { p_user: U.A.id });
    const progM = await rpcv(M, 'my_invite_progress');
    ok(stM === 'sent' && progM === null, '5 у кого уже есть аккаунт: «Приглашает тебя в друзья» → заявка; пригласившим A не стал, награды нет');

    fs.writeFileSync(STATE, JSON.stringify({ N, N2, link }));
  } else {
    const s = JSON.parse(fs.readFileSync(STATE, 'utf8'));
    // 6. Новичок: подарок получен, пак в Коллекции
    const Np = await login(browser, 'N', s.N.email, s.N.pass);
    await tab(Np, 'Вопрос');
    await Np.waitForSelector('.gift-card.done', { timeout: 15000 });
    ok(/Подарок получен/.test(await Np.locator('.gift-card').innerText()), '6 новичок: «Подарок получен: пак «Начало»»');
    await shot(Np, '6_gift_done');
    await Np.click('.gift-card button:has-text("В Коллекцию")');
    await sleep(2500);
    ok(await Np.locator('.r-pack, [class*="pack"]').count() > 0, '6 в Коллекции есть пак');
    await shot(Np, '6_collection');
    const rep = await rpcv(Np, 'my_invite_progress');
    ok(rep && rep.rewarded === 1, '6 база: новичку выдан 1 пак, ровно один раз');

    // 7. A: «награда выдана · +300»
    const A = await login(browser, 'A', U.A.email, U.A.pass);
    await tab(A, 'Друзья');
    await A.click('.fr-tabs button:has-text("Друзья")');
    await A.click('.fr-invite');
    await A.waitForSelector('.fr-sheet .inv-list .fr-row', { timeout: 15000 });
    const card = await A.locator('.fr-sheet').innerText();
    ok(/награда получена · \+300/.test(card) && /ждём ответа|ответил 1 день/.test(card), '7 у A в окне «Пригласи друга»: один — «награда получена · +300», второй — «ждём ответа»');
    await shot(A, '7_invites');

    // 8. Модератор: «Приглашения», отключить награды A → журнал
    const M = await login(browser, 'M', U.M.email, U.M.pass);
    await tab(M, 'Профиль');
    await M.click('.adm-link');   // «Модерация» — разделы в «Админ»
    await M.click('.adm-tab:has-text("Приглашения")');
    await M.waitForSelector('.md-inv-row', { timeout: 15000 });
    await shot(M, '8_mod_invites');
    M.removeAllListeners('dialog');
    M.on('dialog', d => d.type() === 'prompt' ? d.accept('проверка') : d.accept());
    await M.locator('.md-inv-row', { hasText: s.N.name }).first().locator('button:has-text("Отключить награды")').click();
    await M.waitForSelector('.md-block-row:has-text("' + U.A.name + '")', { timeout: 15000 });
    const log = await rpcv(M, 'mod_log', { p_limit: 5 });
    const plain = await rpcv(A, 'mod_invites', { p_limit: 5 });
    ok(Array.isArray(log) && log.some(x => x.action === 'invite_block') && plain && /not_moderator/.test(plain.err || ''),
      '8 модератор видит приглашения и отключил награды A (в журнале); обычному участнику список не отдаётся');
    await M.locator('.md-block-row', { hasText: U.A.name }).locator('button:has-text("Вернуть награды")').click();
    await sleep(1500);
  }

  console.log('\n' + results.join('\n'));
  console.log(errors.length ? 'Ошибки страницы:\n' + errors.join('\n') : 'Ошибок страницы нет');
  console.log('FAIL-строк: ' + results.filter(r => r.startsWith('FAIL')).length);
  await browser.close();
})().catch(e => { console.log(results.join('\n')); console.log('СЦЕНАРИЙ УПАЛ: ' + e.message); process.exit(1); });
