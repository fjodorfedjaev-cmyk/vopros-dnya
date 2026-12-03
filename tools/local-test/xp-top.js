// Шкала опыта наверху вместо серии + заметная плашка «Что нового» (03.12.2026), ТОЛЬКО тестовый проект. Перед — company-reset.sql,
// у D «ничего не просмотрено» в «Что нового» (update public.whats_new_seen set last_id = 0 where user_id = '44444444-…'), у остальных — всё просмотрено.
// 1) M (опыта нет, уровень 1), D (ровно на пороге 2-го), B (5-й уровень): «Ур. N» и полоска = данные my_xp (100 × N на уровень).
// 2) B: нажатие на шкалу — окно «Уровень N», «M опыта до уровня N+1», «Серия: K дней», пометка про ×1,5.
// 3) Профиль B: строка «Серия: K дней» в карточке уровня, отдельной карточки серии нет, монеты на месте.
// 4) C отвечает на «Слово дня» → опыт растёт (множитель серии работает) → шкала наверху обновилась.
// 5) Верхняя панель на 360 и 390: рамки не наезжают друг на друга и не выходят за экран, нет прокрутки вбок.
// 6) Плашка «Что нового» крупнее (значок, «Что нового», «N обновлений», кнопка ≥ 44 px), × прячет; «уменьшить движение» — без анимаций.
const { chromium } = require('playwright');
const SITE = 'http://localhost:8099/';
const URL_ = process.env.TEST_SUPABASE_URL, KEY = process.env.TEST_SUPABASE_KEY, TS = process.env.TS_KEY || '';
if (!URL_ || !KEY || /zbjhayjnxlvmpzxpiktg/.test(URL_)) { console.log('Нужен ТЕСТОВЫЙ проект'); process.exit(1); }
const CONFIG = `window.APP_CONFIG = { SUPABASE_URL: ${JSON.stringify(URL_)}, SUPABASE_KEY: ${JSON.stringify(KEY)}, APP_NAME: 'Вопрос дня',
  SITE_URL: 'http://localhost:8099/', TURNSTILE_SITE_KEY: ${JSON.stringify(TS)}, CONTACT_EMAIL: 'support@vopros-dnya.com' };`;
