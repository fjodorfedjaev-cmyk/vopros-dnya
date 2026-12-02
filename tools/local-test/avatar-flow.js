// Аватарки — своя картинка (01.12), ТОЛЬКО тестовый проект Supabase. Сайт + прямые запросы к API.
// Перед запуском на тестовом проекте: company-reset.sql, затем avatar-reset.sql (стандартные аватарки, временный E).
// B загружает картинку в Профиле (обрезка 256×256 на телефоне) → видна в шапке и у друга A в мини-профиле; чужой C — ни пути, ни ссылки;
// в хранилище файл без данных съёмки; GIF и подмена типа — отказ сервера; A загружает, заменяет, возвращает стандартную (счётчик смен);
// B блокирует A — картинки A не видно; A жалуется на картинку B → модератор видит её и «Убрать аватарку» → у B стандартная,
// загрузка 7 дней нельзя, решение в журнале; ограниченный D не может загрузить; E удаляет аккаунт — картинка не видна, файл стёрт.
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
  E: { email: 'avatar-del@test.invalid', pass: 'AvatarDel-2026' },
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
const signed = (p, path) => api(p, `const r = await sb.storage.from('avatars').createSignedUrl(a, 3600); return r.error ? { err: r.error.message } : { url: r.data.signedUrl };`, path);
const shot = (p, n) => p.screenshot({ path: __dirname + '/shots/av_' + n + '.png' });
const FILES = __dirname + '/avatar-files/';
// загрузить картинку прямо в функцию (как сделал бы человек в обход сайта)
const rawUpload = (p, b64, type) => api(p, `const s = await sb.auth.getSession(); const bin = Uint8Array.from(atob(a.b), c => c.charCodeAt(0));
  const r = await fetch(window.APP_CONFIG.SUPABASE_URL + '/functions/v1/avatar', { method: 'POST', body: bin, headers: { Authorization: 'Bearer ' + s.data.session.access_token, apikey: window.APP_CONFIG.SUPABASE_KEY, 'Content-Type': a.t } });
  return { status: r.status, body: await r.json().catch(() => ({})) };`, { b: b64, t: type });
const fs = require('fs');
// большое фото (~4,5 МБ, 3000×2000, шум) — в репозиторий не кладём, делаем при первом запуске
if (!fs.existsSync(FILES + 'big-photo.jpg')) require('child_process').execFileSync('python3', ['-c',
  "from PIL import Image; import os; Image.frombytes('RGB', (3000, 2000), os.urandom(18000000)).save('" + FILES + "big-photo.jpg', quality=85)"]);
const b64 = (f) => fs.readFileSync(FILES + f).toString('base64');
async function closePop(p) { if (await p.locator('.set-pop:not([hidden])').count()) { await p.keyboard.press('Escape'); await sleep(300); } }
async function openAvatarPop(p) {
  await closePop(p);
  await tab(p, 'Профиль');
  await p.waitForSelector('.set-row .set-btn');
  await p.locator('.set-row .set-btn').first().click();
  await p.waitForSelector('.av-own button', { timeout: 15000 });
}
async function uploadUI(p, file) {
  await openAvatarPop(p);
  await p.evaluate(() => { const t = document.querySelector('.toast'); if (t) t.remove(); });   // старое «Аватарка обновлена» не считается
  const [chooser] = await Promise.all([p.waitForEvent('filechooser'), p.locator('.av-own button', { hasText: /Загрузить|Заменить/ }).click()]);
  await chooser.setFiles(FILES + file);
  await p.waitForFunction(() => /Аватарка обновлена/.test((document.querySelector('.toast') || {}).textContent || '') || (document.querySelector('.av-own .msg') || {}).textContent, null, { timeout: 30000 });
  const t = (await p.locator('.toast').innerText().catch(() => '')) || (await p.locator('.av-own .msg').innerText().catch(() => ''));
  return t;
}
const imgOk = (p, sel) => p.waitForFunction((s) => { const i = document.querySelector(s); return i && i.complete && i.naturalWidth > 0 ? i.naturalWidth : false; }, sel, { timeout: 15000 }).then(h => h.jsonValue()).catch(() => 0);
async function openPerson(p, uid) {
  await p.evaluate((u) => { const b = window.AppAPI.person(u, [document.createTextNode('·')]); document.querySelector('#app').appendChild(b); b.click(); }, uid);
  await p.waitForSelector('.pf .pf-name', { timeout: 15000 }); await sleep(1500);
}

