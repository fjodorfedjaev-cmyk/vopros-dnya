// Друзья и видимость ответов (30.11), ТОЛЬКО тестовый проект Supabase. Сайт + прямые запросы к API.
// A, B — старые участники (вступили до legacy_cutoff), C — новый (c-new@ethereal.email). У A и B уже есть ответы на сегодня (legacy).
// Меню «Вопрос · Игры · Коллекция · Друзья · Профиль», Казино — в «Играх»; новый C не видит старые ответы (лента и API);
// первый ответ C — окно «Кто увидит твой ответ» → «Только друзья»; B ищет C по номеру → заявка → C принимает → B видит ответ C;
// поиск по части имени не ищет, список всех профилей не получить; «Видят: … ▾» у своего ответа; «Только я» — не виден другу
// и не в «Уже ответили»; кнопка в мини-профиле — «Вы друзья»; блокировка удаляет дружбу.
// Запуск: node server.js &   NODE_USE_ENV_PROXY=1 TEST_SUPABASE_URL=… TEST_SUPABASE_KEY=… TS_KEY=1x00000000000000000000AA node friends-flow.js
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
  await ctx.addInitScript(() => { localStorage.setItem('install-hint-seen', '1'); localStorage.setItem('push-hint-seen', '1'); localStorage.setItem('docs-seen', '2026-12-02'); localStorage.setItem('game-mode', 'sector'); });
  await ctx.route('**/config.js*', r => r.fulfill({ contentType: 'text/javascript', body: CONFIG }));
  const p = await ctx.newPage();
  p.on('pageerror', e => errors.push(who + ': ' + e.message));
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
const seeAnswersOf = (p, uid) => api(p, `const q = await sb.rpc('ensure_today_question'); const d = (Array.isArray(q.data) ? q.data[0] : q.data).q_day;
  const r = await sb.from('answers').select('id').eq('user_id', a).eq('day', d).eq('kind', 'question'); return (r.data || []).length;`, uid);

