// Компактная вкладка «Друзья» (02.12.2026), ТОЛЬКО тестовый проект. Перед запуском — company-reset.sql.
// 1) B: нет повторной надписи «Друзья»; «Мой ID» + значок копирования («Скопировано», в буфере Имя#ID).
// 2) B: автопоиск по 6 цифрам ID C (без стрелки) → «Добавить в друзья» → в «Заявки в друзья» — «Отправленные» с «Отменить».
// 3) C: «Заявки в друзья» со счётчиком → «Входящие» → «Принять» → «Мои друзья»: B с уровнем.
// 4) C: меню «⋯» у B — «Убрать из друзей / Заблокировать / Пожаловаться»; окна жалобы и блокировки открываются (отмена);
//    «Убрать из друзей» (подтверждение) — B больше не друг.
// 5) Рейтинг друзей: «Неделя / Всё время», своя строка выделена, пояснение — под «i».
// 6) A: окно «Пригласи друга» — «300 монет · Тебе», «Бесплатный пак · Другу», условие (почта и 2 дня), ссылка (копировать),
//    «Поделиться ссылкой», «Приглашено» / «Заработано», список со статусами, «⋯» → «Новая ссылка» (подтверждение).
// 7) Раскладка 360 и 390: нет прокрутки вбок, кнопки не меньше 40 px, меню не уходит под нижнее меню; «Компания» без и с компанией.
const { chromium } = require('playwright');
const SITE = 'http://localhost:8099/';
const URL_ = process.env.TEST_SUPABASE_URL, KEY = process.env.TEST_SUPABASE_KEY, TS = process.env.TS_KEY || '';
if (!URL_ || !KEY || /zbjhayjnxlvmpzxpiktg/.test(URL_)) { console.log('Нужен ТЕСТОВЫЙ проект'); process.exit(1); }
const CONFIG = `window.APP_CONFIG = { SUPABASE_URL: ${JSON.stringify(URL_)}, SUPABASE_KEY: ${JSON.stringify(KEY)}, APP_NAME: 'Вопрос дня',
  SITE_URL: 'http://localhost:8099/', TURNSTILE_SITE_KEY: ${JSON.stringify(TS)}, CONTACT_EMAIL: 'support@vopros-dnya.com' };`;
