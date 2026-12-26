// Новый вид «Вопроса дня» (26.12.2026): карточка вопроса с «Твой ответ», лента с реакциями справа и двумя последними
// комментариями, меню по нажатию на ответ, «Обсуждение» снизу, правка комментария, подсказка при первом заходе.
// Локально: ./full-db.sh an && psql … -f feed-stub.sql -f ../../supabase/comments/01_edit.sql, потом ans-seed.sql,
// DB=an node server.js, и  DB=an node answers-redesign.js   (ширина — WIDTHS="360,390,430")
const B = require('./browser');
const { execFileSync } = require('child_process');
const DB = process.env.DB || 'an';
const q = (sql) => execFileSync('psql', ['-h', '/tmp', '-p', '5433', '-U', 'postgres', '-d', DB, '-qAt', '-c', sql]).toString().trim();
const shot = B.shooter(__dirname + '/shots');
const fail = [];
const check = (ok, what) => { if (!ok) fail.push(what); console.log((ok ? 'ok  ' : 'FAIL') + ' ' + what); };
const id = (name) => q(`select id from public.profiles where display_name = '${name}'`);
const ansOf = (name, kind) => q(`select a.id from public.answers a join public.profiles p on p.id = a.user_id where p.display_name = '${name}' and a.day = public.today_tallinn() and a.kind = '${kind || 'question'}'`);
const cardOf = (p, name) => p.locator('#friends .card.ans', { has: p.locator('.ans-name', { hasText: name }) });

async function open(browser, who, errors, width, fresh) {
  const p = await B.phone(browser, id(who), errors, { tag: who, width });
  await p.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: 'http://localhost:8099' });
  await p.evaluate((fresh) => { localStorage.setItem('local-feed', '1'); localStorage.setItem('local-sug', '1'); if (fresh) Object.keys(localStorage).filter(k => k.indexOf('ans-hint:') === 0).forEach(k => localStorage.removeItem(k)); }, fresh);
  await p.reload();
  await p.waitForSelector('#answer-sect .card');
  await B.sleep(600);
  return p;
}
async function answer(p, text) {
  await p.fill('#answer', text);
  await p.click('#answer-sect button[type=submit]');
  await B.sleep(700);
  if (await p.locator('.fr-vis-opt').count()) {   // самый первый ответ: «Кто увидит твой ответ»
    await p.locator('.fr-vis-opt').first().click();
    const go = p.locator('.kc-overlay button.primary');
    if (await go.count()) await go.first().click();
  }
  await p.waitForSelector('.ans.mine', { timeout: 8000 });
  await B.sleep(900);
}
// меню открыто, видно целиком, не заходит под нижнее меню и за края
async function menuBox(p) {
  return p.evaluate(() => {
    const m = document.querySelector('.amenu'); if (!m) return null;
    const r = m.getBoundingClientRect(), nav = document.querySelector('.bottom-nav'), nr = nav ? nav.getBoundingClientRect() : null;
    const top = document.elementFromPoint(r.left + r.width / 2, r.top + Math.min(30, r.height / 2));
    return { ok: r.left >= 0 && r.right <= window.innerWidth && r.top >= 0 && r.bottom <= (nr && nr.height ? nr.top : window.innerHeight),
      onTop: !!(top && m.contains(top)), items: [...m.querySelectorAll('button')].map(b => b.textContent.trim()), small: [...m.querySelectorAll('.menu-item')].filter(b => b.getBoundingClientRect().height < 40).length };
  });
}

