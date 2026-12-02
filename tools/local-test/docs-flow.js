// Выкладка D (02.12.2026): Правила и Политика приватности (редакция № 1 от 2 декабря 2026 г.) и плашка «Мы переписали…».
// ТОЛЬКО тестовый проект Supabase. Перед запуском — docs-reset.sql, после — docs-after.sql.
// 1) rules.html / privacy.html: заголовок, редакция, разделы 1…11 / 1…14 по порядку, ссылки содержания ведут на разделы,
//    почта поддержки — ссылкой, сторонних адресов нет, нет прокрутки вбок на телефоне.
// 2) B (старый участник): C присылает заявку → сначала плашка о заявке, закрыл — плашка о документах (ссылки на оба документа),
//    «Понятно» — плашки нет; после перезагрузки — ни одной. 3) D (в аккаунте уже принята эта редакция) — плашки нет.
const { chromium } = require('playwright');
const SITE = 'http://localhost:8099/';
const URL_ = process.env.TEST_SUPABASE_URL, KEY = process.env.TEST_SUPABASE_KEY, TS = process.env.TS_KEY || '';
if (!URL_ || !KEY || /zbjhayjnxlvmpzxpiktg/.test(URL_)) { console.log('Нужен ТЕСТОВЫЙ проект'); process.exit(1); }
const CONFIG = `window.APP_CONFIG = { SUPABASE_URL: ${JSON.stringify(URL_)}, SUPABASE_KEY: ${JSON.stringify(KEY)}, APP_NAME: 'Вопрос дня',
  SITE_URL: 'http://localhost:8099/', TURNSTILE_SITE_KEY: ${JSON.stringify(TS)}, CONTACT_EMAIL: 'support@vopros-dnya.com' };`;
const U = {
  B: { email: 'b-friend@ethereal.email', pass: 'BFriend-2026' },
  C: { email: 'c-new@ethereal.email', pass: 'CNew-2026x' },
  D: { email: 'd-new@ethereal.email', pass: 'DNew-2026x' }
};
const B_ID = '22222222-2222-4222-8222-222222222222';
const results = [], errors = [];
const ok = (c, t) => { results.push((c ? 'ok   ' : 'FAIL ') + t); if (!c) console.log('FAIL ' + t); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function context(browser, who) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await ctx.addInitScript(() => { localStorage.setItem('install-hint-seen', '1'); localStorage.setItem('push-hint-seen', '1'); });
  await ctx.route('**/config.js*', r => r.fulfill({ contentType: 'text/javascript', body: CONFIG }));
  const p = await ctx.newPage();
  p.on('pageerror', e => errors.push(who + ': ' + e.message));
  return p;
}
async function login(p, who) {
  await p.goto(SITE);
  await p.fill('#email', U[who].email); await p.fill('#password', U[who].pass);
  await p.click('button[type=submit]');
  await p.waitForSelector('.bn-item', { timeout: 25000 });
}
const rpc = (p, n, a) => p.evaluate(async ([n, a]) => { const r = await window.AppAPI.sb().rpc(n, a || {}); return r.error ? { err: r.error.message } : { data: r.data }; }, [n, a]);

