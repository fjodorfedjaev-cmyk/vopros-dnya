// Опыт, уровни, рейтинг (01.12), ТОЛЬКО тестовый проект Supabase.
// Перед запуском на тестовом проекте: company-reset.sql и «почти уровень» для B (см. README: xp_add до порога − 10).
// B вписывает «Слово дня» → опыт растёт (+50 × множитель), окно «Уровень N! +X монет», монеты +X ровно один раз, после перезагрузки окна нет;
// Профиль — уровень и шкала; рейтинг среди друзей у A (своя строка выделена, «За неделю» / «За всё время»), рейтинг компании;
// мини-профиль — «Уровень N»; прямые запросы: начислить опыт, записать журнал, поменять настройки — нельзя.
// Запуск: node server.js &   NODE_USE_ENV_PROXY=1 TEST_SUPABASE_URL=… TEST_SUPABASE_KEY=… TS_KEY=1x00000000000000000000AA node xp-flow.js
const { chromium } = require('playwright');
const SITE = 'http://localhost:8099/';
const URL_ = process.env.TEST_SUPABASE_URL, KEY = process.env.TEST_SUPABASE_KEY, TS = process.env.TS_KEY || '';
if (!URL_ || !KEY || /zbjhayjnxlvmpzxpiktg/.test(URL_)) { console.log('Нужен ТЕСТОВЫЙ проект'); process.exit(1); }
const CONFIG = `window.APP_CONFIG = { SUPABASE_URL: ${JSON.stringify(URL_)}, SUPABASE_KEY: ${JSON.stringify(KEY)}, APP_NAME: 'Вопрос дня',
  SITE_URL: 'http://localhost:8099/', TURNSTILE_SITE_KEY: ${JSON.stringify(TS)}, CONTACT_EMAIL: 'test@example.com' };`;
