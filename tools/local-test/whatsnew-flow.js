// «Что нового» (02.12.2026), ТОЛЬКО тестовый проект Supabase. Перед запуском — whatsnew-reset.sql.
// 1) B (нынешний участник): C присылает заявку → плашки по очереди: заявка → «Мы переписали Правила…» → «Что нового: N обновлений»;
//    окно: даты новые сверху, сразу 5 записей, «Показать ещё», «Понятно» — плашки нет, после перезагрузки и на другом устройстве — тоже.
// 2) D: × на плашке — до следующего входа (после перезагрузки снова есть). Потом D «как новичок» (всё просмотрено) — плашки нет;
//    M (админ) добавляет запись через «Админ» → «Что нового» (предпросмотр), D после перезагрузки видит её — так же, как в предпросмотре.
// 3) Больше 30 пропущенных: в окне 30 (5 + «Показать ещё (25)») и «И ещё N более старых обновлений».
// 4) Прямые запросы B: не создать, не изменить, не скрыть, не удалить, не прочитать список админа и таблицы, не отметить за другого;
//    скрытая запись людям не приходит. В конце тестовые записи удаляются.
const { chromium } = require('playwright');
const SITE = 'http://localhost:8099/';
const URL_ = process.env.TEST_SUPABASE_URL, KEY = process.env.TEST_SUPABASE_KEY, TS = process.env.TS_KEY || '';
if (!URL_ || !KEY || /zbjhayjnxlvmpzxpiktg/.test(URL_)) { console.log('Нужен ТЕСТОВЫЙ проект'); process.exit(1); }
const CONFIG = `window.APP_CONFIG = { SUPABASE_URL: ${JSON.stringify(URL_)}, SUPABASE_KEY: ${JSON.stringify(KEY)}, APP_NAME: 'Вопрос дня',
  SITE_URL: 'http://localhost:8099/', TURNSTILE_SITE_KEY: ${JSON.stringify(TS)}, CONTACT_EMAIL: 'support@vopros-dnya.com' };`;
