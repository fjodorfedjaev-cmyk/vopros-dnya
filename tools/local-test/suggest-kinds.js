// Сценарий «Предложения по видам» и страница «Админ» (01.12): в «Свой вопрос» — только форма и «Мои предложения» выбранного вида,
// без очереди и значков админа; очередь — Профиль → «Админ» (переключатель Вопрос / Слово / Выбор со счётчиками), там же
// «Проверить паки» и тестовые комнаты с ботами; у обычного участника кнопки «Админ» нет, страница — «только для админа».
// Поле текста не растягивается рукой и само подстраивает высоту.
// Предложения подставляются через localStorage 'mock-rpc'. Запуск: DB=… node suggest-kinds.js (любая база со stub.sql)
const { execFileSync } = require('child_process');
const B = require('./browser');
const DB = process.env.DB || 'pf';
const q = (sql) => execFileSync('psql', ['-h', '/tmp', '-p', '5433', '-U', 'postgres', '-d', DB, '-qAt', '-c', sql]).toString().trim();
const results = [];
const ok = (name, cond) => results.push((cond ? 'ok   ' : 'FAIL ') + name);
const A = q('select user_id from public.admins limit 1');
const now = new Date().toISOString();
const pending = [
  { s_id: 1, s_kind: 'question', s_text: 'Что ты терпишь, хотя давно пора перестать?', s_options: null, s_created: now },
  { s_id: 2, s_kind: 'question', s_text: 'Какая твоя самая вредная привычка?', s_options: null, s_created: now },
  { s_id: 3, s_kind: 'fill', s_text: 'Лучший завтрак — это ___', s_options: null, s_created: now },
  { s_id: 4, s_kind: 'poll', s_text: 'Что взять в поход?', s_options: ['Палатку', 'Гамак', 'Ничего', 'Друга'], s_created: now }
];
const mine = [
  { s_id: 10, s_kind: 'question', s_text: 'Мой вопрос про котов, очень длинный, чтобы проверить, что поле само растёт в высоту, когда текста много и он не помещается в две строки', s_status: 'pending', s_options: null },
  { s_id: 11, s_kind: 'fill', s_text: 'Моя фраза ___', s_status: 'approved', s_options: null }
];
(async () => {
  const browser = await B.launch(), errors = [];
  const p = await B.phone(browser, A, errors, { tag: 'админ' });
  await p.evaluate(([pe, mi]) => localStorage.setItem('mock-rpc', JSON.stringify({ admin_suggestions: pe, my_suggestions: mi })), [pending, mine]);
  await p.reload(); await p.waitForSelector('.bn-item');
  await p.locator('.bn-item', { hasText: 'Вопрос' }).click();
  await p.waitForSelector('.sug-btn');
  await B.sleep(600);
  ok('«Предложить» во «Вопросе» — без значка админа', !(await p.locator('#sug-badge').count()) && !(await p.locator('.sug-btn .seg-badge').count()));
  await p.locator('.sug-btn').click();
  await p.waitForSelector('#sug-mine');
  await B.sleep(300);
  const segTxt = await p.locator('#sug-form .segment button').allInnerTexts();
  ok('«Свой вопрос»: очереди админа нет, на переключателе без счётчиков', !(await p.locator('#sug-admin').count()) && segTxt.join('/').replace(/\s+/g, '') === 'Вопрос/Слово/Выбор');
  ok('«Мои предложения» «Вопрос»: только вопрос', await p.locator('#sug-mine .sug-item').count() === 1 && (await p.locator('#sug-mine').innerText()).includes('про котов'));
  const ta = p.locator('#sug-form textarea');
  const rz2 = await ta.first().evaluate(n => getComputedStyle(n).resize);
  const h1 = (await ta.boundingBox()).height;
  await ta.fill('Очень длинный вопрос '.repeat(8));
  await B.sleep(150);
  const h2 = (await ta.boundingBox()).height;
  ok('поле не растягивается рукой и само растёт под текст: ' + Math.round(h1) + ' → ' + Math.round(h2), rz2 === 'none' && h2 > h1 + 20);

  // Профиль → «Админ»
  await p.locator('.bn-item', { hasText: 'Профиль' }).click();
  await p.waitForSelector('.adm-link');
  ok('в Профиле кнопка «Админ» со значком 4 (все ждущие)', (await p.locator('#adm-badge').innerText()).trim() === '4');
  await p.evaluate(() => localStorage.setItem('adm-tab', 'sug'));
  await p.locator('.adm-link').click();
  await p.waitForSelector('#sug-admin .sug-item');
  await B.sleep(300);
  await p.screenshot({ path: __dirname + '/shots/adm_page.png', fullPage: true });
  const aSeg = await p.locator('#adm-sug .segment button').allInnerTexts();
  ok('«Админ»: переключатель Вопрос 2 · Слово 1 · Выбор 1', /Вопрос\s*2/.test(aSeg[0]) && /Слово\s*1/.test(aSeg[1]) && /Выбор\s*1/.test(aSeg[2]));
  ok('очередь «Вопрос»: 2 вопроса, без фраз и «Выбора»', await p.locator('#sug-admin .sug-item').count() === 2 && !(await p.locator('#sug-admin .sug-item', { hasText: 'Лучший завтрак' }).count()));
  const rz = await p.locator('#sug-admin textarea').first().evaluate(n => getComputedStyle(n).resize);
  ok('поле правки в очереди не растягивается рукой (resize: ' + rz + ')', rz === 'none');
  await p.locator('#adm-sug .segment button', { hasText: 'Слово' }).click();
  await B.sleep(200);
  ok('«Слово»: в очереди 1 фраза', await p.locator('#sug-admin .sug-item').count() === 1 && /ждут проверки · 1/i.test(await p.locator('#sug-admin').innerText()));
  await p.locator('#adm-sug .segment button', { hasText: 'Выбор' }).click();
  await B.sleep(200);
  ok('«Выбор»: в очереди 1 с 4 вариантами', await p.locator('#sug-admin .sug-item').count() === 1 && await p.locator('#sug-admin .sug-opts input').count() === 4);
  await p.locator('.adm-tab', { hasText: 'Паки' }).click(); await B.sleep(200);
  const pvBtn = await p.getByRole('button', { name: 'Открыть проверку паков' }).count();
  await p.locator('.adm-tab', { hasText: 'Тестовые комнаты' }).click(); await B.sleep(200);
  ok('в «Админ»: раздел «Паки» — «Открыть проверку паков», раздел «Тестовые комнаты» — Дурак / Покер / Верю',
    pvBtn === 1 && (await p.locator('.adm-card .co-play-acts button').allInnerTexts()).join('/') === 'Дурак/Покер/Верю — не верю');
  await p.locator('.adm-card .co-play-acts button', { hasText: 'Дурак' }).click();
  await p.waitForSelector('.dk-test-chip[aria-pressed="true"]', { timeout: 8000 });
  ok('«Дурак» со страницы «Админ» → форма новой комнаты в тестовом режиме', await p.getByRole('button', { name: 'Открыть тестовую комнату' }).count() === 1);
  await p.evaluate(() => window.AppAPI.go('admin'));
  await p.waitForSelector('.adm-tabs');
  await p.locator('.adm-tab', { hasText: 'Паки' }).click(); await B.sleep(200);
  await p.getByRole('button', { name: 'Открыть проверку паков' }).click();
  await B.sleep(1500);
  const hasPack = q(`select count(*) from public.cards where rarity = 'pack'`) !== '0';
  ok('«Открыть проверку паков» → ' + (hasPack ? 'Коллекция в режиме проверки' : 'в базе нет пака — понятное сообщение'),
    hasPack ? await p.locator('section.kpv').count() === 1 : /Проверка паков недоступна/.test(await p.locator('.toast').innerText().catch(() => '')));
  await p.screenshot({ path: __dirname + '/shots/adm_pv.png' });

  // обычный участник
  const O = q(`select id from public.profiles where id not in (select user_id from public.admins) order by created_at limit 1`);
  const o = await B.phone(browser, O, errors, { tag: 'друг' });
  await o.locator('.bn-item', { hasText: 'Профиль' }).click();
  await o.waitForSelector('.me-cards'); await B.sleep(800);
  ok('у обычного участника кнопки «Админ» нет', !(await o.locator('.adm-link').count()));
  await o.evaluate(() => window.AppAPI.go('admin'));
  await B.sleep(1200);
  ok('страница «Админ» у обычного — «только для админа»', (await o.locator('#app').innerText()).includes('только для админа') && !(await o.locator('#sug-admin').count()));

  console.log(results.join('\n'));
  console.log(errors.length ? errors.slice(0, 20).join('\n') : 'ошибок на странице нет');
  await browser.close();
  process.exit(results.some(r => r.startsWith('FAIL')) ? 1 : 0);
})();
