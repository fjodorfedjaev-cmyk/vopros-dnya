// Всплывающие окна и меню (25.12.2026): закрываются касанием мимо — и так, как это делает iPhone (Safari не присылает click
// по «пустому» месту: здесь касание — только pointerdown/pointerup), первое нажатие мимо только закрывает (кнопка под пальцем
// не срабатывает), «Назад» на телефоне закрывает верхнее окно и не уводит со страницы, смена вкладки закрывает меню,
// нажатия внутри работают. Окно выбора игр, меню ответа (и его «Реакция»), меню «⋯» в «Друзьях», мини-профиль.
// База: ./full-db.sh md, сайт: DB=md node server.js. Запуск: DB=md node popups.js
const B = require('./browser');
const { execFileSync } = require('child_process');
const q = (sql) => execFileSync('psql', ['-h', '/tmp', '-p', '5433', '-U', 'postgres', '-d', process.env.DB || 'md', '-qAt', '-c', sql]).toString().trim();
const me = q('select user_id from public.admins limit 1');
const friend = q(`select id from public.profiles where id <> '${me}' order by created_at limit 1`);
const t = '2026-11-18T08:00:00Z';
const tables = {
  answers: [
    { id: 1, user_id: me, body: 'Мой ответ', created_at: t, updated_at: t, profiles: { display_name: 'Федя', color: '#E8743B', avatar: null } },
    { id: 2, user_id: friend, body: 'Ответ друга', created_at: t, updated_at: t, profiles: { display_name: 'Аня', color: '#4C8BF5', avatar: null } }
  ]
};
const results = [];
const ok = (name, cond) => results.push((cond ? 'ok   ' : 'FAIL ') + name);
// касание как на iPhone по «пустому» месту: только pointer-события, click не приходит
async function iosTap(p, x, y) {
  return p.evaluate(([x, y]) => {
    const el = document.elementFromPoint(x, y);
    const o = { bubbles: true, cancelable: true, clientX: x, clientY: y, pointerId: 7, isPrimary: true, pointerType: 'touch', button: 0 };
    el.dispatchEvent(new PointerEvent('pointerdown', o)); el.dispatchEvent(new PointerEvent('pointerup', o));
    return el.tagName + '.' + el.className;
  }, [x, y]);
}
const blank = (p) => iosTap(p, 195, 18);   // шапка — мимо всех окошек
const back = async (p) => { await p.evaluate(() => history.back()); await B.sleep(350); };
const stays = async (p) => (await p.locator('.bn-item').count()) > 0 && p.url().startsWith('http://localhost:8099/');