const U = {
  B: { email: 'b-friend@ethereal.email', pass: 'BFriend-2026' },
  C: { email: 'c-new@ethereal.email', pass: 'CNew-2026x' },
  D: { email: 'd-new@ethereal.email', pass: 'DNew-2026x' },
  M: { email: 'admin@test.invalid', pass: 'TestAdmin-12345' }
};
const results = [], errors = [];
const ok = (c, t) => { results.push((c ? 'ok   ' : 'FAIL ') + t); if (!c) console.log('FAIL ' + t); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function login(browser, who, opts) {
  opts = opts || {};
  const ctx = await browser.newContext({ viewport: { width: opts.width || 390, height: 800 }, isMobile: true, hasTouch: true, reducedMotion: opts.reduce ? 'reduce' : 'no-preference' });
  await ctx.addInitScript(() => { localStorage.setItem('install-hint-seen', '1'); localStorage.setItem('push-hint-seen', '1'); localStorage.setItem('docs-seen', '2026-12-02'); });
  await ctx.route('**/config.js*', r => r.fulfill({ contentType: 'text/javascript', body: CONFIG }));
  const p = await ctx.newPage();
  p.on('pageerror', e => errors.push(who + ': ' + e.message));
  p.on('console', m => { if (m.type() === 'error' && !/Failed to load resource|captcha|turnstile/i.test(m.text())) errors.push(who + ' консоль: ' + m.text()); });
  await p.goto(SITE);
  await p.fill('#email', U[who].email); await p.fill('#password', U[who].pass);
  await p.click('button[type=submit]');
  await p.waitForSelector('.bn-item', { timeout: 25000 });
  if (!opts.keepNotices) await p.evaluate(() => document.querySelectorAll('.fr-notice').forEach(n => n.remove()));
  await p.waitForSelector('#xp-chip:not([hidden]) .xp-chip-l', { timeout: 15000 });
  return p;
}
const rpc = (p, n, a) => p.evaluate(async ([n, a]) => { const r = await window.AppAPI.sb().rpc(n, a || {}); return r.error ? { err: r.error.message } : r.data; }, [n, a]);
const chip = p => p.evaluate(() => { const c = document.getElementById('xp-chip'); return { text: c.querySelector('.xp-chip-l').textContent, w: parseFloat(c.querySelector('.xp-mini span').style.width), label: c.getAttribute('aria-label') }; });
function expect(x) { const lo = Number(x.floor), hi = Number(x.next); const have = Math.max(0, Math.floor(Number(x.xp) - lo)), need = Math.max(1, Math.round(hi - lo)); return { pct: Math.round(have / need * 1000) / 10, left: need - have, need }; }

(async () => {
  const browser = await chromium.launch();

  // 1. Уровни и полоски
  for (const who of ['M', 'D', 'B']) {
    const p = await login(browser, who);
    const x = await rpc(p, 'my_xp'), c = await chip(p), e = expect(x);
    ok(c.text === 'Ур. ' + x.level && Math.abs(c.w - e.pct) < 0.2 && (x.next - x.floor) === 100 * x.level && /до уровня \d+ осталось \d+ опыта/.test(c.label),
      '1 ' + who + ': «' + c.text + '», полоска ' + c.w + '% (опыт ' + Math.floor(x.xp) + ', уровень ' + x.level + ', шаг ' + (x.next - x.floor) + ' = 100 × ' + x.level + ')');
    if (who !== 'B') await p.context().close();
    else {
      // 2. Окно шкалы
      await p.click('#xp-chip');
      await p.waitForSelector('.xp-sheet', { timeout: 5000 });
      const sh = await p.locator('.xp-sheet').innerText();
      ok(new RegExp('Уровень ' + x.level).test(sh) && new RegExp(e.left + ' опыта до уровня ' + (x.level + 1)).test(sh) && /Серия: \d+ (день|дня|дней)/.test(sh) && /до ×1,5/.test(sh),
        '2 окно шкалы: «Уровень ' + x.level + '», «' + e.left + ' опыта до уровня ' + (x.level + 1) + '», серия и пометка про ×1,5');
      await p.screenshot({ path: __dirname + '/shots/xp_sheet.png' });
      await p.keyboard.press('Escape');
      ok(await p.locator('.xp-sheet').count() === 0, '2 окно закрывается (Esc)');
      // 3. Профиль
      await p.locator('.bn-item', { hasText: 'Профиль' }).click();
      await p.waitForSelector('.xp-card .xp-streak', { timeout: 10000 });
      const prof = await p.evaluate(() => ({ streak: document.querySelector('.xp-card .xp-streak').textContent, streakCard: [...document.querySelectorAll('.me-card-l')].map(n => n.textContent), coins: !!document.querySelector('.me-card-n.coins') }));
      ok(/Серия: \d+/.test(prof.streak) && !prof.streakCard.includes('Серия дней') && prof.coins, '3 Профиль: «' + prof.streak.trim() + '» в карточке уровня, отдельной карточки серии нет, монеты на месте');
      await p.screenshot({ path: __dirname + '/shots/xp_profile.png' });
      await p.context().close();
    }
  }

  // 4. Опыт начисляется — шкала обновляется
  // опыт за задание даётся раз в день — перебираем участников и задания («Слово», «Вопрос»), пока опыт не начислится
  let done4 = false, msg4 = '';
  for (const who of ['C', 'D', 'A']) {
    if (done4) break;
    if (who === 'A') U.A = { email: 'old-friend@ethereal.email', pass: 'OldFriend-2026' };
    const C = await login(browser, who);
    const x0 = await rpc(C, 'my_xp'), c0 = await chip(C);
    let x1 = x0, used = '';
    for (const k of ['Слово', 'Вопрос']) {
      await C.locator('.bn-item', { hasText: 'Вопрос' }).click();
      await C.click('.day-switch button:has-text("' + k + '")');
      const free = await C.waitForSelector('#answer', { timeout: 8000 }).then(() => true, () => false);
      if (!free) continue;
      await C.fill('#answer', k === 'Слово' ? 'шкала' : 'Шкала уровня — это удобно');
      await C.click('form button[type=submit]');
      if (await C.locator('.fr-vis-sheet').count()) await C.click('.fr-vis-opt:has-text("Все")');
      await sleep(4500);
      await C.evaluate(() => document.querySelectorAll('.lvl-sheet').forEach(n => n.closest('.kc-overlay').remove()));
      x1 = await rpc(C, 'my_xp'); used = k;
      if (Number(x1.xp) > Number(x0.xp)) break;
    }
    const c1 = await chip(C), e1 = expect(x1);
    const gained = Math.round((Number(x1.xp) - Number(x0.xp)) * 100) / 100;
    if (gained > 0) {
      done4 = gained >= 50 && c1.text === 'Ур. ' + x1.level && Math.abs(c1.w - e1.pct) < 0.2 && (c1.w !== c0.w || c1.text !== c0.text);
      msg4 = '4 ' + who + ': «' + used + ' дня» дало ' + gained + ' опыта (50 × множитель серии); шкала обновилась: ' + c0.text + ' ' + c0.w + '% → ' + c1.text + ' ' + c1.w + '%';
      await C.context().close();
      break;
    }
    await C.context().close();
  }
  ok(done4, msg4 || '4 не нашлось участника, которому сегодня ещё не начислен опыт за задание');

  // 5. Верхняя панель на 360 и 390
  for (const w of [360, 390]) {
    const p = await login(browser, 'B', { width: w });
    const r = await p.evaluate(() => {
      const box = s => { const n = document.querySelector(s); if (!n || n.hidden || !n.offsetParent) return null; const b = n.getBoundingClientRect(); return { l: b.left, r: b.right, t: b.top, b: b.bottom, h: b.height }; };
      const parts = [box('header .brand'), box('#points-chip'), box('#xp-chip'), box('header .me .avatar')].filter(Boolean);
      let overlap = false;
      for (let i = 0; i < parts.length; i++) for (let j = i + 1; j < parts.length; j++) { const a = parts[i], b = parts[j]; if (a.l < b.r - 1 && b.l < a.r - 1 && a.t < b.b - 1 && b.t < a.b - 1) overlap = true; }
      return { overlap, out: parts.some(b => b.r > window.innerWidth + 0.5 || b.l < -0.5), wide: document.documentElement.scrollWidth > window.innerWidth + 1, chipH: box('#xp-chip').h, n: parts.length };
    });
    await p.screenshot({ path: __dirname + '/shots/xp_top_' + w + '.png', clip: { x: 0, y: 0, width: w, height: 90 } });
    ok(!r.overlap && !r.out && !r.wide && r.n >= 3 && r.chipH >= 30, w + ' px: заголовок, монеты, шкала и аватар не наезжают и не выходят за экран, прокрутки вбок нет (высота шкалы ' + Math.round(r.chipH) + ' px)');
    await p.context().close();
  }

  // 6. Плашка «Что нового»: крупнее; × прячет; «уменьшить движение» — без анимаций
  const D2 = await login(browser, 'D', { keepNotices: true });
  const has = await D2.waitForSelector('.wn-notice', { timeout: 8000 }).then(() => true, () => false);
  if (has) {
    const n = await D2.evaluate(() => { const b = document.querySelector('.wn-notice'), r = b.getBoundingClientRect(), go = b.querySelector('.fr-notice-go').getBoundingClientRect();
      return { h: r.height, title: (b.querySelector('.wn-n-title') || {}).textContent, sub: (b.querySelector('.wn-n-sub') || {}).textContent, ic: !!b.querySelector('.wn-notice-ic svg'), goH: go.height, anim: getComputedStyle(b.querySelector('.wn-notice-ic')).animationName, border: getComputedStyle(b).borderTopColor }; });
    ok(n.h >= 64 && n.title === 'Что нового' && /^\d+ обновлени(е|я|й)$/.test(n.sub) && n.ic && n.goH >= 43.5 && n.anim === 'wnPulse',
      '6 плашка: высота ' + Math.round(n.h) + ' px, значок, «' + n.title + '», «' + n.sub + '», кнопка ' + Math.round(n.goH) + ' px, один пульс значка [значок ' + n.ic + ', анимация ' + n.anim + ']');
    await D2.screenshot({ path: __dirname + '/shots/xp_wn_notice.png', clip: { x: 0, y: 0, width: 390, height: 140 } });
    await D2.locator('.wn-notice .fr-notice-x').click();
    ok(await D2.locator('.wn-notice').count() === 0 && (await rpc(D2, 'whats_new_unseen')).total > 0, '6 × прячет плашку, просмотренным не отмечает');
  } else ok(false, '6 плашка «Что нового» не появилась');
  await D2.context().close();
  const R = await login(browser, 'D', { keepNotices: true, reduce: true });
  await R.waitForSelector('.wn-notice', { timeout: 8000 }).catch(() => {});
  const rm = await R.evaluate(() => ({ anim: (document.querySelector('.wn-notice .wn-notice-ic') ? getComputedStyle(document.querySelector('.wn-notice .wn-notice-ic')).animationName : 'нет плашки'), tr: getComputedStyle(document.querySelector('#xp-chip .xp-mini span')).transitionDuration }));
  ok(rm.anim === 'none' && /^0s/.test(rm.tr), '6 «уменьшить движение»: пульса нет (' + rm.anim + '), полоска без анимации (' + rm.tr + ')');
  const all = await rpc(R, 'whats_new_unseen');
  await rpc(R, 'whats_new_mark_seen', { p_upto: all.upto });
  await R.context().close();

  ok(errors.length === 0, 'ошибок страниц и консоли нет' + (errors.length ? ': ' + errors.join(' | ') : ''));
  console.log('\n' + results.join('\n'));
  await browser.close();
})().catch(e => { console.log('СБОЙ', e); process.exit(1); });
