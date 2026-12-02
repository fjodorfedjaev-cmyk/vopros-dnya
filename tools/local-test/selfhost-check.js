// Свои шрифты и библиотека Supabase (02.12.2026), ТОЛЬКО тестовый проект Supabase.
// Вход как B, проход по вкладкам; проверка: ни одного запроса к Google Fonts / jsDelivr, вообще никаких сторонних адресов,
// кроме тестового Supabase и капчи Cloudflare; шрифты Golos Text, Literata, IBM Plex Mono загружены с нашего сайта
// (кириллица и латиница); библиотека — vendor/supabase-js/supabase.js; ошибок страницы нет. Правила и политика — тоже без сторонних.
const { chromium } = require('playwright');
const SITE = 'http://localhost:8099/';
const URL_ = process.env.TEST_SUPABASE_URL, KEY = process.env.TEST_SUPABASE_KEY, TS = process.env.TS_KEY || '';
if (!URL_ || !KEY || /zbjhayjnxlvmpzxpiktg/.test(URL_)) { console.log('Нужен ТЕСТОВЫЙ проект'); process.exit(1); }
const CONFIG = `window.APP_CONFIG = { SUPABASE_URL: ${JSON.stringify(URL_)}, SUPABASE_KEY: ${JSON.stringify(KEY)}, APP_NAME: 'Вопрос дня',
  SITE_URL: 'http://localhost:8099/', TURNSTILE_SITE_KEY: ${JSON.stringify(TS)}, CONTACT_EMAIL: 'test@example.com' };`;
const results = [], errors = [], hosts = new Set(), urls = [];
const ok = (c, t) => { results.push((c ? 'ok   ' : 'FAIL ') + t); if (!c) console.log('FAIL ' + t); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const SB_HOST = new URL(URL_).host;

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await ctx.addInitScript(() => { localStorage.setItem('install-hint-seen', '1'); localStorage.setItem('push-hint-seen', '1'); localStorage.setItem('docs-seen', '2026-12-02'); });
  await ctx.route('**/config.js*', r => r.fulfill({ contentType: 'text/javascript', body: CONFIG }));
  ctx.on('request', r => { const u = new URL(r.url()); if (u.protocol.startsWith('http') || u.protocol.startsWith('ws')) { hosts.add(u.host); urls.push(r.url()); } });
  const p = await ctx.newPage();
  p.on('pageerror', e => errors.push('ошибка страницы: ' + e.message));
  p.on('dialog', d => d.accept());
  await p.goto(SITE);
  await p.fill('#email', 'b-friend@ethereal.email'); await p.fill('#password', 'BFriend-2026');
  await p.click('button[type=submit]');
  await p.waitForSelector('.bn-item', { timeout: 25000 });
  ok(await p.evaluate(() => !!(window.supabase && window.supabase.createClient)), 'библиотека Supabase загружена, вход прошёл');
  for (const t of ['Игры', 'Коллекция', 'Друзья', 'Профиль', 'Вопрос']) { await p.locator('.bn-item', { hasText: t }).click(); await sleep(900); }
  await p.evaluate(() => document.fonts.ready);
  const f = await p.evaluate(() => {
    const loaded = [...document.fonts].filter(x => x.status === 'loaded').map(x => x.family.replace(/"/g, '') + ' ' + x.weight);
    return { loaded, check: ['600 20px "Literata"', '400 16px "Golos Text"', '500 12px "IBM Plex Mono"'].map(s => document.fonts.check(s, 'Привет')),
      body: getComputedStyle(document.body).fontFamily };
  });
  const fontUrls = urls.filter(u => /\.woff2/.test(u));
  ok(f.loaded.some(x => /^Golos Text/.test(x)) && f.loaded.some(x => /^Literata/.test(x)) && f.loaded.some(x => /^IBM Plex Mono/.test(x)),
    'шрифты загружены: ' + [...new Set(f.loaded)].join(', '));
  ok(f.check.every(Boolean), 'кириллица в трёх шрифтах готова (document.fonts.check)');
  ok(fontUrls.length > 0 && fontUrls.every(u => u.startsWith(SITE + 'fonts/')), 'файлы шрифтов — с нашего сайта (' + fontUrls.length + ' шт.)');
  ok(urls.some(u => u.startsWith(SITE + 'vendor/supabase-js/supabase.js')), 'библиотека — vendor/supabase-js/supabase.js');
  ok(!urls.some(u => /591\.supabase\.js/.test(u)), 'запасной кусок библиотеки (591) не нужен браузеру');
  await p.screenshot({ path: __dirname + '/shots/selfhost_question.png' });

  for (const page of ['rules.html', 'privacy.html']) { const r = await p.goto(SITE + page); ok(r.status() === 200, page + ' открывается'); }
  const bad = [...hosts].filter(h => h !== 'localhost:8099' && h !== SB_HOST && h !== 'challenges.cloudflare.com');
  ok(![...hosts].some(h => /googleapis|gstatic|jsdelivr/.test(h)), 'ни одного запроса к Google Fonts и jsDelivr');
  ok(bad.length === 0, 'сторонних адресов нет (были: ' + [...hosts].join(', ') + ')');
  ok(errors.length === 0, 'ошибок страницы нет' + (errors.length ? ': ' + errors.join(' | ') : ''));
  console.log('\n' + results.join('\n'));
  await browser.close();
})().catch(e => { console.log('СБОЙ', e); process.exit(1); });