(async () => {
  const browser = await chromium.launch();
  const A = await login(browser, 'A'), B = await login(browser, 'B'), C = await login(browser, 'C');
  const shot = (p, n) => p.screenshot({ path: __dirname + '/shots/fr_' + n + '.png' });

  // 1. Меню и Казино в «Играх»
  const labels = (await C.locator('.bn-label').allInnerTexts()).join(' · ');
  ok(labels === 'Вопрос · Игры · Коллекция · Друзья · Профиль', '1 нижнее меню: ' + labels);
  await tab(C, 'Игры');
  await C.click('.game-switch button:has-text("Казино")');
  await C.waitForSelector('.game-switch button[aria-pressed="true"]:has-text("Казино")');
  await sleep(800);
  ok(await C.locator('.casino, .cs, [class*="casino"]').count() > 0, '1 Казино открывается внутри «Игр»');
  await shot(C, '1_casino');

  // 2. Новый C не видит старые ответы A и B — ни в «Уже ответили», ни прямым запросом
  ok(await seeAnswersOf(C, U.A.id) === 0 && await seeAnswersOf(C, U.B.id) === 0, '2 API: новый C не видит старые ответы A и B');
  ok(await seeAnswersOf(B, U.A.id) === 1, '2 API: старый B видит старый ответ A');
  const who = await api(C, `const q = await sb.rpc('ensure_today_question'); const d = (Array.isArray(q.data) ? q.data[0] : q.data).q_day;
    const r = await sb.rpc('who_answered', { p_day: d, p_kind: 'question' }); return (r.data || []).length;`);
  ok(who === 0, '2 «Уже ответили» у C — 0 (старые ответы ему не видны)');

  // 3. Первый ответ C: окно «Кто увидит твой ответ?» → «Только друзья»
  await tab(C, 'Вопрос');
  await C.waitForSelector('#answer', { timeout: 15000 });
  await C.fill('#answer', 'Ответ нового участника C');
  await C.click('form button[type=submit]');
  await C.waitForSelector('.fr-vis-sheet', { timeout: 10000 });
  await shot(C, '2_first_choice');
  await C.click('.fr-vis-opt:has-text("Только друзья")');
  await C.waitForSelector('.ans.mine', { timeout: 15000 });
  const vC = await api(C, `const r = await sb.from('answers').select('visibility').eq('user_id', a).eq('kind', 'question').order('id', { ascending: false }).limit(1); return r.data[0].visibility;`, U.C.id);
  ok(vC === 'friends', '3 первый ответ: окно выбора → «Только друзья» сохранено (' + vC + ')');
  ok(/Видят: Только друзья/.test(await C.locator('.ans.mine').innerText()), '3 на своём ответе — «Видят: Только друзья ▾»');
  const otherFeed = await C.locator('#friends').innerText();
  ok(!otherFeed.includes('Ответ A для проверки') && !otherFeed.includes('Ответ B для проверки'), '3 в ленте C нет старых ответов A и B');
  ok(await seeAnswersOf(B, U.C.id) === 0, '3 API: B (не друг) не видит ответ C «Только друзья»');

  // 4. Поиск: по части имени — нет; список всех профилей не получить; по номеру — находит
  const part = await api(B, `const r = await sb.rpc('find_member', { p_query: 'Новичок' }); return r.error ? r.error.message : 'НАШЁЛ';`);
  const all = await api(C, `const r = await sb.from('profiles').select('id'); return (r.data || []).length;`);
  ok(part === 'search_format' && all === 1, '4 по части имени не ищет (' + part + '); новый C видит только себя в профилях (' + all + ')');
  const tagC = await api(C, `const r = await sb.rpc('my_profile_extra'); return r.data.tag;`);
  await tab(B, 'Друзья');
  await B.waitForSelector('#fr-q', { timeout: 15000 });
  await B.fill('#fr-q', U.C.name + '#' + tagC);
  await B.click('.fr-search button[type=submit]');
  await B.waitForSelector('.fr-search .fr-row', { timeout: 15000 });
  await shot(B, '3_search');
  await B.click('.fr-search .fr-row button:has-text("Добавить в друзья")');
  await sleep(1500);
  const st1 = await api(B, `const r = await sb.rpc('friend_state', { p_user: a }); return r.data;`, U.C.id);
  ok(st1 === 'sent', '4 B нашёл C по номеру и отправил заявку (' + st1 + ')');

  // 5. C принимает во вкладке «Друзья» → B видит ответ C
  await tab(C, 'Друзья');
  await C.waitForSelector('.fr-sect:has-text("Заявки в друзья") button:has-text("Принять")', { timeout: 15000 });
  await shot(C, '4_incoming');
  await C.click('.fr-sect:has-text("Заявки в друзья") button:has-text("Принять")');
  await C.waitForSelector('.fr-sect:has-text("Мои друзья · 1")', { timeout: 15000 });
  ok(await seeAnswersOf(B, U.C.id) === 1 && await seeAnswersOf(A, U.C.id) === 0, '5 после «Принять»: B (друг) видит ответ C, A (не друг) — нет');

  // 6. B делает свой старый ответ «Все» → C видит его в ленте, в группе «Друзья»
  await tab(B, 'Вопрос');
  await B.waitForSelector('.ans.mine .fr-vis-btn', { timeout: 15000 });
  await B.click('.ans.mine .fr-vis-btn');
  await B.click('.ans.mine .fr-vis-item:has-text("Все")');
  await sleep(1500);
  await reload(C);
  await tab(C, 'Вопрос');
  await C.waitForSelector('#friends .ans', { timeout: 15000 });
  const feedC = await C.locator('#friends').innerText();
  await shot(C, '5_feed');
  ok(feedC.includes('Ответ B для проверки') && !feedC.includes('Ответ A для проверки') && /Другие ответы/i.test(feedC), '6 B поменял старый ответ на «Все» — C видит его в «Других ответах», ответ A — нет');

  // 7. Мини-профиль: «Вы друзья»
  await C.locator('#friends .ans .ans-who', { hasText: U.B.name }).first().click();
  await C.waitForSelector('.fr-pbtn', { timeout: 10000 });
  await sleep(1200);
  ok((await C.locator('.fr-pbtn').innerText()).includes('Вы друзья'), '7 мини-профиль B у C: «✓ Вы друзья»');
  await C.keyboard.press('Escape');

  // 8. «Только я» — друг не видит, в «Уже ответили» нет
  await C.click('.ans.mine .fr-vis-btn');
  await C.click('.ans.mine .fr-vis-item:has-text("Только я")');
  await sleep(1500);
  const whoB = await api(B, `const q = await sb.rpc('ensure_today_question'); const d = (Array.isArray(q.data) ? q.data[0] : q.data).q_day;
    const r = await sb.rpc('who_answered', { p_day: d, p_kind: 'question' }); return (r.data || []).some(x => x.user_id === a);`, U.C.id);
  const prof = await api(B, `const r = await sb.rpc('member_profile', { p_user: a }); return r.data && r.data.answered_today;`, U.C.id);
  ok(await seeAnswersOf(B, U.C.id) === 0 && !whoB && !prof, '8 «Только я»: друг B не видит ответ, нет в «Уже ответили», «Сегодня: ответ есть» не горит');

  // 9. Блокировка удаляет дружбу
  await api(C, `return await sb.rpc('block_user', { p_user: a });`, U.B.id);
  const fr = await api(B, `const r = await sb.rpc('my_friends'); return (r.data || []).length;`);
  const st2 = await api(B, `const r = await sb.rpc('friend_request', { p_user: a }); return r.error ? r.error.message : r.data;`, U.C.id);
  ok(fr === 0 && st2 === 'friend_unavailable', '9 блокировка удалила дружбу; заявку заблокировавшему не отправить (' + st2 + ')');
  await api(C, `return await sb.rpc('unblock_user', { p_user: a });`, U.B.id);

  // 10. Профиль: «Мои ответы» — видимость по умолчанию и номер
  await tab(C, 'Профиль');
  await C.waitForSelector('.vis-card', { timeout: 15000 });
  ok((await C.locator('.vis-card').innerText()).includes('#' + tagC), '10 в Профиле — «Мои ответы» и мой номер');
  await shot(C, '6_profile');

  console.log('\n' + results.join('\n'));
  console.log(errors.length ? 'Ошибки страницы:\n' + errors.join('\n') : 'Ошибок страницы нет');
  console.log('FAIL-строк: ' + results.filter(r => r.startsWith('FAIL')).length);
  await browser.close();
})().catch(e => { console.log(results.join('\n')); console.log('СЦЕНАРИЙ УПАЛ: ' + e.message); process.exit(1); });