const U = {
  A: { email: 'old-friend@ethereal.email', pass: 'OldFriend-2026', id: '11111111-1111-4111-8111-111111111111' },
  B: { email: 'b-friend@ethereal.email', pass: 'BFriend-2026', id: '22222222-2222-4222-8222-222222222222' },
  C: { email: 'c-new@ethereal.email', pass: 'CNew-2026x', id: '33333333-3333-4333-8333-333333333333' }
};
const results = [], errors = [];
const ok = (c, t) => { results.push((c ? 'ok   ' : 'FAIL ') + t); if (!c) console.log('FAIL ' + t); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function login(browser, who, width) {
  const ctx = await browser.newContext({ viewport: { width: width || 390, height: 800 }, isMobile: true, hasTouch: true, permissions: ['clipboard-read', 'clipboard-write'] });
  await ctx.addInitScript(() => { localStorage.setItem('install-hint-seen', '1'); localStorage.setItem('push-hint-seen', '1'); localStorage.setItem('docs-seen', '2026-12-02'); localStorage.setItem('fr-tab', 'friends'); });
  await ctx.route('**/config.js*', r => r.fulfill({ contentType: 'text/javascript', body: CONFIG }));
  const p = await ctx.newPage();
  p.on('pageerror', e => errors.push(who + ': ' + e.message));
  p.on('console', m => { if (m.type() === 'error' && !/Failed to load resource|captcha|turnstile/i.test(m.text())) errors.push(who + ' консоль: ' + m.text()); });
  p.on('dialog', d => d.accept());
  await p.goto(SITE);
  await p.fill('#email', U[who].email); await p.fill('#password', U[who].pass);
  await p.click('button[type=submit]');
  await p.waitForSelector('.bn-item', { timeout: 25000 });
  await p.evaluate(() => document.querySelectorAll('.fr-notice').forEach(n => n.remove()));
  return p;
}
const rpc = (p, n, a) => p.evaluate(async ([n, a]) => { const r = await window.AppAPI.sb().rpc(n, a || {}); return r.error ? { err: r.error.message } : r.data; }, [n, a]);
async function friendsTab(p) { await p.locator('.bn-item', { hasText: 'Друзья' }).click(); await p.click('.fr-tabs button:has-text("Друзья")'); await p.waitForSelector('.fr-reqs', { timeout: 15000 }); await sleep(400); }
async function layout(p, name) {
  return p.evaluate(() => {
    const wide = document.documentElement.scrollWidth > window.innerWidth + 1;
    const small = [...document.querySelectorAll('.fr-page button, .fr-sheet button')].filter(b => b.offsetParent && !b.closest('.fr-who') && !b.classList.contains('co-inv-toggle'))
      .filter(b => b.getBoundingClientRect().height < 40).map(b => (b.getAttribute('aria-label') || b.textContent).trim().slice(0, 20));
    return { wide, small };
  });
}
const shot = (p, n) => p.screenshot({ path: __dirname + '/shots/frc_' + n + '.png', fullPage: true });

(async () => {
  const browser = await chromium.launch();
  const B = await login(browser, 'B'), C = await login(browser, 'C');
  // подготовка: B и C не друзья и без заявок
  await rpc(B, 'friend_remove', { p_user: U.C.id }); await rpc(B, 'friend_cancel', { p_user: U.C.id }); await rpc(C, 'friend_cancel', { p_user: U.B.id });
  const tagC = (await rpc(C, 'my_extra') || {}).tag || (await C.evaluate(() => window.AppAPI.extra().tag));

  // 1. «Мой ID» и копирование
  await friendsTab(B);
  const top = await B.evaluate(() => ({ title: !!document.querySelector('.fr-page .sect-title'), lbl: (document.querySelector('.fr-me .lbl') || {}).textContent, tag: (document.querySelector('.fr-me .fr-tag') || {}).textContent }));
  await B.click('.fr-me .fr-ibtn');
  await sleep(500);
  const clip1 = await B.evaluate(() => navigator.clipboard.readText()).catch(() => '');
  const toast1 = await B.locator('.toast').last().innerText().catch(() => '');
  ok(!top.title && top.lbl === 'Мой ID' && /#\d{6}$/.test(top.tag) && clip1 === top.tag && /Скопировано/.test(toast1),
    '1 нет повторной надписи «Друзья»; «Мой ID» ' + top.tag + '; значок копирования → «Скопировано», в буфере ' + clip1);
  ok(await B.locator('.fr-me .fr-ibtn[aria-label="Скопировать мой ID"]').count() === 1, '1 у значка копирования подпись для экранных читалок');

  // 2. Автопоиск по 6 цифрам → добавить → «Отправленные»
  await B.fill('#fr-q', String(tagC));
  await B.waitForSelector('.fr-search .fr-row', { timeout: 10000 });
  ok(true, '2 поиск сработал сам после ввода 6 цифр (без нажатия стрелки)');
  await B.click('.fr-search .fr-row button:has-text("Добавить в друзья")');
  await B.waitForSelector('.fr-reqs .lbl:has-text("Отправленные")', { timeout: 10000 });
  const reqB = await B.locator('.fr-reqs').innerText();
  ok(/Заявки в друзья/i.test(reqB) && /Отправленные · 1/i.test(reqB) && await B.locator('.fr-reqs button:has-text("Отменить")').count() === 1, '2 «Заявки в друзья» → «Отправленные · 1» с «Отменить» (бывший «Я позвал»)');

  // 3. C принимает
  await friendsTab(C);
  const cnt = await C.locator('.fr-reqs .fr-count').innerText();
  ok(cnt === '1' && await C.locator('.fr-reqs .fr-count.on').count() === 1 && /Входящие/i.test(await C.locator('.fr-reqs').innerText()), '3 у C «Заявки в друзья» со счётчиком 1, «Входящие»');
  await C.click('.fr-reqs button:has-text("Принять")');
  await C.waitForSelector('.fr-sect:has-text("Мои друзья") .fr-row:has-text("Друг Б")', { timeout: 10000 });
  await sleep(2500);   // после «Принять» вкладка перерисовывается (обновление дня)
  const rowB = await C.locator('.fr-sect:has-text("Мои друзья") .fr-row:has-text("Друг Б")').innerText();
  ok(/#\d{6}/.test(rowB) && /ур\. \d+/.test(rowB) && !/Удалить/.test(rowB), '3 «Принять» → в «Моих друзьях» B: имя, ID, уровень; «Удалить» на виду нет');

  // 4. Меню «⋯»
  const menuBtn = () => C.locator('.fr-sect:has-text("Мои друзья") .fr-row:has-text("Друг Б") .fr-more .fr-ibtn');
  await menuBtn().click();
  const items = await C.locator('.fr-menu .menu-item').allInnerTexts();
  ok(items.join('|') === 'Убрать из друзей|Заблокировать|Пожаловаться', '4 меню «⋯»: ' + items.join(' / '));
  await C.click('.fr-menu .menu-item:has-text("Пожаловаться")');
  await C.waitForSelector('.md-sheet .md-reasons', { timeout: 10000 });
  ok(/Пожаловаться/.test(await C.locator('.md-sheet .md-title').first().innerText()), '4 «Пожаловаться» — обычное окно жалобы (причины)');
  await C.keyboard.press('Escape'); await sleep(300);
  await menuBtn().click();
  await C.click('.fr-menu .menu-item:has-text("Заблокировать")');
  await C.waitForSelector('.md-sheet:has-text("Заблокировать")', { timeout: 10000 });
  ok(/Вы перестанете видеть/.test(await C.locator('.md-sheet').last().innerText()), '4 «Заблокировать» — обычное окно подтверждения блокировки');
  await C.locator('.md-sheet button:has-text("Отмена")').last().click(); await sleep(300);
  ok((await rpc(C, 'friend_state', { p_user: U.B.id })) === 'friends', '4 отмена блокировки — дружба на месте');
  await menuBtn().click();
  await C.click('.fr-menu .menu-item:has-text("Убрать из друзей")');
  await sleep(1500);
  ok((await rpc(C, 'friend_state', { p_user: U.B.id })) === 'none' && await C.locator('.fr-row:has-text("Друг Б")').count() === 0, '4 «Убрать из друзей» (с подтверждением) — B больше не друг');
  await C.click('.fr-page', { position: { x: 5, y: 5 } }).catch(() => {});

  // 5. Рейтинг
  const rt = C.locator('.rt-card');
  await rt.scrollIntoViewIfNeeded();
  const segs = await rt.locator('.rt-seg button').allInnerTexts();
  const noteHidden = await rt.locator('.rt-note').count() === 0;
  await rt.locator('.rt-info').click();
  const note = await rt.locator('.rt-note').innerText().catch(() => '');
  await rt.locator('.rt-seg button:has-text("Всё время")').click();
  await rt.locator('.rt-row.me').first().waitFor({ timeout: 10000 }).catch(() => {});
  const meRows = await rt.locator('.rt-row.me').count(), pressed = await rt.locator('.rt-seg button[aria-pressed="true"]').innerText().catch(() => '');
  ok(segs.join('|') === 'Неделя|Всё время' && noteHidden && /понедельника/.test(note) && meRows === 1 && pressed === 'Всё время',
     '5 рейтинг: «Неделя / Всё время», своя строка выделена, пояснение под «i»' + ` (${segs.join('|')}; скрыто ${noteHidden}; «${note.slice(0, 40)}»; моя строка ${meRows}; нажато «${pressed}»)`);

  // 6. Окно «Пригласи друга»
  const A = await login(browser, 'A');
  await friendsTab(A);
  const badge = await A.locator('.fr-invite .fr-inv-badge').innerText();
  await A.click('.fr-invite');
  await A.waitForSelector('.fr-sheet .inv-share', { timeout: 10000 });
  const sh = await A.locator('.fr-sheet').innerText();
  const link1 = (await A.locator('.fr-sheet .co-link').innerText()).trim();
  ok(/^\+\d+ монет$/.test(badge) && /300 монет[\s\S]*Тебе/.test(sh) && /Бесплатный пак[\s\S]*Другу/.test(sh) && /подтвердит почту и ответит на вопрос дня в 2 разных дня/.test(sh),
    '6 кнопка «Пригласить друга» с «' + badge + '»; в окне две карточки и условие (почта и 2 дня)');
  ok(/Приглашено/.test(sh) && /Заработано/.test(sh) && /\?invite=[0-9a-f]{12}$/.test(link1), '6 счётчики «Приглашено» / «Заработано», ссылка');
  const sts = await A.locator('.fr-sheet .inv-st').allInnerTexts();
  ok(sts.length > 0 && sts.every(t => /ждём ответа|ответил 1 день из 2|награда получена|без награды|аккаунт удалён/.test(t)), '6 список приглашённых со статусами: ' + [...new Set(sts)].join(' / '));
  await A.click('.fr-sheet .inv-link .fr-ibtn'); await sleep(400);
  const clip2 = await A.evaluate(() => navigator.clipboard.readText()).catch(() => '');
  await A.click('.fr-sheet .inv-share'); await sleep(400);
  const clip3 = await A.evaluate(() => navigator.clipboard.readText()).catch(() => '');
  ok(clip2 === link1 && clip3.includes(link1) && clip3.length > link1.length, '6 значок копирует ссылку; «Поделиться» (без системного меню) копирует приглашение со ссылкой');
  await shot(A, 'invite_sheet');
  await A.click('.fr-sheet .fr-more .fr-ibtn');
  const nl = A.locator('.fr-menu .menu-item');
  const nlText = await nl.innerText();
  if (await nl.isDisabled()) ok(/раз в сутки/.test(nlText), '6 «⋯» → «Новая ссылка» есть (сегодня уже меняли — «раз в сутки»)');
  else {
    await nl.click(); await sleep(1500);
    const link2 = (await A.locator('.fr-sheet .co-link').innerText()).trim();
    ok(link2 !== link1 && /\?invite=[0-9a-f]{12}$/.test(link2), '6 «⋯» → «Новая ссылка» (с подтверждением) — ссылка сменилась');
  }
  await A.click('.fr-sheet .fr-x');
  ok(await A.locator('.fr-sheet').count() === 0, '6 окно закрывается крестиком');

  // 7. Раскладка на 360 и 390; «Компания» без и с компанией
  for (const w of [360, 390]) {
    const P = await login(browser, 'A', w);
    await friendsTab(P);
    const l1 = await layout(P);
    await P.locator('.fr-sect:has-text("Мои друзья") .fr-more .fr-ibtn').last().click(); await sleep(600);
    const mvd = await P.evaluate(() => { const m = document.querySelector('.fr-menu').getBoundingClientRect(), n = document.querySelector('.bottom-nav').getBoundingClientRect(); return { mb: Math.round(m.bottom), nt: Math.round(n.top), mr: Math.round(m.right), w: window.innerWidth }; });
    const mv = mvd.mb <= mvd.nt + 1 && mvd.mr <= mvd.w;
    if (!mv) console.log('меню', JSON.stringify(mvd));
    await P.keyboard.press('Escape');
    await shot(P, 'friends_' + w);
    await P.click('.fr-tabs button:has-text("Компания")'); await P.waitForSelector('.co-intro, .co-head', { timeout: 15000 }); await sleep(600);
    const l2 = await layout(P);
    await shot(P, 'company_' + w);
    ok(!l1.wide && !l2.wide && !l1.small.length && !l2.small.length && mv, w + ' px: нет прокрутки вбок, кнопки ≥ 40 px' + (l1.small.concat(l2.small).length ? ' (мелкие: ' + l1.small.concat(l2.small).join(', ') + ')' : '') + ', меню друга не уходит под нижнее меню' + ' [вбок ' + l1.wide + '/' + l2.wide + ', меню ' + JSON.stringify(mv) + ']');
    await P.context().close();
  }
  // с компанией (A — владелец), раскладка и меню компании
  await rpc(A, 'company_create', { p_name: 'Компактная' });
  const P = await login(browser, 'A', 360);
  await P.locator('.bn-item', { hasText: 'Друзья' }).click(); await P.click('.fr-tabs button:has-text("Компания")');
  await P.waitForSelector('.co-head', { timeout: 15000 }); await sleep(800);
  const lc = await layout(P);
  await P.click('.co-head .fr-more .fr-ibtn');
  const coItems = await P.locator('.fr-menu .menu-item').allInnerTexts();
  await P.keyboard.press('Escape');
  await shot(P, 'company_owner_360');
  ok(!lc.wide && !lc.small.length && coItems.join('|') === 'Переименовать|Поменять ссылку|Пожаловаться на компанию|Выйти из компании'
      && await P.locator('.co-body button:has-text("Пригласить участника")').count() === 1 && /1 из 20 участников/.test(await P.locator('.co-head').innerText()),
    '7 компания (360): шапка «1 из 20 участников», меню: ' + coItems.join(' / ') + '; «Пригласить участника» у владельца');
  await rpc(A, 'company_leave');

  ok(errors.length === 0, 'ошибок страниц и консоли нет' + (errors.length ? ': ' + errors.join(' | ') : ''));
  console.log('\n' + results.join('\n'));
  await browser.close();
})().catch(e => { console.log('СБОЙ', e); process.exit(1); });