(async () => {
  const browser = await chromium.launch();

  // 1. Документы
  const L = await context(browser, 'docs');
  const hosts = new Set(); L.on('request', r => hosts.add(new URL(r.url()).host));
  for (const [page, title, n] of [['rules.html', 'Правила пользования сайтом «Вопрос дня»', 11], ['privacy.html', 'Политика приватности сайта «Вопрос дня»', 14]]) {
    const r = await L.goto(SITE + page);
    const d = await L.evaluate(() => ({
      h1: document.querySelector('h1').textContent.trim(),
      ed: document.querySelector('.edition').textContent,
      h2: [...document.querySelectorAll('h2')].map(h => h.textContent.trim()),
      toc: [...document.querySelectorAll('.toc a')].map(a => !!document.getElementById(a.getAttribute('href').slice(1))),
      mail: [...document.querySelectorAll('[data-contact] a')].map(a => a.getAttribute('href')),
      owner: document.body.textContent.includes('Fyodor Fedyaev'),
      wide: document.documentElement.scrollWidth > window.innerWidth + 1
    }));
    ok(r.status() === 200 && d.h1 === title, page + ': заголовок «' + d.h1 + '»');
    ok(/Редакция № 1 от 2 декабря 2026 г\./.test(d.ed), page + ': редакция № 1 от 2 декабря 2026 г.');
    ok(d.h2.length === n && d.h2.every((h, i) => h.startsWith((i + 1) + '. ')), page + ': разделы 1…' + n + ' по порядку');
    ok(d.toc.length === n && d.toc.every(Boolean), page + ': все ссылки содержания ведут на разделы');
    ok(d.mail.length >= 2 && d.mail.every(h => h === 'mailto:support@vopros-dnya.com'), page + ': почта поддержки — ссылкой (' + d.mail.length + ')');
    ok(d.owner, page + ': владелец назван');
    ok(!d.wide, page + ': нет прокрутки вбок на телефоне');
    await L.screenshot({ path: __dirname + '/shots/docs_' + page.replace('.html', '') + '.png', fullPage: false });
  }
  ok([...hosts].every(h => h === 'localhost:8099'), 'документы не обращаются к сторонним адресам (' + [...hosts].join(', ') + ')');
  const priv = await L.evaluate(() => document.body.textContent);
  for (const w of ['Supabase', 'Resend', 'Cloudflare Turnstile', 'GitHub Pages', 'Франкфурт', 'Andmekaitse Inspektsioon', '90 дней', '30 дней', 'local storage'])
    ok(priv.includes(w), 'в политике есть «' + w + '»');
  ok(!/Google Fonts|jsDelivr/.test(priv), 'в политике нет Google Fonts и jsDelivr');

  // 2. C → заявка B; B видит сначала заявку, потом плашку о документах
  const C = await context(browser, 'C'); await login(C, 'C');
  const fr = await rpc(C, 'friend_request', { p_user: B_ID });
  ok(!fr.err, 'C отправил заявку B' + (fr.err ? ' (' + fr.err + ')' : ''));
  const B = await context(browser, 'B'); await login(B, 'B');
  await B.waitForSelector('.fr-notice:not(.wn-notice)', { timeout: 10000 });
  ok(await B.locator('.fr-notice:not(.docs-notice)').count() === 1 && await B.locator('.docs-notice').count() === 0, 'B: сначала плашка о заявке, о документах — пока нет');
  await B.locator('.fr-notice-x').click();
  await B.waitForSelector('.docs-notice', { timeout: 5000 });
  const dn = await B.evaluate(() => { const b = document.querySelector('.docs-notice'); return { t: b.textContent, links: [...b.querySelectorAll('a')].map(a => a.getAttribute('href')) }; });
  ok(/^Мы переписали Правила и Политику приватности подробнее\. Почитать — внизу Профиля\.Понятно$/.test(dn.t.trim()) && !/Суть правил/.test(dn.t) && dn.links.join() === 'rules.html,privacy.html', 'B: закрыл заявку — плашка «Мы переписали Правила и Политику приватности подробнее…» со ссылками на оба документа');
  await B.screenshot({ path: __dirname + '/shots/docs_notice.png' });
  await B.locator('.docs-notice .fr-notice-go').click();
  ok(await B.locator('.docs-notice').count() === 0 && await B.evaluate(() => localStorage.getItem('docs-seen')) === '2026-12-02', 'B: «Понятно» — плашки нет, отметка на устройстве');
  await B.reload(); await B.waitForSelector('.bn-item', { timeout: 25000 }); await sleep(2500);
  ok(await B.locator('.fr-notice:not(.wn-notice)').count() === 0, 'B: после перезагрузки — ни плашки о заявке, ни о документах');

  // 3. D — эта редакция уже принята при регистрации: плашки нет
  const D = await context(browser, 'D'); await login(D, 'D'); await sleep(2500);
  ok(await D.locator('.docs-notice').count() === 0 && await D.evaluate(() => localStorage.getItem('docs-seen')) === '2026-12-02', 'D (принял эту редакцию при регистрации): плашки нет');

  await rpc(C, 'friend_cancel', { p_user: B_ID });
  ok(errors.length === 0, 'ошибок страниц нет' + (errors.length ? ': ' + errors.join(' | ') : ''));
  console.log('\n' + results.join('\n'));
  await browser.close();
})().catch(e => { console.log('СБОЙ', e); process.exit(1); });
