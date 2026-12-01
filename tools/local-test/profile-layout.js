// Профиль на узких экранах (01.12): кнопки «Аватарка / Цвет / Знак» не наезжают на нижнее меню и шапку при прокрутке
// (поверх всего — только пока открыто окошко выбора); нет прокрутки вбок; таблицы «Участники» нет.
// Ширина 360, 390, 412 и режим установленного приложения (390). Запуск: DB=… node profile-layout.js (любая база со stub.sql)
const { execFileSync } = require('child_process');
const B = require('./browser');
const DB = process.env.DB || 'md';
const q = (sql) => execFileSync('psql', ['-h', '/tmp', '-p', '5433', '-U', 'postgres', '-d', DB, '-qAt', '-c', sql]).toString().trim();
const results = [], errors = [];
const ok = (name, cond) => results.push((cond ? 'ok   ' : 'FAIL ') + name);
const U = q('select user_id from public.admins limit 1');

(async () => {
  const browser = await B.launch();
  for (const v of [{ w: 360 }, { w: 390 }, { w: 412 }, { w: 390, pwa: true }]) {
    const tag = v.w + (v.pwa ? ' (приложение)' : '');
    const p = await B.phone(browser, U, errors, { tag, width: v.w, height: 760, standalone: !!v.pwa });
    await p.locator('.bn-item', { hasText: 'Профиль' }).click();
    await p.waitForSelector('.set-row .set-btn');
    await B.sleep(500);
    if (v.pwa) ok(tag + ': сайт видит режим приложения', await p.evaluate(() => window.matchMedia('(display-mode: standalone)').matches && navigator.standalone === true));
    // каждую кнопку подвести под нижнее меню: в этой точке сверху должно быть меню, а не кнопка
    const under = await p.evaluate(async () => {
      const nav = document.querySelector('.bottom-nav').getBoundingClientRect();
      const ny = nav.top + nav.height / 2, out = [];
      for (const b of document.querySelectorAll('.set-row .set-btn')) {
        const r0 = b.getBoundingClientRect();
        window.scrollBy(0, (r0.top + r0.height / 2) - ny);
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        const r = b.getBoundingClientRect();
        const top = document.elementFromPoint(r.left + r.width / 2, ny);
        out.push(!!(top && top.closest('.bottom-nav')));
      }
      return out;
    });
    ok(tag + ': кнопки под нижним меню не вылезают поверх него (' + under.join(',') + ')', under.length === 3 && under.every(Boolean));
    await p.evaluate(() => { const b = document.querySelector('.set-row'); const r = b.getBoundingClientRect(); const nav = document.querySelector('.bottom-nav').getBoundingClientRect(); window.scrollBy(0, r.bottom - nav.top - 24); });
    await B.sleep(200);
    await p.screenshot({ path: __dirname + '/shots/pl_' + v.w + (v.pwa ? '_pwa' : '') + '.png' });
    ok(tag + ': нет прокрутки вбок', await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
    // окошко открыто — кнопки над затемнением (можно сразу переключиться)
    await p.evaluate(() => document.querySelector('.set-row').scrollIntoView({ block: 'center' }));
    await p.locator('.set-btn').first().click();
    await p.waitForSelector('.set-pop:not([hidden])');
    const onTop = await p.evaluate(() => { const b = document.querySelectorAll('.set-row .set-btn')[1].getBoundingClientRect(); const t = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); return !!(t && t.closest('.set-btn')); });
    ok(tag + ': окошко открыто — кнопки над затемнением', onTop);
    await p.keyboard.press('Escape'); await B.sleep(200);
    ok(tag + ': окошко закрыто — кнопки снова обычные', !(await p.locator('.set-wrap.open').count()));
    ok(tag + ': таблицы «Участники» нет', !(await p.locator('.members-wrap, table.board').count()));
    await p.context().close();
  }
  console.log(results.join('\n'));
  console.log(errors.length ? errors.slice(0, 20).join('\n') : 'ошибок на странице нет');
  await browser.close();
  process.exit(results.some(r => r.startsWith('FAIL')) ? 1 : 0);
})();
