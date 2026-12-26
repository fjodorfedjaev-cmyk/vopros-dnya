// Модерация через сайт и прямые запросы к API (30.11), ТОЛЬКО тестовый проект Supabase.
// Трое: A (old-friend@ethereal.email), B (b-friend@ethereal.email), M — модератор (admin@test.invalid).
// Блокировка из мини-профиля → ответы не видны в обе стороны, B не может вызвать A на дуэль → «Блокировки» → разблокировать;
// жалоба из меню ответа (нажатие на ответ) → «Спасибо, мы посмотрим»; обычный человек не читает жалобы/журнал/модераторов и не делает себя модератором;
// модератор: «Модерация» → жалоба (видно, кто пожаловался) → «Скрыть» (виден только автору) → «Решённые» → «Вернуть»;
// «Предупредить» → у A окно при входе → «Понятно»; «Ограничить» → A не пишет комментарии, не создаёт комнату, ответ скрыт; снять ограничение.
// Запуск: node server.js &   NODE_USE_ENV_PROXY=1 TEST_SUPABASE_URL=… TEST_SUPABASE_KEY=… TS_KEY=1x00000000000000000000AA node moderation-flow.js
const { chromium } = require('playwright');
const SITE = 'http://localhost:8099/';
const URL_ = process.env.TEST_SUPABASE_URL, KEY = process.env.TEST_SUPABASE_KEY, TS = process.env.TS_KEY || '';
if (!URL_ || !KEY || /zbjhayjnxlvmpzxpiktg/.test(URL_)) { console.log('Нужен ТЕСТОВЫЙ проект (TEST_SUPABASE_URL, TEST_SUPABASE_KEY)'); process.exit(1); }
const CONFIG = `window.APP_CONFIG = { SUPABASE_URL: ${JSON.stringify(URL_)}, SUPABASE_KEY: ${JSON.stringify(KEY)}, APP_NAME: 'Вопрос дня',
  SITE_URL: 'http://localhost:8099/', TURNSTILE_SITE_KEY: ${JSON.stringify(TS)}, CONTACT_EMAIL: 'test@example.com' };`;
const USERS = {
  A: { email: 'old-friend@ethereal.email', pass: 'OldFriend-2026', id: '11111111-1111-4111-8111-111111111111', name: 'Старый друг' },
  B: { email: 'b-friend@ethereal.email', pass: 'BFriend-2026', id: '22222222-2222-4222-8222-222222222222', name: 'Друг Б' },
  M: { email: 'admin@test.invalid', pass: 'TestAdmin-12345', id: 'b32760ec-071c-48a0-8468-fa669ea1cb74', name: 'Модератор' }
};
const results = [], errors = [];
const ok = (c, t) => { results.push((c ? 'ok   ' : 'FAIL ') + t); if (!c) console.log('FAIL ' + t); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function login(browser, who) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await ctx.addInitScript(() => { localStorage.setItem('install-hint-seen', '1'); localStorage.setItem('push-hint-seen', '1'); localStorage.setItem('docs-seen', '2026-12-02'); });
  await ctx.route('**/config.js*', r => r.fulfill({ contentType: 'text/javascript', body: CONFIG }));
  const p = await ctx.newPage();
  p.on('pageerror', e => errors.push(who + ': ' + e.message));
  await p.goto(SITE);
  await p.fill('#email', USERS[who].email); await p.fill('#password', USERS[who].pass);
  await p.click('button[type=submit]');
  await p.waitForSelector('.bn-item', { timeout: 25000 });
  p.who = who;
  return p;
}
// Прямой запрос к API от имени вошедшего (тот же supabase-js и токен, что у сайта)
const api = (p, fn, arg) => p.evaluate(async ([src, a]) => {
  const sb = window.AppAPI.sb(); const f = new Function('sb', 'a', 'return (async () => {' + src + '})()');
  try { return await f(sb, a); } catch (e) { return { thrown: String(e && e.message || e) }; }
}, [fn, arg]);
const errOf = r => (r && r.error && (r.error.message || r.error.code)) || '';
async function reload(p) { await p.reload(); await p.waitForSelector('.bn-item', { timeout: 25000 }); }
async function toProfile(p) { await p.locator('.bn-item', { hasText: 'Профиль' }).click(); await p.waitForSelector('.sect-title'); }