(async () => {
  const browser = await B.launch(), errors = [];
  const widths = (process.env.WIDTHS || '360,390,430').split(',').map(Number);
  execFileSync('psql', ['-h', '/tmp', '-p', '5433', '-U', 'postgres', '-d', DB, '-q', '-f', __dirname + '/ans-seed.sql']);
  q(`delete from public.user_blocks where blocker = '${id('Аня')}' or blocked = '${id('Аня')}'`);
  q(`delete from public.answers where user_id = '${id('Аня')}' and day = public.today_tallinn()`);
  q(`update public.answers set visibility = 'all' where day = public.today_tallinn(); update public.comments set hidden_at = null, hidden_reason = null`);

  // ===== 1. Аня отвечает: главная карточка, лента, подсказка =====
  let p = await open(browser, 'Аня', errors, 390, true);
  check(!(await p.locator('#friends .card.ans').count()), 'до ответа ленты нет');
  await answer(p, 'Да, но только после обеда и с печеньками');
  const mine = p.locator('#answer-sect .ans.mine');
  check(await mine.locator('.qtext').count() === 1 && await mine.locator('hr.divider').count() === 1, 'одна карточка: вопрос, тонкая линия');
  check(/ТВОЙ ОТВЕТ|Твой ответ/i.test(await mine.locator('.my-lbl').textContent()) && /Видят: Все/.test(await mine.locator('.my-vis').textContent()), '«Твой ответ» и справа «Видят: Все»');
  check(await p.locator('.ans-hint').count() === 1, 'подсказка при первом заходе');
  check(!(await p.locator('.ans-more, .cmt-btn, .react.add').count()), 'на карточках нет «⋯», «💬» и «🙂+»');
  await shot(p, 'ar_feed_390');
  // превью комментариев: 0, 1, 2, 4
  const peek = async (n) => { const c = cardOf(p, n); return (await c.locator('.cmt-peek').count()) ? (await c.locator('.cmt-peek').innerText()).replace(/\s+/g, ' ').trim() : ''; };
  check(await peek('Никита') === '', '0 комментариев — блока нет');
  check(/^Никита Девяностые/.test(await peek('Соня')), '1 комментарий');
  check(/^Тая Коротко и ясно Соня Жёстко$/.test(await peek('Настя')), '2 комментария — от раннего к позднему, без «Ещё»');
  check(/^Ещё 2 Настя А кот\? Никита И ещё/.test(await peek('Тая')), '4 комментария — «Ещё 2» и два последних');
  const ell = await cardOf(p, 'Тая').locator('.cp-line').last().evaluate(e => e.scrollWidth > e.clientWidth && getComputedStyle(e).textOverflow === 'ellipsis');
  check(ell, 'длинный комментарий — одной строкой с многоточием');
  // реакции справа от текста
  const side = await cardOf(p, 'Никита').evaluate(c => { const b = c.querySelector('.ans-body').getBoundingClientRect(), r = c.querySelector('.rx').getBoundingClientRect(); return r.left >= b.right - 1 && Math.abs(r.top - b.top) < 12; });
  check(side, 'реакции справа от текста');
  // подсказка закрывается нажатием и больше не появляется
  await p.locator('.ans-hint').click();
  check(!(await p.locator('.ans-hint').count()), 'подсказка закрылась по нажатию');

  // ===== 2. Реакция нажатием на счётчик =====
  const laugh = cardOf(p, 'Никита').locator('.rxc[data-code="laugh"]');
  await laugh.click(); await B.sleep(500);
  check(await laugh.getAttribute('aria-pressed') === 'true' && (await laugh.locator('.n').textContent()) === '3', 'нажал на 😂 2 — стало 3 и моя');
  check(q(`select emoji from public.reactions where answer_id = ${ansOf('Никита')} and user_id = '${id('Аня')}'`) === 'laugh', 'реакция записана в базе');
  await laugh.click(); await B.sleep(500);
  check(await laugh.getAttribute('aria-pressed') === 'false' && (await laugh.locator('.n').textContent()) === '2', 'нажал ещё раз — убрал свою');
  check(q(`select count(*) from public.reactions where answer_id = ${ansOf('Никита')} and user_id = '${id('Аня')}'`) === '0', 'и в базе убрана');

  // ===== 3. Меню чужого ответа =====
  await cardOf(p, 'Настя').locator('.ans-body').click(); await B.sleep(300);
  let mb = await menuBox(p);
  check(mb && mb.ok && mb.onTop, 'меню чужого ответа открылось рядом, видно целиком и поверх соседних карточек');
  check(mb && mb.items.join('|') === 'Ответить|Скопировать|Реакция|Пожаловаться', 'пункты: Ответить, Скопировать, Реакция, Пожаловаться');
  check(await p.locator('.amenu .menu-sep + .menu-item.report').count() === 1, '«Пожаловаться» отделено чертой, приглушённо-красное');
  check(mb && !mb.small, 'пункты меню не ниже 40 px');
  await shot(p, 'ar_menu_other');
  await p.locator('.amenu .menu-item', { hasText: 'Скопировать' }).click(); await B.sleep(300);
  check(/Скопировано/.test(await p.locator('.toast').textContent().catch(() => '')), '«Скопировать» — «Скопировано»');
  check((await p.evaluate(() => navigator.clipboard.readText().catch(() => ''))) === 'Нет.', 'в буфере текст ответа');
  // закрытие нажатием мимо
  await cardOf(p, 'Настя').locator('.ans-body').click(); await B.sleep(200);
  await p.mouse.click(5, 300); await B.sleep(300);
  check(!(await p.locator('.amenu').count()), 'нажатие мимо закрывает меню');
  // «Назад» на телефоне
  await cardOf(p, 'Настя').locator('.ans-body').click(); await B.sleep(300);
  await p.goBack(); await B.sleep(400);
  check(!(await p.locator('.amenu').count()) && await p.locator('#friends').count() === 1, '«Назад» закрывает меню и остаётся на странице');
  // Реакция из меню
  await cardOf(p, 'Соня').locator('.ans-body').click(); await B.sleep(200);
  await p.locator('.amenu .menu-item', { hasText: 'Реакция' }).click(); await B.sleep(200);
  check(await p.locator('.amenu .rx-grid .pick').count() === 20, '«Реакция» — все эмодзи рядом с карточкой');
  mb = await menuBox(p); check(mb && mb.ok, 'сетка реакций не вылезает за экран');
  await shot(p, 'ar_menu_react');
  await p.locator('.amenu .pick[title="огонь"]').click(); await B.sleep(500);
  check(await cardOf(p, 'Соня').locator('.rxc.on[data-code="fire"]').count() === 1, 'реакция из меню появилась на карточке');
  check(q(`select emoji from public.reactions where answer_id = ${ansOf('Соня')} and user_id = '${id('Аня')}'`) === 'fire', '…и в базе');
  // двойное нажатие — ❤️ (меняет мою реакцию)
  await cardOf(p, 'Соня').locator('.ans-body').dblclick(); await B.sleep(600);
  check(await cardOf(p, 'Соня').locator('.rxc.on[data-code="heart"]').count() === 1 && !(await p.locator('.amenu').count()), 'двойное нажатие — ❤️, меню не остаётся');
  // Пожаловаться — прежнее окно жалобы
  await cardOf(p, 'Соня').locator('.ans-body').click(); await B.sleep(200);
  await p.locator('.amenu .menu-item', { hasText: 'Пожаловаться' }).click(); await B.sleep(400);
  check(await p.locator('.kc-overlay .md-title, .kc-overlay h2', { hasText: 'Пожаловаться' }).count() >= 1 || await p.locator('.kc-overlay', { hasText: 'Пожаловаться' }).count() >= 1, '«Пожаловаться» открывает окно жалобы');
  await p.keyboard.press('Escape'); await B.sleep(200);
  if (await p.locator('.kc-overlay').count()) { await p.locator('.kc-overlay .kc-close, .kc-overlay .pf-close').first().click().catch(() => {}); await B.sleep(200); }

  // ===== 4. Клавиатура =====
  const body = cardOf(p, 'Никита').locator('.ans-body');
  await body.focus(); await p.keyboard.press('Enter'); await B.sleep(200);
  check(await p.evaluate(() => document.activeElement && document.activeElement.closest('.amenu') && document.activeElement.textContent.trim()) === 'Ответить', 'Enter открывает меню, фокус на первом пункте');
  await p.keyboard.press('ArrowDown');
  check(await p.evaluate(() => document.activeElement.textContent.trim()) === 'Скопировать', 'стрелка вниз — следующий пункт');
  await p.keyboard.press('Escape'); await B.sleep(200);
  check(!(await p.locator('.amenu').count()) && await p.evaluate(() => document.activeElement.classList.contains('ans-body')), 'Esc закрывает, фокус возвращается на ответ');

  // ===== 5. «Ответить» — «Обсуждение» =====
  await cardOf(p, 'Тая').locator('.ans-body').click(); await B.sleep(200);
  await p.locator('.amenu .menu-item', { hasText: 'Ответить' }).click(); await B.sleep(500);
  check(await p.locator('.th-sheet').count() === 1, '«Ответить» открывает панель снизу');
  check(await p.locator('.th-orig .ans-body').count() === 1 && await p.locator('.th-list .cmt').count() === 4, 'в панели — исходный ответ и все 4 комментария');
  check(await p.evaluate(() => document.activeElement && document.activeElement.id === 'th-input'), 'курсор в поле ввода');
  check(await p.evaluate(() => { const o = document.querySelector('.th-overlay'); return !window.visualViewport || (o.style.height !== '' && o.style.top !== ''); }), 'панель подстраивается под видимую часть экрана (клавиатура)');
  await p.screenshot({ path: __dirname + '/shots/ar_thread.png' });
  await p.keyboard.type('Печеньки — сила');
  await p.keyboard.press('Enter'); await B.sleep(700);
  check(await p.locator('.th-list .cmt-body', { hasText: 'Печеньки — сила' }).count() === 1, 'новый комментарий сразу в панели');
  check(/Ты Печеньки — сила$/.test(await peek('Тая')), 'и сразу среди двух последних на карточке');
  check(/^Ещё 3/.test(await peek('Тая')), '«Ещё 3»');
  // правка своего комментария
  await p.locator('.th-list .cmt', { hasText: 'Печеньки — сила' }).locator('.cmt-main').click(); await B.sleep(200);
  check((await menuBox(p) || {}).items.join('|') === 'Скопировать|Изменить|Удалить', 'меню своего комментария: Скопировать, Изменить, Удалить');
  await p.locator('.amenu .menu-item', { hasText: 'Изменить' }).click(); await B.sleep(200);
  check(await p.inputValue('#th-input') === 'Печеньки — сила' && await p.locator('.th-edit:not([hidden])').count() === 1, '«Изменить» — текст в поле, плашка «Изменение комментария»');
  await p.fill('#th-input', 'Печеньки — сила!!!');
  await p.keyboard.press('Enter'); await B.sleep(700);
  check(await p.locator('.th-list .cmt', { hasText: 'Печеньки — сила!!!' }).locator('.cmt-time', { hasText: 'изменён' }).count() === 1, 'после правки — «изменён»');
  check(q(`select body || '|' || (edited_at is not null) from public.comments where user_id = '${id('Аня')}'`) === 'Печеньки — сила!!!|true', 'в базе текст и отметка правки');
  check(/Печеньки — сила!!!$/.test(await peek('Тая')), 'карточка обновилась после правки');
  // чужой комментарий: Ответить / Реакция / Скопировать / Пожаловаться
  await p.locator('.th-list .cmt', { hasText: 'А кот?' }).locator('.cmt-main').click(); await B.sleep(200);
  check((await menuBox(p) || {}).items.join('|') === 'Ответить|Реакция|Скопировать|Пожаловаться', 'меню чужого комментария');
  await p.locator('.amenu .menu-item', { hasText: 'Ответить' }).click(); await B.sleep(200);
  check(/^@Настя /.test(await p.inputValue('#th-input')), '«Ответить» на комментарий — @Имя в поле');
  await p.fill('#th-input', '');
  // удаление своего
  await p.locator('.th-list .cmt', { hasText: 'Печеньки' }).locator('.cmt-main').click(); await B.sleep(200);
  await p.locator('.amenu .menu-item', { hasText: 'Удалить' }).click(); await B.sleep(200);
  await p.locator('.amenu .btn.danger', { hasText: 'Удалить' }).click(); await B.sleep(700);
  check(!(await p.locator('.th-list .cmt', { hasText: 'Печеньки' }).count()) && q(`select count(*) from public.comments where user_id = '${id('Аня')}'`) === '0', 'удаление комментария — из панели и из базы');
  check(/^Ещё 2 Настя А кот\? Никита/.test(await peek('Тая')), 'карточка снова с двумя последними');
  await p.keyboard.press('Escape'); await B.sleep(300);
  check(!(await p.locator('.th-sheet').count()), 'Esc закрывает панель');
  // превью открывает панель (без клавиатуры)
  await cardOf(p, 'Настя').locator('.cmt-peek').click(); await B.sleep(400);
  check(await p.locator('.th-sheet').count() === 1 && await p.evaluate(() => document.activeElement.id !== 'th-input'), 'нажатие на превью открывает «Обсуждение»');
  await p.goBack(); await B.sleep(400);
  check(!(await p.locator('.th-sheet').count()), '«Назад» закрывает панель');
  // комментарий от другого человека приходит через обновление
  q(`insert into public.comments (answer_id, user_id, body) values (${ansOf('Соня')}, '${id('Тая')}', 'Свежий от Таи')`);
  await p.evaluate(() => window.dispatchEvent(new Event('focus')));
  await p.evaluate(async () => { if (window.AppAPI && window.AppAPI.refresh) await window.AppAPI.refresh(); });

  // ===== 6. Свой ответ: меню =====
  await mine.locator('.my-zone').click(); await B.sleep(300);
  mb = await menuBox(p);
  check(mb && mb.items.join('|') === 'Изменить|Скопировать|Кто видит ответ|Удалить', 'меню своего ответа');
  check(mb && mb.ok, 'меню своего ответа видно целиком');
  await shot(p, 'ar_menu_mine');
  await p.locator('.amenu .menu-item', { hasText: 'Кто видит ответ' }).click(); await B.sleep(200);
  check((await menuBox(p)).items.length >= 3, '«Кто видит ответ» — варианты');
  await p.locator('.amenu .menu-item.vis', { hasText: 'Только друзья' }).click(); await B.sleep(700);
  check(/Только друзья/.test(await p.locator('#answer-sect .my-vis').textContent()) && q(`select visibility from public.answers where user_id = '${id('Аня')}' and day = public.today_tallinn() and kind = 'question'`) === 'friends', 'видимость поменялась (и в базе)');
  await mine.locator('.my-zone').click(); await B.sleep(200);
  await p.locator('.amenu .menu-item', { hasText: 'Удалить' }).click(); await B.sleep(200);
  check(await p.locator('.amenu .menu-q', { hasText: 'Удалить ответ?' }).count() === 1, 'удаление — с подтверждением');
  await p.locator('.amenu .btn', { hasText: 'Отмена' }).click(); await B.sleep(200);
  check(q(`select count(*) from public.answers where user_id = '${id('Аня')}' and day = public.today_tallinn()`) === '1', '«Отмена» — ответ на месте');
  await mine.locator('.my-zone').click(); await B.sleep(200);
  await p.locator('.amenu .menu-item', { hasText: 'Изменить' }).click(); await B.sleep(300);
  check(await p.inputValue('#answer') === 'Да, но только после обеда и с печеньками', '«Изменить» — форма с текстом');
  await p.locator('#answer-sect .link.quiet', { hasText: 'Отмена' }).click(); await B.sleep(300);
  await mine.locator('.my-zone').focus(); await p.keyboard.press(' '); await B.sleep(200);
  check(await p.locator('.amenu').count() === 1, 'своё меню открывается и с клавиатуры');
  await p.keyboard.press('Escape');
  q(`update public.answers set visibility = 'all' where user_id = '${id('Аня')}'`);

  // ===== 7. Чужое не просачивается =====
  q(`update public.comments set hidden_at = now(), hidden_reason = 'moderator' where body = 'Бабушка плохого не посоветует'`);
  q(`insert into public.user_blocks (blocker, blocked) values ('${id('Аня')}', '${id('Соня')}')`);
  q(`update public.answers set visibility = 'private' where user_id = '${id('Никита')}' and day = public.today_tallinn()`);
  const reqs = [];
  p.on('request', r => { if (r.url().includes('/mock/')) reqs.push(r.url()); });
  await p.reload(); await p.waitForSelector('#answer-sect .ans.mine'); await B.sleep(1200);
  const n1 = reqs.length;
  check(!(await cardOf(p, 'Соня').count()), 'заблокированный: ответа нет в ленте');
  check(/^Тая Коротко и ясно$/.test(await peek('Настя')), 'заблокированный: его комментарий не виден и не считается');
  check(!(await cardOf(p, 'Никита').count()), 'ответ «Только я» не виден');
  check(!/Бабушка/.test(await p.locator('#friends').innerText()), 'скрытый модератором комментарий не виден');
  const direct = await p.evaluate(async () => {
    const sb = window.AppAPI.sb();
    const a = await sb.from('comments').select('id, body').eq('body', 'Бабушка плохого не посоветует');
    const b = await sb.from('comments').select('id, body').eq('body', 'Жёстко');
    const c = await sb.from('comments').select('id, body').eq('body', 'Девяностые — святое');
    return [(a.data || []).length, (b.data || []).length, (c.data || []).length];
  });
  check(direct.join(',') === '0,0,0', 'прямым запросом скрытое тоже не прочитать (скрытый, заблокированный, к ответу «Только я»)');
  // число запросов не зависит от числа ответов: добавим 6 ответов с комментариями и перезагрузим
  q(`insert into public.profiles (id, display_name, color) select md5('ar-extra-' || k)::uuid, 'Гость ' || k, '#7FB3D5' from generate_series(1, 6) k on conflict do nothing;
     insert into public.answers (user_id, day, kind, body, visibility) select md5('ar-extra-' || k)::uuid, public.today_tallinn(), 'question', 'Ответ гостя ' || k, 'all' from generate_series(1, 6) k on conflict do nothing;
     insert into public.comments (answer_id, user_id, body) select a.id, '${id('Тая')}', 'к гостю' from public.answers a where a.body like 'Ответ гостя %'`);
  reqs.length = 0;
  await p.reload(); await p.waitForSelector('#answer-sect .ans.mine'); await B.sleep(1200);
  check(await p.locator('#friends .card.ans').count() >= 8, 'ответов в ленте стало больше');
  check(reqs.length <= n1 + 1, 'число запросов ленты не растёт с числом ответов (' + n1 + ' → ' + reqs.length + ')');
  q(`delete from public.answers where body like 'Ответ гостя %'; delete from public.user_blocks where blocker = '${id('Аня')}';
     update public.comments set hidden_at = null, hidden_reason = null; update public.answers set visibility = 'all' where day = public.today_tallinn()`);
  check(!(await p.locator('.ans-hint').count()), 'подсказка после закрытия больше не показывается');
  await p.context().close();

  // ===== 8. Ширины 360–430 =====
  for (const w of widths) {
    const pw = await open(browser, 'Аня', errors, w);
    await pw.locator('#friends .card.ans').first().waitFor();
    const lay = await pw.evaluate(() => ({ wide: document.documentElement.scrollWidth > window.innerWidth + 1,
      peekH: Math.min(...[...document.querySelectorAll('.cmt-peek')].map(b => b.getBoundingClientRect().height)) }));
    check(!lay.wide && lay.peekH >= 40, w + ': нет прокрутки вбок, превью комментариев не ниже 40 px');
    // меню у последней карточки внизу экрана — не под нижним меню
    const last = pw.locator('#friends .card.ans').last();
    // текст последнего ответа — у самого нижнего меню: меню должно открыться над ним
    await last.locator('.ans-body').evaluate(b => window.scrollBy(0, b.getBoundingClientRect().top - (window.innerHeight - 175)));
    await B.sleep(200);
    const lb = await last.locator('.ans-body').boundingBox();
    await pw.mouse.click(lb.x + lb.width - 4, lb.y + 8); await B.sleep(300);
    const above = await pw.evaluate(() => { const m = document.querySelector('.amenu'), b = document.querySelector('.ans-body.menu-on, .menu-on .ans-body, .menu-on'); return !!(m && b && m.getBoundingClientRect().bottom <= b.getBoundingClientRect().top + 1); });
    check(above, w + ': внизу экрана меню открывается над ответом');
    const m2 = await menuBox(pw);
    if (!(m2 && m2.ok && m2.onTop)) { console.log(JSON.stringify(m2), JSON.stringify(lb)); await pw.screenshot({ path: __dirname + '/shots/ar_dbg.png' }); }
    check(m2 && m2.ok && m2.onTop, w + ': меню у нижней карточки не заходит под нижнее меню и за край');
    await shot(pw, 'ar_menu_' + w);
    await pw.mouse.click(3, 200); await B.sleep(200);
    await pw.locator('#friends .card.ans').first().locator('.cmt-peek').click().catch(() => {});
    await B.sleep(400);
    if (await pw.locator('.th-sheet').count()) {
      const sh = await pw.evaluate(() => { const s = document.querySelector('.th-sheet').getBoundingClientRect(); return s.left >= 0 && s.right <= window.innerWidth && s.bottom <= window.innerHeight + 1; });
      check(sh, w + ': панель «Обсуждение» по ширине экрана');
      await pw.screenshot({ path: __dirname + '/shots/ar_thread_' + w + '.png' });
      await pw.keyboard.press('Escape');
    }
    await pw.context().close();
  }

  // ===== 9. «Слово» =====
  const ps = await open(browser, 'Аня', errors, 390);
  await ps.locator('.day-switch button', { hasText: 'Слово' }).click();
  await ps.waitForSelector('#answer');
  q(`delete from public.answers where user_id = '${id('Аня')}' and kind = 'fill' and day = public.today_tallinn()`);
  await answer(ps, 'печеньками');
  check(await ps.locator('#answer-sect .my-fill mark', { hasText: 'печеньками' }).count() === 1 && /Твой вариант/i.test(await ps.locator('#answer-sect .my-lbl').textContent()), '«Слово»: слово во фразе и «Твой вариант»');
  await ps.locator('#answer-sect .my-zone').click(); await B.sleep(200);
  check((await menuBox(ps) || {}).items.join('|') === 'Изменить|Скопировать|Кто видит ответ|Удалить', '«Слово»: меню своего варианта');
  await ps.keyboard.press('Escape');
  await cardOf(ps, 'Никита').locator('.ans-body').click(); await B.sleep(200);
  check((await menuBox(ps) || {}).items.length === 4, '«Слово»: меню чужого варианта');
  await shot(ps, 'ar_fill');
  await ps.context().close();

  // ===== 10. Архив «Прошлые вопросы»: тот же вид, реакции и «Обсуждение» — к ответам прошлого дня =====
  q(`delete from public.answers where day = '2020-02-02'; insert into public.answers (user_id, day, kind, body, visibility) values ('${id('Никита')}', '2020-02-02', 'question', 'Старый ответ', 'all')`);
  const old = q(`select id from public.answers where day = '2020-02-02'`);
  q(`insert into public.comments (answer_id, user_id, body) values (${old}, '${id('Соня')}', 'Старый комментарий')`);
  const pa = await open(browser, 'Аня', errors, 390);
  await pa.evaluate(() => localStorage.setItem('mock-rpc', JSON.stringify({ past_questions: [{ q_day: '2020-02-02', q_id: 1, q_category: 'funny', q_text: 'Старый вопрос?' }] })));
  await pa.locator('button', { hasText: 'Прошлые вопросы' }).click();
  await pa.locator('details.day summary').first().click();
  await pa.waitForSelector('details.day .ans-body');
  check(/Старый комментарий/.test(await pa.locator('details.day .cmt-peek').textContent()), 'архив: последний комментарий под ответом');
  await pa.locator('details.day .ans-body').click(); await B.sleep(200);
  const ma = await menuBox(pa) || { items: [] };
  check(ma.ok && ma.onTop && ma.items.join('|') === 'Ответить|Скопировать|Реакция|Пожаловаться', 'архив: меню ответа ' + ma.items.join('|'));
  await pa.locator('.amenu .menu-item', { hasText: 'Ответить' }).click();
  await pa.waitForSelector('#th-input');
  await pa.fill('#th-input', 'Ответ в архиве'); await pa.locator('.th-form button[type=submit]').click(); await B.sleep(600);
  check(q(`select count(*) from public.comments where answer_id = ${old} and body = 'Ответ в архиве' and user_id = '${id('Аня')}'`) === '1', 'архив: комментарий записан к ответу прошлого дня');
  await pa.keyboard.press('Escape'); await B.sleep(300);
  check(/Ответ в архиве/.test(await pa.locator('details.day .cmt-peek').textContent()), 'архив: новый комментарий сразу виден под ответом');
  await shot(pa, 'ar_archive');
  await pa.context().close();
  q(`delete from public.answers where day = '2020-02-02'`);

  await browser.close();
  const errs = errors.filter(e => !/Failed to load resource/.test(e));
  check(!errs.length, 'нет ошибок на странице' + (errs.length ? ': ' + errs.slice(0, 5).join(' | ') : ''));
  console.log(fail.length ? '\nНЕ ПРОШЛО: ' + fail.length : '\nВСЁ ПРОШЛО');
  process.exit(fail.length ? 1 : 0);
})();