const U = {
  A: { email: 'old-friend@ethereal.email', pass: 'OldFriend-2026', id: '11111111-1111-4111-8111-111111111111' },
  B: { email: 'b-friend@ethereal.email', pass: 'BFriend-2026', id: '22222222-2222-4222-8222-222222222222' },
  C: { email: 'c-new@ethereal.email', pass: 'CNew-2026x', id: '33333333-3333-4333-8333-333333333333' },
  D: { email: 'd-new@ethereal.email', pass: 'DNew-2026x', id: '44444444-4444-4444-8444-444444444444' },
  M: { email: 'admin@test.invalid', pass: 'TestAdmin-12345', id: 'b32760ec-071c-48a0-8468-fa669ea1cb74' }
};
const results = [], errors = [];
const ok = (c, t) => { results.push((c ? 'ok   ' : 'FAIL ') + t); if (!c) console.log('FAIL ' + t); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function login(browser, who, opts) {
  opts = opts || {};
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await ctx.addInitScript((docs) => {
    localStorage.setItem('install-hint-seen', '1'); localStorage.setItem('push-hint-seen', '1');
    if (docs) localStorage.setItem('docs-seen', '2026-12-02');
  }, opts.docs !== false);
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
const rpc = (p, n, a) => p.evaluate(async ([n, a]) => { const r = await window.AppAPI.sb().rpc(n, a || {}); return r.error ? { err: r.error.message } : { data: r.data }; }, [n, a]);
const table = (p, t) => p.evaluate(async (t) => { const r = await window.AppAPI.sb().from(t).select('*').limit(1); return r.error ? { err: r.error.message } : { data: r.data }; }, t);
async function reload(p) { await p.reload(); await p.waitForSelector('.bn-item', { timeout: 25000 }); }
async function banner(p, cls, ms) { try { await p.waitForSelector(cls, { timeout: ms || 6000 }); return true; } catch (e) { return false; } }
const shot = (p, n) => p.screenshot({ path: __dirname + '/shots/wn_' + n + '.png' });

(async () => {
  const browser = await chromium.launch();

  // 1. Порядок плашек и окно у нынешнего участника
  const C = await login(browser, 'C');
  const fr = await rpc(C, 'friend_request', { p_user: U.B.id });
  ok(!fr.err, 'C отправил заявку B' + (fr.err ? ' (' + fr.err + ')' : ''));
  const B = await login(browser, 'B', { docs: false });
  await banner(B, '.fr-notice', 10000);
  const first = await B.evaluate(() => [...document.querySelectorAll('.fr-notice')].map(n => n.className).join('|'));
  ok(/fr-notice/.test(first) && !/docs-notice|wn-notice/.test(first), 'порядок: сначала плашка о заявке (' + first + ')');
  await B.locator('.fr-notice-x').first().click();
  ok(await banner(B, '.docs-notice'), 'потом — «Мы переписали Правила и Политику»');
  ok(await B.locator('.wn-notice').count() === 0, '«Что нового» пока не показана');
  await B.locator('.docs-notice .fr-notice-go').click();
  ok(await banner(B, '.wn-notice'), 'потом — «Что нового»');
  const total = (await rpc(B, 'whats_new_unseen')).data.total;
  const wnText = await B.locator('.wn-notice .fr-notice-t').getAttribute('aria-label');
  ok(wnText === 'Что нового: ' + total + ' ' + (total % 10 === 1 && total % 100 !== 11 ? 'обновление' : [2, 3, 4].includes(total % 10) && ![12, 13, 14].includes(total % 100) ? 'обновления' : 'обновлений'),
    'плашка: «' + wnText + '»');
  await shot(B, 'notice');
  await B.locator('.wn-notice .fr-notice-go').click();
  await B.waitForSelector('.wn-sheet', { timeout: 5000 });
  const w = await B.evaluate(() => ({
    dates: [...document.querySelectorAll('.wn-sheet .wn-day')].map(d => ({ t: d.querySelector('.wn-date').textContent, h: d.hidden })),
    vis: [...document.querySelectorAll('.wn-sheet .wn-item')].filter(n => !n.hidden).length,
    all: document.querySelectorAll('.wn-sheet .wn-item').length,
    more: (document.querySelector('.wn-sheet .wn-more') || {}).textContent || '',
    kinds: [...new Set([...document.querySelectorAll('.wn-sheet .wn-kind')].map(n => n.textContent))].join(','),
    first: (document.querySelector('.wn-sheet .wn-title') || {}).textContent
  }));
  ok(w.dates.length >= 2 && w.dates[0].t === '2 декабря 2026' && w.dates[1].t === '1 декабря 2026', 'окно: даты новые сверху (' + w.dates.map(d => d.t).join(' / ') + ')');
  ok(w.vis === 5 && w.all === Math.min(total, 30) && w.more === 'Показать ещё (' + (w.all - 5) + ')', 'сразу 5 записей, «' + w.more + '»');
  ok(/Новое/.test(w.kinds) && /Изменено/.test(w.kinds) && /Убрано/.test(w.kinds) && /Стабильность/.test(w.kinds), 'метки: ' + w.kinds);
  await shot(B, 'window');
  await B.locator('.wn-sheet .wn-more').click();
  ok(await B.evaluate(() => [...document.querySelectorAll('.wn-sheet .wn-item')].every(n => !n.hidden) && !document.querySelector('.wn-sheet .wn-more')), '«Показать ещё» — видны все');
  await B.locator('.wn-sheet .btn.primary', { hasText: 'Понятно' }).click();
  await sleep(800);
  ok(await B.locator('.wn-sheet').count() === 0 && (await rpc(B, 'whats_new_unseen')).data.total === 0, '«Понятно»: окно закрылось, непросмотренного нет');
  await reload(B); await sleep(2500);
  ok(await B.locator('.wn-notice').count() === 0, 'после перезагрузки плашки нет');
  const B2 = await login(browser, 'B'); await sleep(3000);
  ok(await B2.locator('.wn-notice').count() === 0, 'на другом устройстве плашки нет');
  await rpc(C, 'friend_cancel', { p_user: U.B.id });

  // 2. × — до следующего входа; новичок и новая запись от админа (предпросмотр совпадает)
  const D = await login(browser, 'D');
  ok(await banner(D, '.wn-notice', 8000), 'D: плашка «Что нового»');
  await D.locator('.wn-notice .fr-notice-x').click();
  ok(await D.locator('.wn-notice').count() === 0, 'D: × — плашка спряталась');
  await reload(D);
  ok(await banner(D, '.wn-notice', 8000), 'D: после перезагрузки плашка снова есть (× не отмечает просмотренным)');
  const dAll = (await rpc(D, 'whats_new_unseen')).data;
  await rpc(D, 'whats_new_mark_seen', { p_upto: dAll.upto });     // теперь D как новичок: всё просмотрено
  await reload(D); await sleep(2500);
  ok(await D.locator('.wn-notice').count() === 0, 'D «как новичок» (всё просмотрено): плашки нет');

  const M = await login(browser, 'M');
  await M.locator('.bn-item', { hasText: 'Профиль' }).click();
  await M.locator('button', { hasText: 'Админ' }).first().click();
  await M.locator('.adm-tab', { hasText: 'Что нового' }).click();
  await M.waitForSelector('.wn-adm-row', { timeout: 10000 });
  const rows0 = await M.locator('.wn-adm-row').count();
  ok(rows0 >= 17, 'Админ → «Что нового»: список записей (' + rows0 + ')');
  await M.locator('.wn-adm button', { hasText: 'Добавить запись' }).click();
  await M.locator('.wn-edit input[aria-label="Версия"]').fill('test-wn');
  await M.locator('.wn-edit select').selectOption('changed');
  await M.locator('.wn-edit input[aria-label="Заголовок"]').fill('Тестовая новинка для проверки');
  await M.locator('.wn-edit textarea').fill('Так выглядит запись в окне у людей.');
  const prev = await M.evaluate(() => { const b = document.querySelector('.wn-prev-box .wn-item'); return b ? b.innerText : ''; });
  ok(/Изменено/.test(prev) && /Тестовая новинка для проверки/.test(prev) && /Так выглядит запись/.test(prev), 'предпросмотр: метка, заголовок, текст');
  await shot(M, 'admin_edit');
  await M.locator('.wn-edit .btn.primary', { hasText: 'Сохранить' }).click();
  await M.waitForSelector('.wn-adm-row:has-text("Тестовая новинка для проверки")', { timeout: 10000 });
  ok(true, 'запись сохранена и появилась в списке');
  await reload(D);
  ok(await banner(D, '.wn-notice', 8000) && /Что нового: 1 обновление/.test(await D.locator('.wn-notice .fr-notice-t').getAttribute('aria-label')), 'D: новая запись после «регистрации» — «Что нового: 1 обновление»');
  await D.locator('.wn-notice .fr-notice-go').click();
  await D.waitForSelector('.wn-sheet .wn-item', { timeout: 5000 });
  const seen = await D.evaluate(() => document.querySelector('.wn-sheet .wn-item').innerText);
  ok(seen === prev, 'у человека запись выглядит так же, как в предпросмотре');
  await D.locator('.wn-sheet .btn.primary', { hasText: 'Понятно' }).click(); await sleep(600);

  // скрыть — людям не приходит; «Окно целиком» у админа
  await M.locator('.wn-adm-row:has-text("Тестовая новинка для проверки") button', { hasText: 'Скрыть' }).click();
  await M.waitForSelector('.wn-adm-row.is-hidden:has-text("Тестовая новинка для проверки")', { timeout: 10000 });
  const aHas = (await rpc(await login(browser, 'A'), 'whats_new_unseen')).data.items.some(x => x.title === 'Тестовая новинка для проверки');
  ok(!aHas, 'скрытая запись людям не приходит (у A её нет)');
  await M.locator('.wn-adm button', { hasText: 'Окно целиком' }).click();
  ok(await banner(M, '.wn-sheet') && /предпросмотр/.test(await M.locator('.wn-sheet .md-title').textContent()), '«Окно целиком» — предпросмотр окна');
  await M.locator('.wn-sheet .btn.primary', { hasText: 'Закрыть' }).click();

  // 3. Больше 30 пропущенных
  for (let i = 1; i <= 33; i++) await rpc(M, 'whats_new_save', { p_id: null, p_day: '2026-11-' + String(i % 28 + 1).padStart(2, '0'), p_version: 'test-wn', p_kind: 'stability', p_title: 'Тестовая запись ' + i, p_body: '', p_hidden: false });
  const A = await login(browser, 'A');
  const aData = (await rpc(A, 'whats_new_unseen')).data;
  await banner(A, '.wn-notice', 8000);
  await A.locator('.wn-notice .fr-notice-go').click();
  await A.waitForSelector('.wn-sheet', { timeout: 5000 });
  const a = await A.evaluate(() => ({ all: document.querySelectorAll('.wn-sheet .wn-item').length, more: (document.querySelector('.wn-sheet .wn-more') || {}).textContent, rest: (document.querySelector('.wn-sheet .wn-rest') || {}).textContent }));
  ok(aData.total > 30 && a.all === 30 && a.more === 'Показать ещё (25)' && a.rest === 'И ещё ' + (aData.total - 30) + ' более старых обновлений.'.replace('более старых обновлений', (aData.total - 30) % 10 === 1 && (aData.total - 30) % 100 !== 11 ? 'более старое обновление' : [2, 3, 4].includes((aData.total - 30) % 10) && ![12, 13, 14].includes((aData.total - 30) % 100) ? 'более старых обновления' : 'более старых обновлений'),
    'пропущено ' + aData.total + ': в окне 30, «' + a.more + '», «' + a.rest + '»');
  await shot(A, 'over30');
  await A.locator('.wn-sheet .btn.primary', { hasText: 'Понятно' }).click(); await sleep(600);
  ok((await rpc(A, 'whats_new_unseen')).data.total === 0, '«Понятно» отметил все, и те, что не поместились в 30');

  // 4. Прямые запросы обычного человека
  const t = [];
  t.push(!!(await rpc(B, 'whats_new_save', { p_id: null, p_day: null, p_version: '', p_kind: 'new', p_title: 'взлом', p_body: '', p_hidden: false })).err);
  const anyId = (await rpc(M, 'whats_new_admin_list')).data[0].id;
  t.push(!!(await rpc(B, 'whats_new_save', { p_id: anyId, p_day: null, p_version: '', p_kind: 'new', p_title: 'взлом', p_body: '', p_hidden: true })).err);
  t.push(!!(await rpc(B, 'whats_new_delete', { p_id: anyId })).err);
  t.push(!!(await rpc(B, 'whats_new_admin_list')).err);
  const tw = await table(B, 'whats_new'), ts = await table(B, 'whats_new_seen');
  t.push(!!tw.err || tw.data.length === 0);
  t.push(!!ts.err || ts.data.length === 0);
  t.push(!!(await rpc(B, 'whats_new_mark_seen', { p_upto: 999999, p_user: U.D.id })).err);
  ok(t.every(Boolean), 'B прямыми запросами: не создать, не изменить/скрыть, не удалить, не список админа, не таблицы, не отметка за другого (' + t.map(x => x ? '-' : 'ДОСТУП').join('') + ')');

  // уборка: тестовые записи
  const mine = (await rpc(M, 'whats_new_admin_list')).data.filter(x => x.version === 'test-wn');
  for (const x of mine) await rpc(M, 'whats_new_delete', { p_id: x.id });
  ok((await rpc(M, 'whats_new_admin_list')).data.every(x => x.version !== 'test-wn'), 'тестовые записи удалены (' + mine.length + ')');

  ok(errors.length === 0, 'ошибок страниц нет' + (errors.length ? ': ' + errors.join(' | ') : ''));
  console.log('\n' + results.join('\n'));
  await browser.close();
})().catch(e => { console.log('СБОЙ', e); process.exit(1); });