(async () => {
  const browser = await chromium.launch();
  const A = await login(browser, 'A'), B = await login(browser, 'B'), M = await login(browser, 'M');
  const shot = (p, n) => p.screenshot({ path: __dirname + '/shots/mod_' + n + '.png' });

  // Подготовка: A и B отвечают на вопрос дня (прямо через API своим токеном)
  const answer = (p, body) => api(p, `const q = await sb.rpc('ensure_today_question'); const d = (Array.isArray(q.data) ? q.data[0] : q.data).q_day;
     const r = await sb.from('answers').upsert({ user_id: (await sb.auth.getUser()).data.user.id, day: d, kind: 'question', body: a, visibility: 'all', updated_at: new Date().toISOString() }, { onConflict: 'user_id,day,kind' });
     return { day: d, err: r.error && r.error.message };`, body);
  const dA = await answer(A, 'Ответ A для проверки модерации'); await answer(B, 'Ответ B для проверки модерации');
  const seeAnswer = (p, uid) => api(p, `const r = await sb.from('answers').select('id, body').eq('user_id', a.uid).eq('day', a.day).eq('kind', 'question'); return (r.data || []).length;`, { uid, day: dA.day });
  ok(await seeAnswer(B, USERS.A.id) === 1 && await seeAnswer(A, USERS.B.id) === 1, '0 до блокировки A и B видят ответы друг друга');

  // 1. A блокирует B из мини-профиля (имя в ленте → «Заблокировать» → подтвердить)
  await reload(A);
  await A.waitForSelector('.ans-who', { timeout: 15000 });
  await A.locator('.ans .ans-who', { hasText: USERS.B.name }).first().click();
  await A.waitForSelector('.pf-mod button:has-text("Заблокировать")', { timeout: 15000 });
  await shot(A, '1_profile');
  await A.click('.pf-mod button:has-text("Заблокировать")');
  await A.waitForSelector('.md-sheet .btn.danger');
  await shot(A, '2_block_confirm');
  await A.click('.md-sheet .btn.danger');
  await sleep(2500);
  ok(await A.locator('.ans .ans-who', { hasText: USERS.B.name }).count() === 0, '1 A заблокировал B из мини-профиля — ответ B пропал из ленты A');
  ok(await seeAnswer(B, USERS.A.id) === 0 && await seeAnswer(A, USERS.B.id) === 0, '1 API: после блокировки ответы не видны в обе стороны');
  const duel = await api(B, `const r = await sb.rpc('duel_create', { p_opponent: a, p_stake: 10 }); return r.error ? r.error.message : 'created';`, USERS.A.id);
  ok(duel === 'user_unavailable' || duel === 'duels_off', '1 API: B не может вызвать A на дуэль (' + duel + '; с 01.12 дуэли выключены — duels_off)');
  const room = await api(B, `const r = await sb.rpc('durak_create', { p_stake: 10 }); return r.data || r.error.message;`);
  const join = await api(A, `const r = await sb.rpc('durak_join', { p_room: a }); return r.error ? r.error.message : 'joined';`, room);
  const listed = await api(A, `const r = await sb.rpc('durak_list'); return (r.data || []).some(x => x.id === a);`, room);
  ok(join === 'room_unavailable' && !listed, '1 API: в комнату B войти нельзя, в списке её у A нет');
  await api(B, `return await sb.rpc('durak_leave', { p_room: a });`, room);
  const prof = await api(B, `const r = await sb.from('profiles').select('id').eq('id', a); return (r.data || []).length;`, USERS.A.id);
  ok(prof === 0, '1 API: профиль A для B не виден');

  // 2. «Блокировки» в Профиле → «Разблокировать»
  await toProfile(A);
  await A.waitForSelector('.md-blocks-card .md-block-row', { timeout: 15000 });
  await shot(A, '3_blocks');
  ok((await A.locator('.md-blocks-card').innerText()).includes(USERS.B.name), '2 в Профиле → «Блокировки» есть B');
  await A.click('.md-blocks-card button:has-text("Разблокировать")');
  await A.waitForSelector('.md-blocks-card :text("Ты никого не блокировал")', { timeout: 15000 });
  ok(await seeAnswer(A, USERS.B.id) === 1, '2 разблокировал — ответ B снова виден');

  // 3. B жалуется на ответ A через меню ответа
  await reload(B);
  await B.waitForSelector('.ans.atap .ans-body', { timeout: 15000 });
  const card = B.locator('.ans', { hasText: USERS.A.name }).first();
  await card.locator('.ans-body').click();
  await B.click('.amenu .menu-item:has-text("Пожаловаться")');
  await B.waitForSelector('.md-sheet .md-reason');
  await B.locator('.md-reason', { hasText: 'Оскорбления' }).click();
  await B.fill('#rep-note', 'Проверка жалобы');
  await shot(B, '4_report');
  await B.click('.md-sheet .btn.primary');
  await B.waitForSelector('.md-sheet h2:text("Спасибо, мы посмотрим")', { timeout: 15000 });
  ok(true, '3 жалоба из меню ответа → «Спасибо, мы посмотрим»');
  await B.click('.md-sheet .btn.primary');

  // 4. Обычный человек не читает жалобы, журнал, модераторов; модератором себя не сделать
  const peek = await api(B, `const out = [];
    for (const t of ['reports', 'moderation_log', 'moderators', 'user_blocks', 'user_warnings', 'user_restrictions']) { const r = await sb.from(t).select('*').limit(1); out.push(t + ':' + (r.error ? 'закрыто' : (r.data || []).length)); }
    const i = await sb.from('moderators').insert({ user_id: a }); out.push('insert:' + (i.error ? 'закрыто' : 'ОТКРЫТО'));
    const m = await sb.rpc('mod_reports', { p_status: 'open' }); out.push('mod_reports:' + (m.error ? m.error.message : 'ОТКРЫТО'));
    const l = await sb.rpc('mod_log', { p_limit: 5 }); out.push('mod_log:' + (l.error ? l.error.message : 'ОТКРЫТО'));
    return out.join(' ');`, USERS.B.id);
  ok(!/ОТКРЫТО|:\d/.test(peek), '4 API: B не читает жалобы, журнал, модераторов, блокировки; себя модератором не сделать (' + peek + ')');
  ok(await B.locator('button:has-text("Модерация")').count() === 0 && await B.locator('.adm-link').count() === 0, '4 у B в Профиле нет ни «Модерации», ни «Админ»');
  // A (на кого жаловались) — ничего не видит о жалобе
  const aSees = await api(A, `const w = await sb.rpc('my_warnings'); const r = await sb.from('reports').select('*'); return JSON.stringify({ w: w.data, r: r.error ? 'закрыто' : r.data });`);
  ok(aSees === JSON.stringify({ w: [], r: 'закрыто' }), '4 тот, на кого пожаловались, ничего не видит о жалобе');

  // 5. Модератор: «Модерация» → жалоба (видно, кто пожаловался) → «Скрыть»
  await toProfile(M);
  await M.click('.adm-link'); await M.click('.adm-tab:has-text("Жалобы")');   // «Модерация» — раздел «Жалобы» в «Админ»
  await M.waitForSelector('.md-card', { timeout: 15000 });
  const c1 = M.locator('.md-card', { hasText: 'Проверка жалобы' }).first();
  const t1 = await c1.innerText();
  ok(t1.includes('Пожаловался: ' + USERS.B.name) && t1.includes('Ответ A для проверки модерации') && t1.includes(USERS.A.name), '5 модератор видит жалобу: на кого, кто пожаловался, копию текста');
  await shot(M, '5_queue');
  await c1.locator('.md-dnote').fill('проверка: скрыть');
  await c1.locator('button:has-text("Скрыть")').click();
  await sleep(2000);
  ok(await seeAnswer(B, USERS.A.id) === 0, '5 «Скрыть» — B больше не видит ответ A');
  await reload(A);
  ok(await A.locator('.hidden-note').count() === 1, '5 A видит свой ответ с пометкой «Скрыт: видят только ты и модератор»');
  await shot(A, '6_hidden_own');

  // 6. «Решённые» → «Вернуть»
  await M.click('.md-sub button:has-text("Решённые")');
  await M.waitForSelector('.md-card button:has-text("Вернуть")', { timeout: 15000 });
  await M.locator('.md-card button:has-text("Вернуть")').first().click();
  await sleep(2000);
  ok(await seeAnswer(B, USERS.A.id) === 1, '6 «Вернуть» — ответ A снова виден B');

  // 7. Жалоба на профиль A → «Предупредить» → у A окно при входе → «Понятно»
  const rp = await api(B, `const r = await sb.rpc('report_content', { p_kind: 'profile', p_target: a, p_reason: 'spam', p_note: null }); return r.error ? r.error.message : r.data;`, USERS.A.id);
  await M.click('.md-sub button:has-text("Открытые")');
  await M.waitForSelector('.md-card', { timeout: 15000 });
  const c2 = M.locator('.md-card', { hasText: 'Профиль на момент жалобы' }).first();
  await c2.locator('button:has-text("Предупредить")').click();
  await c2.locator('.md-warnbox textarea').fill('Будь аккуратнее, пожалуйста');
  await c2.locator('button:has-text("Отправить предупреждение")').click();
  await sleep(2000);
  await reload(A);
  await A.waitForSelector('.md-sheet .md-warn-text', { timeout: 15000 });
  const wt = await A.locator('.md-warn-text').innerText();
  await shot(A, '7_warning');
  await A.click('.md-sheet button:has-text("Понятно")');
  await sleep(1500);
  await reload(A); await sleep(1500);
  ok(rp === 'ok' && wt === 'Будь аккуратнее, пожалуйста' && await A.locator('.md-warn-text').count() === 0, '7 предупреждение: A видит сообщение при входе, после «Понятно» — больше нет');

  // 8. Ограничить A (через жалобу на комментарий) → не пишет комментарии, не создаёт комнату, ответ скрыт сразу
  const myB = await api(B, `const r = await sb.from('answers').select('id').eq('user_id', a.b).eq('day', a.day).eq('kind', 'question'); return r.data[0].id;`, { b: USERS.B.id, day: dA.day });
  const cm = await api(A, `const r = await sb.from('comments').insert({ answer_id: a.ans, user_id: a.me, body: 'Комментарий A' }).select('id').single(); return r.data ? r.data.id : r.error.message;`, { ans: myB, me: USERS.A.id });
  await api(B, `return await sb.rpc('report_content', { p_kind: 'comment', p_target: String(a), p_reason: 'abuse', p_note: 'для ограничения' });`, cm);
  await M.click('.md-sub button:has-text("Решённые")'); await M.click('.md-sub button:has-text("Открытые")');
  await M.waitForSelector('.md-card:has-text("для ограничения")', { timeout: 15000 });
  await M.locator('.md-card', { hasText: 'для ограничения' }).locator('button:has-text("Ограничить")').click();
  await sleep(2000);
  const rc = await api(A, `const r = await sb.from('comments').insert({ answer_id: a.ans, user_id: a.me, body: 'нельзя' }); return r.error ? 'нельзя' : 'МОЖНО';`, { ans: myB, me: USERS.A.id });
  const rr = await api(A, `const r = await sb.rpc('durak_create', { p_stake: 10 }); return r.error ? r.error.message : 'МОЖНО';`);
  const rn = await api(A, `const r = await sb.from('profiles').update({ display_name: 'Взлом' }).eq('id', a).select('id'); return (r.data || []).length;`, USERS.A.id);
  const rf = await api(A, `const q = await sb.rpc('ensure_today_fill'); const d = (Array.isArray(q.data) ? q.data[0] : q.data).q_day;
     const r = await sb.from('answers').upsert({ user_id: a, day: d, kind: 'fill', body: 'слово', updated_at: new Date().toISOString() }, { onConflict: 'user_id,day,kind' }).select('hidden_at'); return r.data && r.data[0] && r.data[0].hidden_at ? 'скрыт' : (r.error ? r.error.message : 'виден');`, USERS.A.id);
  ok(rc === 'нельзя' && rr === 'restricted' && rn === 0 && rf === 'скрыт', '8 ограниченный A: комментарий — нельзя, комната — «restricted», имя — нельзя, новый ответ — сразу скрыт');
  await reload(A); await toProfile(A);
  ok(await A.locator('.restricted-note').count() === 1, '8 у A в Профиле — «Аккаунт ограничен модератором»');
  await shot(A, '8_restricted');

  // 9. Снять ограничение; журнал решений
  await M.click('.adm-tab:has-text("Журнал решений")');
  await M.waitForSelector('button:has-text("Снять ограничение")', { timeout: 15000 });
  await M.click('button:has-text("Снять ограничение")');
  await sleep(1500);
  const rc2 = await api(A, `const r = await sb.from('comments').insert({ answer_id: a.ans, user_id: a.me, body: 'теперь можно' }); return r.error ? r.error.message : 'можно';`, { ans: myB, me: USERS.A.id });
  await M.click('.adm-tab:has-text("Журнал решений")');
  await M.waitForSelector('.md-log-row', { timeout: 15000 });
  const log = await M.locator('.md-body').first().innerText();
  await shot(M, '9_log');
  ok(rc2 === 'можно' && ['Скрыто', 'Возвращено', 'Предупреждение', 'Ограничен', 'Ограничение снято'].every(w => log.includes(w)), '9 ограничение снято; в журнале — все решения');

  console.log('\n' + results.join('\n'));
  console.log(errors.length ? 'Ошибки страницы:\n' + errors.join('\n') : 'Ошибок страницы нет');
  console.log('FAIL-строк: ' + results.filter(r => r.startsWith('FAIL')).length);
  await browser.close();
})().catch(e => { console.log(results.join('\n')); console.log('СЦЕНАРИЙ УПАЛ: ' + e.message); process.exit(1); });