const U = {
  A: { email: 'old-friend@ethereal.email', pass: 'OldFriend-2026', id: '11111111-1111-4111-8111-111111111111', name: 'Старый друг' },
  B: { email: 'b-friend@ethereal.email', pass: 'BFriend-2026', id: '22222222-2222-4222-8222-222222222222', name: 'Друг Б' },
  C: { email: 'c-new@ethereal.email', pass: 'CNew-2026x', id: '33333333-3333-4333-8333-333333333333', name: 'Новичок Ц' }
};
const results = [], errors = [];
const ok = (c, t) => { results.push((c ? 'ok   ' : 'FAIL ') + t); if (!c) console.log('FAIL ' + t); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function login(browser, who) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await ctx.addInitScript(() => { localStorage.setItem('install-hint-seen', '1'); localStorage.setItem('push-hint-seen', '1'); localStorage.setItem('docs-seen', '2026-12-02'); localStorage.setItem('fr-tab', 'friends'); });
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
const api = (p, src, a) => p.evaluate(async ([s, x]) => { const sb = window.AppAPI.sb(); try { return await (new Function('sb', 'a', 'return (async () => {' + s + '})()'))(sb, x); } catch (e) { return { thrown: String(e.message || e) }; } }, [src, a]);
const rpcv = (p, n, x) => api(p, `const r = await sb.rpc(a.n, a.x || {}); return r.error ? { err: r.error.message } : r.data;`, { n, x });
const tab = (p, name) => p.locator('.bn-item', { hasText: name }).click();

(async () => {
  const browser = await chromium.launch();
  const B = await login(browser, 'B');
  const shot = (p, n) => p.screenshot({ path: __dirname + '/shots/xp_' + n + '.png' });

  // 1. Профиль: уровень и шкала
  const x0 = await rpcv(B, 'my_xp');
  const pts0 = await api(B, `const r = await sb.rpc('my_points'); const d = Array.isArray(r.data) ? r.data[0] : r.data; return Number(d.balance);`);
  await tab(B, 'Профиль');
  await B.waitForSelector('#xp-card .xp-bar', { timeout: 15000 });
  const card = await B.locator('#xp-card').innerText();
  ok(new RegExp('Уровень ' + x0.level).test(card) && /до уровня/.test(card), '1 Профиль: «Уровень ' + x0.level + '», шкала и «… до уровня ' + (x0.level + 1) + '»');
  await shot(B, '1_profile');

  // 2. Ответ на вопрос → опыт → новый уровень → окно, монеты один раз
  await tab(B, 'Вопрос');
  await B.click('.day-switch button:has-text("Слово")');
  await B.waitForSelector('#answer', { timeout: 15000 });
  await B.fill('#answer', 'опыт');
  await B.click('form button[type=submit]');
  if (await B.locator('.fr-vis-sheet').count()) await B.click('.fr-vis-opt:has-text("Все")');
  await B.waitForSelector('.lvl-sheet', { timeout: 20000 });
  const sheet = await B.locator('.lvl-sheet').innerText();
  await sleep(400); await shot(B, '2_levelup');
  const x1 = await rpcv(B, 'my_xp');
  const gained = Number(x1.xp) - Number(x0.xp);
  ok(gained >= 50 && x1.level === x0.level + 1 && new RegExp('Уровень ' + x1.level + '!').test(sheet) && sheet.includes('+' + (10 * x1.level)),
    '2 «Слово дня» дало ' + gained + ' опыта; окно «Уровень ' + x1.level + '! +' + 10 * x1.level + '»');
  await B.click('.lvl-sheet button:has-text("Отлично")');
  await sleep(2000);
  const pts1 = await api(B, `const r = await sb.rpc('my_points'); const d = Array.isArray(r.data) ? r.data[0] : r.data; return Number(d.balance);`);
  ok(Math.round(pts1 - pts0) === 50 + 10 * x1.level, '2 монеты: +50 за Слово и +' + 10 * x1.level + ' за уровень (всего ' + Math.round(pts1 - pts0) + ')');
  await B.reload(); await B.waitForSelector('.bn-item', { timeout: 25000 }); await sleep(3500);
  ok(await B.locator('.lvl-sheet').count() === 0 && (await rpcv(B, 'my_xp')).new_levels === null, '2 после «Отлично» и перезагрузки окно больше не появляется');

  // 3. Прямые запросы не дают опыта и не меняют журнал и настройки
  const h1 = await rpcv(B, 'xp_add', { p_user: U.B.id, p_source: 'suggest', p_ref: 'hack', p_amount: 99999 });
  const h2 = await api(B, `const r = await sb.from('xp_events').insert({ user_id: a, source: 'suggest', ref: 'hack', amount: 99999 }); return r.error ? 'нельзя' : 'ВСТАВИЛ';`, U.B.id);
  const h3 = await api(B, `const r = await sb.from('app_settings').update({ value: '99999' }).eq('key', 'xp_question').select(); return r.error ? 'нельзя' : (r.data || []).length;`);
  const h4 = await api(B, `const r = await sb.from('xp_state').select('*'); return r.error ? 'нельзя' : (r.data || []).length;`);
  ok(h1 && h1.err && h2 === 'нельзя' && (h3 === 'нельзя' || h3 === 0) && (h4 === 'нельзя' || h4 === 0), '3 прямые запросы: начислить опыт, записать журнал, поменять настройки, прочитать чужой опыт — нельзя');

  // 4. Рейтинг среди друзей у A: своя строка выделена, режимы
  const A = await login(browser, 'A');
  await tab(A, 'Друзья');
  await A.click('.fr-tabs button:has-text("Друзья")');
  await A.waitForSelector('.rt-card .rt-row', { timeout: 15000 });
  await A.locator('.rt-card').scrollIntoViewIfNeeded();
  const week = await A.locator('.rt-card').innerText();
  const meRow = await A.locator('.rt-card .rt-row.me').innerText();
  await shot(A, '4_rating_week');
  await A.click('.rt-card .rt-seg button:has-text("За всё время")');
  await sleep(1500);
  const all = await A.locator('.rt-card').innerText();
  const rt = await rpcv(A, 'xp_rating', { p_scope: 'friends', p_period: 'all' });
  const names = (rt.items || []).map(r => r.name);
  ok(/Рейтинг среди друзей/.test(week) && /ты/.test(meRow) && names.includes(U.B.name) && names.includes(U.A.name) && /За всё время/.test(all),
    '4 у A рейтинг друзей: ' + names.join(', ') + '; своя строка выделена; «За неделю» / «За всё время»');
  const bad = await rpcv(A, 'xp_rating', { p_scope: 'everyone', p_period: 'all' });
  ok(bad && bad.err === 'bad_scope', '4 общего рейтинга всех участников нет (bad_scope)');

  // 5. Рейтинг компании: A создаёт компанию, зовёт C
  await rpcv(A, 'company_create', { p_name: 'Рейтинговая' });
  await rpcv(A, 'company_invite', { p_user: U.C.id });
  const C = await login(browser, 'C');
  const co = (await rpcv(C, 'my_company_invites'))[0];
  await rpcv(C, 'company_invite_accept', { p_company: co.company_id });
  await A.reload(); await A.waitForSelector('.bn-item', { timeout: 25000 });
  await tab(A, 'Друзья');
  await A.click('.fr-tabs button:has-text("Компания")');
  await A.waitForSelector('.co-body .rt-card .rt-row', { timeout: 15000 });
  const crt = await rpcv(A, 'xp_rating', { p_scope: 'company', p_period: 'all' });
  const cnames = (crt.items || []).map(r => r.name).sort().join(', ');
  ok(cnames === [U.A.name, U.C.name].sort().join(', ') && !cnames.includes(U.B.name), '5 рейтинг компании — только участники: ' + cnames);
  await A.locator('.co-body .rt-card').scrollIntoViewIfNeeded();
  await shot(A, '5_rating_company');

  // 6. Мини-профиль: уровень
  await A.locator('.co-body .rt-card .rt-row .fr-who', { hasText: U.C.name }).first().click();
  await A.waitForSelector('.pf-name', { timeout: 10000 });
  await sleep(1500);
  ok(/Уровень \d+/.test(await A.locator('.pf-meta').innerText().catch(() => '')), '6 мини-профиль показывает «Уровень N»');
  await A.keyboard.press('Escape');
  await rpcv(A, 'company_leave'); await rpcv(C, 'company_leave');

  console.log('\n' + results.join('\n'));
  console.log(errors.length ? 'Ошибки страницы:\n' + errors.join('\n') : 'Ошибок страницы нет');
  console.log('FAIL-строк: ' + results.filter(r => r.startsWith('FAIL')).length);
  await browser.close();
})().catch(e => { console.log(results.join('\n')); console.log('СЦЕНАРИЙ УПАЛ: ' + e.message); process.exit(1); });
