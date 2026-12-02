// Вход по-настоящему (30.11): регистрация → «Проверь почту» → ссылка из письма → код приглашения → игра;
// «Отправить ещё раз» (таймер 1 минута); устаревшая ссылка; «Забыли пароль?» → новый пароль → вход;
// старый аккаунт входит как раньше; «Удалить аккаунт» → войти больше нельзя.
//
// Работает ТОЛЬКО с отдельным тестовым проектом Supabase (не с рабочим!): настоящий supabase-js, настоящие письма.
// Что нужно в тестовом проекте: миграции сайта + supabase/security/*, Confirm Email включён, свой SMTP (например,
// тестовый ящик Ethereal — письма никуда не уходят), Redirect URLs: http://localhost:8099/**, код приглашения TEST-INVITE-2026,
// старый аккаунт old-friend@ethereal.email / OldFriend-2026 и служебная функция _test_tokens(email)
// (читает ссылки из писем прямо из базы; есть только в тестовом проекте). Капча — тестовые ключи Turnstile (TS_KEY).
//
// Запуск:
//   node server.js &          (раздаёт сайт на localhost:8099; база не нужна)
//   NODE_USE_ENV_PROXY=1 (если сеть через прокси) TEST_SUPABASE_URL=https://….supabase.co TEST_SUPABASE_KEY=sb_publishable_… [TS_KEY=1x00000000000000000000AA] node auth-flow.js
const { chromium } = require('playwright');
const SITE = 'http://localhost:8099/';
const URL_ = process.env.TEST_SUPABASE_URL, KEY = process.env.TEST_SUPABASE_KEY, TS = process.env.TS_KEY || '';
if (!URL_ || !KEY) { console.log('Нужны TEST_SUPABASE_URL и TEST_SUPABASE_KEY тестового проекта'); process.exit(1); }
if (/zbjhayjnxlvmpzxpiktg/.test(URL_)) { console.log('Это рабочий проект! Тест только для тестового.'); process.exit(1); }
const DOMAIN = process.env.MAIL_DOMAIN || 'ethereal.email';
const stamp = Date.now().toString(36);
const EMAIL = `e2e-${stamp}@${DOMAIN}`, PASS1 = 'Pervyi-Parol-1', PASS2 = 'Novyi-Parol-22';
const CONFIG = `window.APP_CONFIG = { SUPABASE_URL: ${JSON.stringify(URL_)}, SUPABASE_KEY: ${JSON.stringify(KEY)}, APP_NAME: 'Вопрос дня',
  SITE_URL: 'http://localhost:8099/', TURNSTILE_SITE_KEY: ${JSON.stringify(TS)}, CONTACT_EMAIL: 'test@example.com' };`;