(async () => {
  const browser = await B.launch(), errors = [];
  const p = await B.phone(browser, me, errors, { tag: 'я', width: 360, mode: 'durak' });

  // 1. Окно выбора игр
  await p.locator('.bn-item', { hasText: 'Игры' }).click();
  await p.waitForSelector('.game-switch');
  const cards = p.locator('.game-switch button', { hasText: 'Карты' });
  await cards.click(); await B.sleep(200);
  ok('«Карты» открывают окно выбора игр', await p.locator('.cards-pick').count() === 1);
  const under = await blank(p); await B.sleep(250);
  ok('касание мимо, как на iPhone (без click), закрывает окно [' + under + ']', !(await p.locator('.cards-pick').count()));
  await cards.click(); await B.sleep(200);
  const before = await p.evaluate(() => localStorage.getItem('game-mode'));
  await p.locator('.game-switch button', { hasText: 'Казино' }).tap(); await B.sleep(300);   // настоящее касание по другой кнопке
  ok('первое нажатие по другой кнопке только закрывает окно (раздел не сменился, «Казино» не открылось)',
    !(await p.locator('.cards-pick').count()) && await p.evaluate(() => localStorage.getItem('game-mode')) === before);
  await cards.click(); await B.sleep(200);
  await back(p);
  ok('«Назад» закрывает окно и не уводит со страницы', !(await p.locator('.cards-pick').count()) && await stays(p) && await p.locator('.game-switch').count() === 1);
  await cards.click(); await B.sleep(200);
  await p.locator('.cards-pick button', { hasText: 'Покер' }).tap(); await B.sleep(500);
  ok('внутри окна нажатие работает: открылся «Покер»', await p.evaluate(() => localStorage.getItem('game-mode')) === 'poker' && !(await p.locator('.cards-pick').count()));
  await cards.click(); await B.sleep(200);
  await p.locator('.bn-item', { hasText: 'Друзья' }).tap(); await B.sleep(500);
  ok('переход на другую вкладку: вкладка сменилась сразу, окно закрыто', await p.locator('.bn-item[aria-current="page"]', { hasText: 'Друзья' }).count() === 1);
  await p.locator('.bn-item', { hasText: 'Игры' }).click(); await B.sleep(300);
  ok('вернулся в «Игры» — окно не открыто', !(await p.locator('.cards-pick').count()));
  ok('лишних шагов в истории не осталось', await p.evaluate(() => !(history.state && history.state.vdPop)));

  // 2. Меню «⋯» в окне «Пригласи друга» (окно снизу поверх экрана)
  await p.evaluate(() => localStorage.setItem('mock-rpc', JSON.stringify({ my_invite: { code: 'testcode1', next_change_at: null, used: 0 } })));
  await p.locator('.bn-item', { hasText: 'Друзья' }).click(); await B.sleep(600);
  await p.getByRole('button', { name: /Пригласить друга/ }).first().click();
  await p.waitForSelector('.fr-sheet .fr-more > button', { timeout: 6000 });
  const more = p.locator('.fr-sheet .fr-more > button').first();
  await more.click(); await B.sleep(200);
  const opened = await p.locator('.fr-menu').count() === 1;
  const sb = await p.locator('.fr-sheet').boundingBox();
  await iosTap(p, sb.x + sb.width / 2, sb.y + sb.height - 12); await B.sleep(250);
  ok('окно «Пригласи друга»: меню «⋯» закрывается касанием мимо внутри окна (iPhone), окно остаётся', opened && !(await p.locator('.fr-menu').count()) && await p.locator('.fr-sheet').count() === 1);
  await more.click(); await B.sleep(200);
  await back(p);
  ok('«Назад»: сначала закрывается меню «⋯», окно остаётся', !(await p.locator('.fr-menu').count()) && await p.locator('.fr-sheet').count() === 1);
  await back(p);
  ok('ещё раз «Назад» — закрывается окно, сайт на месте', !(await p.locator('.fr-sheet').count()) && await stays(p));
  await p.evaluate(() => localStorage.removeItem('mock-rpc'));

  // 3. Ответы: меню по нажатию на чужой ответ (и его «Реакция»); мини-профиль
  await p.evaluate((tb) => localStorage.setItem('mock-tables', JSON.stringify(tb)), tables);
  await p.reload(); await p.waitForSelector('.ans:not(.mine) .ans-body', { timeout: 15000 });
  const fc = p.locator('.ans', { hasText: 'Ответ друга' });
  const tapAns = async () => { const fb = await fc.locator('.ans-body').boundingBox(); await p.touchscreen.tap(fb.x + 10, fb.y + fb.height / 2); await B.sleep(250); };
  await tapAns();
  await p.locator('.amenu .menu-item', { hasText: 'Реакция' }).click(); await B.sleep(200);
  const pk = await p.locator('.amenu .rx-grid').count() === 1;
  await blank(p); await B.sleep(250);
  ok('выбор реакции закрывается касанием мимо (iPhone)', pk && !(await p.locator('.amenu').count()));
  await tapAns();
  await back(p);
  ok('меню ответа закрывается «Назад»', !(await p.locator('.amenu').count()) && await stays(p));
  await tapAns();
  const mn = await p.locator('.amenu').count() === 1;
  await blank(p); await B.sleep(250);
  ok('меню ответа закрывается касанием мимо (iPhone)', mn && !(await p.locator('.amenu').count()));
  await tapAns();
  const pb = await fc.locator('.person').first().boundingBox();
  await p.touchscreen.tap(pb.x + 8, pb.y + pb.height / 2); await B.sleep(300);
  ok('меню открыто — касание по имени только закрыло меню (мини-профиль не открылся)', !(await p.locator('.amenu').count()) && !(await p.locator('.pf').count()));
  await fc.locator('.person').first().click();
  await p.waitForSelector('.pf', { timeout: 5000 }); await B.sleep(200);
  await back(p);
  ok('мини-профиль закрывается «Назад»', !(await p.locator('.pf').count()) && await stays(p));
  await p.evaluate(() => localStorage.removeItem('mock-tables'));

  await p.screenshot({ path: __dirname + '/shots/popups_360.png' });
  console.log(results.join('\n'));
  console.log(errors.length ? errors.slice(0, 20).join('\n') : 'ошибок на странице нет');
  await browser.close();
  process.exit(results.some(r => r.startsWith('FAIL')) || errors.length ? 1 : 0);
})().catch(e => { console.error('СБОЙ', e); console.log(results.join('\n')); process.exit(1); });