const U_B = U.B.id;
(async () => {
  const browser = await chromium.launch();
  const B = await login(browser, 'B');

  // 1. B загружает картинку в Профиле: обрезка на телефоне, видна в кнопке и в шапке
  const t1 = await uploadUI(B, 'exif.jpg');
  await sleep(1500);
  const wBtn = await imgOk(B, '.set-row .set-btn .av-img'), wHead = await imgOk(B, 'header .avatar .av-img, .top .avatar .av-img, .avatar[data-av] .av-img');
  const st1 = await rpcv(B, 'avatar_status');
  await shot(B, '1_profile');
  await closePop(B);
  ok(/Аватарка обновлена/.test(t1) && wBtn === 256 && wHead > 0 && st1.path && st1.left === 2, '1 B загрузил картинку: «Аватарка обновлена», 256×256 в Профиле и в шапке, смен осталось 2 из 3 (' + t1 + ', ' + wBtn + ')');

  // 2. В хранилище — без данных съёмки; GIF и подмена типа — отказ сервера
  const sg = await signed(B, st1.path);
  const bytes = sg.url ? Buffer.from(await (await fetch(sg.url)).arrayBuffer()) : Buffer.alloc(0);
  ok(bytes.length > 0 && !bytes.includes('SecretPhoneMaker') && !bytes.includes('SecretModel'), '2 файл в хранилище без EXIF (марка и модель телефона, место съёмки стёрты), ' + bytes.length + ' байт');
  const g = await rawUpload(B, b64('x.gif'), 'image/png');
  ok(g.status === 400 && g.body.error === 'avatar_bad_type', '2 GIF под видом PNG прямым запросом — avatar_bad_type (' + g.status + ')');

  // 3. Друг A видит картинку B в мини-профиле; чужой C — ни пути, ни ссылки
  const A = await login(browser, 'A');
  await openPerson(A, U.B.id);
  const wA = await imgOk(A, '.pf .pf-av .av-img');
  // «Пожаловаться» — одна кнопка; в ней выбор «Поведение или профиль» / «Аватарка» (с 02.12)
  await A.locator('.pf-mod button', { hasText: 'Пожаловаться' }).first().click();
  await A.waitForSelector('.md-what', { timeout: 8000 }).catch(() => {});
  const repA = await A.locator('.md-what button', { hasText: 'Аватарка' }).count() + (await A.locator('.pf-mod button', { hasText: 'на аватарку' }).count() ? 10 : 0);
  await A.keyboard.press('Escape'); await sleep(300);
  if (await A.locator('.md-overlay').count()) await A.mouse.click(5, 5);
  ok(wA > 0 && repA === 1, '3 друг A видит картинку B в мини-профиле; в «Пожаловаться» есть выбор «Аватарка», отдельной кнопки нет (' + wA + ', ' + repA + ')');
  await shot(A, '3_mini');
  await A.keyboard.press('Escape');
  const C = await login(browser, 'C');
  const cPaths = await rpcv(C, 'avatar_paths', { p_users: [U.B.id] }), cUrl = await signed(C, st1.path);
  ok(Array.isArray(cPaths) && cPaths.length === 0 && cUrl.err, '3 чужой C: путь не отдают, ссылку на файл хранилище не даёт (' + cUrl.err + ')');

  // 4. A: загрузить, заменить, вернуть стандартную; счётчик смен
  const ta = await uploadUI(A, 'big-photo.jpg');   // большое фото (~5 МБ, 3000×2000): телефон уменьшит, на сервер уйдёт маленький файл
  const tb = await uploadUI(A, 'meta.webp');
  const stA = await rpcv(A, 'avatar_status');
  await openAvatarPop(A);
  await shot(A, '4_replace');
  await A.locator('.av-own button', { hasText: 'Вернуть стандартную' }).click();
  await A.waitForFunction(() => /Стандартная аватарка/.test((document.querySelector('.toast') || {}).textContent || ''), null, { timeout: 15000 });
  const stA2 = await rpcv(A, 'avatar_status');
  await closePop(A);
  await sleep(800);
  ok(/обновлена/.test(ta) && /обновлена/.test(tb) && stA.left === 1 && !stA2.path && !(await A.locator('.set-row .set-btn .av-img').count()),
    '4 A: загрузил, заменил (смен осталось 1), «Вернуть стандартную» — снова смайлик/буква [' + [ta, tb, stA.left, stA2.path, await A.locator('.set-row .set-btn .av-img').count()].join(' | ') + ']');

  // 5. Блокировка: A снова с картинкой; B блокирует A — картинки A у B нет; разблокировал и снова друзья — есть
  await uploadUI(A, 'exif.jpg'); await closePop(A);
  const third = await rawUpload(A, b64('meta.webp'), 'image/webp');
  ok(third.status === 403 && third.body.error === 'avatar_limit', '5 четвёртая смена за сутки прямым запросом — avatar_limit');
  const pathA = (await rpcv(A, 'avatar_status')).path;
  await rpcv(B, 'block_user', { p_user: U.A.id });
  const bp = await rpcv(B, 'avatar_paths', { p_users: [U.A.id] }), bu = await signed(B, pathA);
  ok(Array.isArray(bp) && bp.length === 0 && bu.err, '5 B заблокировал A: ни пути, ни ссылки на картинку A');
  await rpcv(B, 'unblock_user', { p_user: U.A.id });

  // 6. Жалоба на картинку B → модератор видит её → «Убрать аватарку»
  await openPerson(A, U.B.id);
  await A.locator('.pf-mod button', { hasText: 'Пожаловаться' }).first().click();
  await A.waitForSelector('.md-reasons');
  await A.locator('.md-what button', { hasText: 'Аватарка' }).click();
  await A.locator('.md-reason', { hasText: /непристой|Откровен|18/i }).first().click().catch(async () => { await A.locator('.md-reason').first().click(); });
  await A.getByRole('button', { name: 'Отправить' }).click();
  await A.waitForSelector('text=Спасибо, мы посмотрим', { timeout: 15000 });
  ok(true, '6 A пожаловался на аватарку B');
  const M = await login(browser, 'M');
  await tab(M, 'Профиль'); await M.locator('.adm-link').click(); await M.locator('.adm-tab', { hasText: 'Жалобы' }).click();
  await M.waitForSelector('.md-kind', { timeout: 15000 }); await sleep(1500);
  const card = M.locator('.card', { has: M.locator('.md-kind', { hasText: 'Аватарка' }) }).filter({ hasText: 'Друг Б' }).first();
  const picOk = await card.locator('.md-pic img').evaluate((i) => new Promise((res) => { if (i.complete) return res(i.naturalWidth); i.onload = () => res(i.naturalWidth); i.onerror = () => res(0); })).catch(() => 0);
  await card.scrollIntoViewIfNeeded(); await shot(M, '6_mod');
  ok(picOk > 0 && /Сейчас стоит эта картинка/.test(await card.innerText()), '6 модератор видит картинку из жалобы и «Сейчас стоит эта картинка»');
  await card.getByRole('button', { name: 'Убрать аватарку' }).click();
  await M.waitForFunction(() => /Аватарка убрана/.test((document.querySelector('.toast') || {}).textContent || ''), null, { timeout: 15000 });
  const stB = await rpcv(B, 'avatar_status');
  const log = await rpcv(M, 'mod_log', {});
  const inLog = JSON.stringify(log || '').includes('avatar_remove');
  ok(!stB.path && stB.why === 'avatar_banned' && !stB.can_upload, '6 «Убрать аватарку»: у B стандартная, загрузка запрещена (avatar_banned до ' + stB.ban_until + ')');
  ok(inLog, '6 решение «Убрать аватарку» — в журнале модератора');
  await reload(B); await openAvatarPop(B); await sleep(500);
  ok(/Модератор убрал картинку/.test(await B.locator('.av-own').innerText()) && await B.locator('.av-own button', { hasText: /Загрузить|Заменить/ }).isDisabled(),
    '6 у B в Профиле: «Модератор убрал картинку…», кнопка загрузки неактивна');
  await shot(B, '6_banned');
  await closePop(B);

  // 7. Ограниченный D (ограничение ставит avatar-reset.sql): в Профиле — объяснение и неактивная кнопка, прямой запрос — «restricted»
  const D = await login(browser, 'D');
  await openAvatarPop(D); await sleep(500);
  const dTxt = await D.locator('.av-own').innerText(), dDis = await D.locator('.av-own button', { hasText: /Загрузить|Заменить/ }).isDisabled();
  const dUp = await rawUpload(D, b64('meta.png'), 'image/png');
  ok(/ограничен/i.test(dTxt) && dDis && dUp.status === 403 && dUp.body.error === 'restricted', '7 ограниченный D: в Профиле объяснение и неактивная кнопка; прямой запрос — restricted');

  // 8. E удаляет аккаунт: картинка сразу не видна (B — друг E), файл уходит на стирание
  const E = await login(browser, 'E');
  const eUp = await rawUpload(E, b64('meta.webp'), 'image/webp');
  const eId = await api(E, `return (await sb.auth.getUser()).data.user.id;`);
  const before = await rpcv(B, 'avatar_paths', { p_users: [eId] });
  const del = await rpcv(E, 'delete_my_account');
  const after = await rpcv(B, 'avatar_paths', { p_users: [eId] }), afterUrl = await signed(B, eUp.body.path);
  ok(eUp.status === 200 && before.length === 1 && !del.err && after.length === 0 && afterUrl.err,
    '8 E удалил аккаунт: у друга B картинка E пропала сразу (путь и ссылка), файл — на стирание (' + JSON.stringify(del) + ')');

  console.log('\n' + results.join('\n'));
  console.log('Путь картинки E для проверки стирания: ' + (eUp.body && eUp.body.path));
  console.log(errors.length ? 'Ошибки страницы:\n' + errors.join('\n') : 'Ошибок страницы нет');
  console.log('FAIL-строк: ' + results.filter(r => r.startsWith('FAIL')).length);
  await browser.close();
})();