const results = []; const errors = [];
function ok(cond, text) { results.push((cond ? 'ok   ' : 'FAIL ') + text); if (!cond) console.log('FAIL ' + text); }
async function rest(path, body) {
  const r = await fetch(URL_ + path, { method: 'POST', headers: { apikey: KEY, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return r.json();
}
async function tokens(email) { const r = await rest('/rest/v1/rpc/_test_tokens', { p_email: email }); return Array.isArray(r) ? r[0] : null; }
function verifyLink(token, type, kind) {
  return `${URL_}/auth/v1/verify?token=${token}&type=${type}&redirect_to=${encodeURIComponent(SITE + '?auth=' + kind)}`;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await ctx.addInitScript(() => { localStorage.setItem('install-hint-seen', '1'); localStorage.setItem('push-hint-seen', '1'); localStorage.setItem('docs-seen', '2026-12-02'); });
  await ctx.route('**/config.js*', r => r.fulfill({ contentType: 'text/javascript', body: CONFIG }));
  const p = await ctx.newPage();
  p.on('pageerror', e => errors.push('ошибка страницы: ' + e.message));
  const shot = name => p.screenshot({ path: __dirname + '/shots/auth_' + name + '.png' });

  // 1. Регистрация: без галочки нельзя; с галочкой — «Проверь почту»
  await p.goto(SITE);
  await p.locator('.segment button', { hasText: 'Регистрация' }).click();
  ok(await p.locator('.check-row').count() === 1 && await p.locator('.check-row a[href="rules.html"]').count() === 1, '1 регистрация: галочка «16+ … правила и политика» со ссылками');
  ok(!!TS === (await p.locator('.captcha').count() === 1), '1 капча ' + (TS ? 'есть' : 'выключена (нет ключа)'));
  await p.fill('#email', EMAIL); await p.fill('#password', PASS1);
  await p.evaluate(() => { document.getElementById('agree').required = false; });   // проверить и сообщение сайта
  await p.click('button[type=submit]');
  ok(/16\+/.test(await p.locator('.msg').innerText()), '1 без галочки — подсказка про 16+');
  await p.check('#agree');
  await shot('1_register');
  await p.click('button[type=submit]');
  await p.waitForSelector('h1:text("Проверь почту")', { timeout: 20000 });
  ok((await p.locator('.card').innerText()).includes(EMAIL), '1 «Проверь почту» с адресом');
  const t1 = (await p.locator('.card .btn').innerText());
  ok(/Отправить ещё раз · (1:00|0:5\d)/.test(t1) && await p.locator('.card .btn').isDisabled(), '1 «Отправить ещё раз» неактивна, таймер: ' + t1);
  await shot('2_check');
  const tok1 = await tokens(EMAIL);
  ok(tok1 && tok1.confirmation_token && !tok1.confirmed, '1 письмо ушло, почта ещё не подтверждена');

  // 2. Вход до подтверждения — понятное сообщение и кнопка «Отправить письмо ещё раз»
  const p2 = await ctx.newPage();
  await p2.goto(SITE);
  await p2.fill('#email', EMAIL); await p2.fill('#password', PASS1);
  await p2.click('button[type=submit]');
  await p2.waitForSelector('.msg.err', { timeout: 15000 });
  ok(/не подтверждена/.test(await p2.locator('.msg.err').innerText()) && await p2.locator('button', { hasText: 'Отправить письмо ещё раз' }).count() === 1,
    '2 вход до подтверждения: «Почта ещё не подтверждена» + кнопка');
  await p2.close();

  // 3. Через минуту — «Отправить ещё раз» работает, приходит новое письмо
  await sleep(61000);
  ok(!(await p.locator('.card .btn').isDisabled()), '3 через минуту кнопка активна');
  await p.locator('.card .btn').click();
  await p.waitForSelector('.msg.ok', { timeout: 20000 });
  const tok2 = await tokens(EMAIL);
  ok(tok2 && tok2.confirmation_token && tok2.confirmation_token !== tok1.confirmation_token, '3 «Отправили ещё раз», новая ссылка в письме');
  ok(await p.locator('.card .btn').isDisabled(), '3 и снова таймер');

  // 4. Старая ссылка (из первого письма) — «Ссылка устарела»
  await p.goto(verifyLink(tok1.confirmation_token, 'signup', 'signup'));
  await p.waitForSelector('h1', { timeout: 20000 });
  ok(await p.locator('h1:text("Ссылка устарела")').count() === 1 && await p.locator('button', { hasText: 'Выслать новую ссылку' }).count() === 1,
    '4 старая ссылка → «Ссылка устарела» и «Выслать новую ссылку»');
  await shot('3_link_error');
  ok(!/auth=|error/.test(p.url()), '4 адрес очищен: ' + p.url());

  // 5. Свежая ссылка — сразу вошёл → код приглашения → игра
  await p.goto(verifyLink(tok2.confirmation_token, 'signup', 'signup'));
  await p.waitForSelector('h1:text("Почти готово")', { timeout: 20000 });
  ok(true, '5 ссылка из письма: вошёл, экран кода приглашения');
  ok(!/access_token|auth=/.test(p.url()), '5 адрес очищен');
  await p.fill('#name', 'Новичок ' + stamp.slice(-3));
  await p.locator('.zodiacs .zod').nth(2).click();
  await p.fill('#code', 'TEST-INVITE-2026');
  await p.click('button[type=submit]');
  await p.waitForSelector('.bn-item', { timeout: 20000 });
  ok(true, '5 код приглашения → игра');
  ok((await tokens(EMAIL)).confirmed, '5 почта подтверждена');

  // 6. Выйти → «Забыли пароль?» → письмо → новый пароль → в игре; старый пароль больше не подходит
  await p.locator('.bn-item', { hasText: 'Профиль' }).click();
  await p.locator('.card .btn', { hasText: 'Выйти' }).last().click();
  await p.waitForSelector('button:text("Забыли пароль?")', { timeout: 10000 });
  await p.click('button:text("Забыли пароль?")');
  await p.fill('#email', EMAIL);
  await shot('4_forgot');
  await p.click('button[type=submit]');
  const check = await p.waitForSelector('h1:text("Проверь почту"), .msg.err', { timeout: 20000 });
  if (await p.locator('.msg.err').count()) {   // письмо было меньше минуты назад — сайт просит подождать
    ok(/через \d+ с/.test(await p.locator('.msg.err').innerText()), '6 меньше минуты после письма — «Новое можно через N с»');
    await sleep(61000);
    await p.click('button[type=submit]');
    await p.waitForSelector('h1:text("Проверь почту")', { timeout: 20000 });
  }
  ok(await p.locator('.lead', { hasText: 'новый пароль' }).count() === 1, '6 «Проверь почту» для нового пароля');
  const rt = (await tokens(EMAIL)).recovery_token;
  ok(!!rt, '6 письмо с новой ссылкой ушло');
  await p.goto(verifyLink(rt, 'recovery', 'reset'));
  await p.waitForSelector('h1:text("Придумай новый пароль")', { timeout: 20000 });
  await shot('5_newpass');
  await p.fill('#np1', PASS2); await p.fill('#np2', PASS2 + 'x');
  await p.click('button[type=submit]');
  ok(/не совпадают/.test(await p.locator('.msg').innerText()), '6 пароли не совпадают — подсказка');
  await p.fill('#np2', PASS2);
  await p.click('button[type=submit]');
  await p.waitForSelector('.bn-item', { timeout: 20000 });
  ok(true, '6 новый пароль сохранён → в игре');
  await p.locator('.bn-item', { hasText: 'Профиль' }).click();
  await p.locator('.card .btn', { hasText: 'Выйти' }).last().click();
  await p.waitForSelector('#email');
  await p.fill('#email', EMAIL); await p.fill('#password', PASS1);
  await p.click('button[type=submit]');
  await p.waitForSelector('.msg.err', { timeout: 15000 });
  ok(/не подошли/.test(await p.locator('.msg.err').innerText()), '6 старый пароль больше не подходит');
  await p.fill('#password', PASS2);
  await p.click('button[type=submit]');
  await p.waitForSelector('.bn-item', { timeout: 20000 });
  ok(true, '6 вход с новым паролем');

  // 7. Удалить аккаунт: «УДАЛИТЬ» → вышел, «Аккаунт удалён»; войти больше нельзя
  await p.locator('.bn-item', { hasText: 'Профиль' }).click();
  await p.click('button:text("Удалить аккаунт")');
  ok(await p.locator('.del-acc .btn.danger').isDisabled(), '7 кнопка неактивна, пока не написано УДАЛИТЬ');
  await p.fill('#del-word', 'удалить');
  await shot('6_delete');
  await p.click('.del-acc .btn.danger');
  await p.waitForSelector('.msg.ok', { timeout: 20000 });
  ok(/Аккаунт удалён/.test(await p.locator('.msg.ok').innerText()), '7 «Аккаунт удалён», экран входа');
  await p.fill('#email', EMAIL); await p.fill('#password', PASS2);
  await p.click('button[type=submit]');
  await p.waitForSelector('.msg.err', { timeout: 15000 });
  ok(/не подошли/.test(await p.locator('.msg.err').innerText()), '7 войти с удалённым аккаунтом нельзя');
  ok(!(await tokens(EMAIL)), '7 почта освобождена (в базе её больше нет)');

  // 8. Старый аккаунт (почта подтверждена раньше) входит как раньше
  await p.fill('#email', 'old-friend@ethereal.email'); await p.fill('#password', 'OldFriend-2026');
  await p.click('button[type=submit]');
  await p.waitForSelector('.bn-item', { timeout: 20000 });
  ok(true, '8 старый аккаунт входит как раньше');

  // 9. Страницы правил и политики открываются без входа, почта для связи подставлена
  const p3 = await ctx.newPage();
  await p3.goto(SITE + 'rules.html');
  ok(await p3.locator('h1:text("Правила")').count() === 1 && (await p3.locator('[data-contact]').first().innerText()).includes('test@example.com'), '9 «Правила»: открываются, почта для связи из config.js');
  await p3.goto(SITE + 'privacy.html');
  ok(await p3.locator('h1:text("Политика приватности")').count() === 1 && await p3.locator('#delete').count() === 1, '9 «Политика приватности» с разделом про удаление');

  console.log('\n' + results.join('\n'));
  console.log(errors.length ? 'Ошибки страницы:\n' + errors.join('\n') : 'Ошибок страницы нет');
  console.log('FAIL-строк: ' + results.filter(r => r.startsWith('FAIL')).length);
  await browser.close();
})().catch(e => { console.log(results.join('\n')); console.log('СЦЕНАРИЙ УПАЛ: ' + e.message); process.exit(1); });
