// Сценарий «Лавка: рынок и заявки» — два участника через весь сайт:
// каталог, кнопки «Коллекция» / «Цена» / «Редкость», страница карточки, заявка (монеты откладываются), «Продать сразу» в заявку,
// покупка выбранного номера, заявка дороже лота — «Купить сразу», выставление, «Мои сделки» (Продаю / Покупаю / История), отмена заявки.
// База: как для coll-redesign.js, плюс ../../supabase/market/02_bids.sql. Запуск: DB=coll node market-bids.js
const { execFileSync } = require('child_process');
const B = require('./browser');
const shot = B.shooter(__dirname + '/shots');
const DB = process.env.DB || 'coll';
const q = (sql) => execFileSync('psql', ['-h', '/tmp', '-p', '5433', '-U', 'postgres', '-d', DB, '-qAt', '-c', sql]).toString().trim();
const coins = (u) => Number(q(`select public.coins_of('${u}')`));
const results = [];
const ok = (name, cond) => results.push((cond ? 'ok   ' : 'FAIL ') + name);
const A = q('select user_id from public.admins limit 1');
const F = q(`select id from public.profiles where id <> '${A}' order by created_at limit 1`);
// Ракета (необычная, 4 копии): три — продавцу A; Солнце дня — никому (в колоде)
const rocket = q(`select id from public.cards where name = 'Ракета'`);
const sun = q(`select id from public.cards where name = 'Солнце дня'`);
q(`update public.card_copies set state = 'owned', owner_id = '${A}', obtained_at = now() where card_id = ${rocket} and serial <= 3`);
const owner = (serial) => q(`select owner_id from public.card_copies where card_id = ${rocket} and serial = ${serial}`);

async function openMarket(p) {
  await p.locator('.bn-item', { hasText: 'Профиль' }).click();
  await p.locator('.bn-item', { hasText: 'Коллекция' }).click();      // заново зайти — свежие данные
  await p.waitForSelector('.coll-switch');
  if ((await p.locator('.coll-switch button', { hasText: 'Лавка' }).getAttribute('aria-pressed')) !== 'true') await p.locator('.coll-switch button', { hasText: 'Лавка' }).click();
  await p.waitForSelector('.mk-tabs');
}
// Продать — из Коллекции (вкладки «Продать» в Лавке больше нет): альбом → карточка → «Продать в Лавке»
async function sellOpen(p, name) {
  await p.locator('.bn-item', { hasText: 'Профиль' }).click();
  await p.locator('.bn-item', { hasText: 'Коллекция' }).click();
  await p.waitForSelector('.coll-switch');
  if ((await p.locator('.coll-switch button', { hasText: 'Коллекция' }).getAttribute('aria-pressed')) !== 'true') await p.locator('.coll-switch button', { hasText: 'Коллекция' }).click();
  await p.locator('button.ka-tile', { hasText: name }).first().click();
  await p.getByRole('button', { name: 'Продать в Лавке' }).click();
  await p.waitForSelector('.kb-sheet .mk-form');
}
async function tab(p, name) { await p.locator('.mk-tabs button', { hasText: name }).click(); await B.sleep(200); }
async function twice(p, loc) { const h = await loc.elementHandle(); await h.click(); await B.sleep(150); await h.click(); }

(async () => {
  const browser = await B.launch(), errors = [];
  const pa = await B.phone(browser, A, errors, { tag: 'продавец' });
  const pf = await B.phone(browser, F, errors, { tag: 'покупатель' });
  const a0 = coins(A), f0 = coins(F);

  // 1. каталог у покупателя
  await openMarket(pf); await tab(pf, 'Рынок');
  await shot(pf, 'mb_catalog');
  ok('каталог: 20 плиток, без надписи «N видов · N в продаже», «В продаже пока ничего нет»', await pf.locator('.mk-tl').count() === 20
    && !(await pf.locator('.mk-cat .mk-sum').count()) && (await pf.locator('.mk-none').textContent()).includes('В продаже пока ничего нет'));
  ok('без продаж и сортировок — порядок альбома: первая плитка обычная', (await pf.locator('.mk-tl').first().getAttribute('class')).includes('r-common'));
  const chips = await pf.locator('.mk-ctrl .mk-chip').allInnerTexts();
  ok('кнопки над плитками: Коллекция ▾, Цена ⇅, Редкость ⇅ (старой «Сортировки» и фильтра редкостей нет)',
    chips.map((t) => t.replace(/\s+/g, ' ').trim()).join('|') === 'Коллекция ▾|Цена ⇅|Редкость ⇅' && !(await pf.locator('.mk-sortbtn, .mk-ftag').count()));
  // коллекция «Начало»: окошко закрывается само, кнопка подсвечена; все 20 карточек — из «Начала»
  await pf.locator('.mk-ctrl .mk-chip').nth(0).click();
  await pf.locator('.mk-pop .mk-pop-row', { hasText: 'Начало' }).click();
  await B.sleep(200);
  await shot(pf, 'mb_sort_sheet');
  const serOn = (await pf.locator('.mk-ctrl .mk-chip').nth(0).getAttribute('class')).includes(' on');
  const inSer = await pf.locator('.mk-tl').count();
  await pf.locator('.mk-ctrl .mk-chip').nth(0).click();
  await pf.locator('.mk-pop .mk-pop-row', { hasText: 'Все коллекции' }).click();
  await B.sleep(200);
  const zero = await pf.locator('.mk-tl', { hasText: 'Ракета' }).locator('.mk-tl-foot').innerText();
  ok('коллекция «Начало» — кнопка подсвечена, 20 плиток; «Все коллекции» — снова 20; кнопок «В продаже» и «Нет у меня» нет; нет в продаже — «0» и «—»',
    serOn && inSer === 20 && !(await pf.locator('.mk-pop').count()) && await pf.locator('.mk-tl').count() === 20
    && !(await pf.locator('.ka-filter').count()) && /^0\s*—$/.test(zero.trim()));

  // 2. заявка покупателя на Ракету за 100
  await pf.locator('.mk-tl', { hasText: 'Ракета' }).click();
  await pf.waitForSelector('.mk-sheet .mk-tiles');
  await shot(pf, 'mb_card_empty');
  await pf.getByRole('button', { name: 'Создать заявку' }).click();
  await pf.waitForSelector('#mk-bid');
  await pf.locator('#mk-bid').fill('100');
  await B.sleep(200);
  await shot(pf, 'mb_bidform');
  ok('форма заявки: «Отложится 100», «Создать заявку на 100»', (await pf.locator('.mk-meta').textContent()).includes('100')
    && /Создать заявку на 100/.test(await pf.locator('.kc-actions .btn.primary').textContent()));
  await pf.locator('.kc-actions .btn.primary').click();
  await B.sleep(1200);
  ok('заявка создана, монеты отложены (−100)', q(`select count(*) from public.card_bids where buyer_id = '${F}' and status = 'active' and price = 100`) === '1' && coins(F) === f0 - 100);

  // 3. продавец: Коллекция → Ракета → «Продать в Лавке» → «Продать сразу за 100»
  await openMarket(pa);
  ok('в Лавке нет вкладки «Продать»: только «Рынок» и «Мои сделки»', (await pa.locator('.mk-tabs button').allInnerTexts()).map(t => t.replace(/\d+/g, '').trim()).join('/') === 'Рынок/Мои сделки');
  await sellOpen(pa, 'Ракета');
  await shot(pa, 'mb_sell_sheet');
  const now = pa.locator('.kc-actions .btn', { hasText: 'Продать сразу за 100' });
  ok('панель продажи: «Лучшая заявка 100», кнопка «Продать сразу за 100 · получишь 90»', (await pa.locator('.mk-tiles').textContent()).includes('100') && /получишь 90/.test(await now.textContent()));
  await twice(pa, now);
  await B.sleep(1500);
  if (await pa.locator('.kb-sheet .msg').count()) console.log('сообщение:', await pa.locator('.kb-sheet .msg').textContent());
  ok('продано по заявке: №1 у покупателя, продавцу +90, у покупателя −100', owner(1) === F && coins(A) === a0 + 90 && coins(F) === f0 - 100
    && q(`select status from public.card_bids where buyer_id = '${F}' order by id desc limit 1`) === 'filled');

  // 4. продавец выставляет №2 за 150 и №3 за 120
  await sellOpen(pa, 'Ракета');
  await pa.waitForSelector('#mk-p');
  await pa.locator('#mk-p').fill('150');
  await pa.locator('.kc-actions .btn.primary').click();
  await B.sleep(1200);
  await sellOpen(pa, 'Ракета');
  await pa.waitForSelector('#mk-p');
  await pa.locator('#mk-p').fill('120');
  await pa.locator('.kc-actions .btn.primary').click();
  await B.sleep(1200);
  await openMarket(pa); await tab(pa, 'Рынок');
  const sellerTile = await pa.locator('.mk-tl', { hasText: 'Ракета' }).textContent();
  await pa.locator('.mk-tl', { hasText: 'Ракета' }).click();
  await pa.waitForSelector('.mk-offers');
  await shot(pa, 'mb_seller_card');
  ok('продавец видит свои лоты: плитка «2 · 120», на карточке оба «твой лот», купить нельзя, подпись «Это твои лоты»',
    /2\s*120/.test(sellerTile) && await pa.locator('.mk-offer-me').count() === 2
    && !(await pa.locator('.kc-actions .btn.primary', { hasText: 'Купить' }).count()) && await pa.locator('.mk-own-note').count() === 1
    && (await pa.locator('.mk-tiles').textContent()).includes('твой лот'));
  await pa.locator('.kb-close').click();
  ok('выставлены №2 за 150 и №3 за 120', q(`select string_agg(k.serial || ':' || l.price::int, ',' order by k.serial) from public.card_listings l join public.card_copies k on k.id = l.copy_id where l.status = 'active' and k.card_id = ${rocket}`) === '2:150,3:120');

  // 5. покупатель: страница Ракеты — предложения, выбор №2, покупка
  await openMarket(pf); await tab(pf, 'Рынок');
  await shot(pf, 'mb_catalog2');
  const tileTxt = await pf.locator('.mk-tl', { hasText: 'Ракета' }).textContent();
  const tileFoot = (await pf.locator('.mk-tl', { hasText: 'Ракета' }).locator('.mk-tl-foot').innerText()).trim();
  ok('плитка Ракеты: «2» и «120» (без «шт.» и «от»), без меток', /^2\s+120/.test(tileFoot) && !/шт|от|у тебя|твой лот|заявка/.test(tileTxt));
  await pf.locator('.mk-ctrl .mk-chip').nth(1).click();
  await pf.locator('.mk-ctrl .mk-chip').nth(1).click();
  await B.sleep(200);
  ok('«Цена ↑» (два нажатия) — первой Ракета (единственная в продаже)',
    (await pf.locator('.mk-tl').first().textContent()).includes('Ракета') && (await pf.locator('.mk-ctrl .mk-chip').nth(1).innerText()).replace(/\s+/g, ' ').trim() === 'Цена ↑');
  await shot(pf, 'mb_grid');
  await pf.locator('.mk-tl', { hasText: 'Ракета' }).click();
  await pf.waitForSelector('.mk-offers');
  ok('на странице: «В продаже от 120», выбрано самое дешёвое (120), номеров копий нет', (await pf.locator('.mk-tiles').textContent()).includes('120')
    && (await pf.locator('.mk-offer[aria-checked="true"]').textContent()).includes('120') && !/№/.test(await pf.locator('.mk-offers').innerText()));
  await pf.locator('.mk-offer', { hasText: '150' }).click();
  await shot(pf, 'mb_card_offers');
  const buy = pf.locator('.kc-actions .btn.primary');
  ok('выбрал предложение за 150 — кнопка «Купить за 150»', /^Купить за 150/.test((await buy.textContent()).trim()));
  const f1 = coins(F);
  await twice(pf, buy);
  await B.sleep(1500);
  ok('куплен №2 за 150 (у продавца +135)', owner(2) === F && coins(F) === f1 - 150);

  // 6. заявка дороже лота — «Купить сразу» по цене лота
  await pf.locator('.mk-tl', { hasText: 'Ракета' }).click();
  await pf.getByRole('button', { name: 'Создать заявку' }).click();
  await pf.locator('#mk-bid').fill('130');
  await B.sleep(200);
  await shot(pf, 'mb_bid_cross');
  const cross = pf.locator('.kc-actions .btn.primary');
  ok('заявка 130 при лоте 120: подсказка и кнопка «Купить сразу за 120»', /Купить сразу за 120/.test(await cross.textContent()) && await pf.locator('.mk-cross:not([hidden])').count() === 1);
  const f2 = coins(F);
  await twice(pf, cross);
  await B.sleep(1500);
  ok('куплен №3 за 120, заявка не повисла', owner(3) === F && coins(F) === f2 - 120 && q(`select count(*) from public.card_bids where buyer_id = '${F}' and status = 'active'`) === '0');

  // 7. заявка на Солнце дня (никто не продаёт) — видна в «Мои сделки → Покупаю», отмена
  await pf.locator('.mk-tl', { hasText: 'Солнце дня' }).click();
  await pf.waitForSelector('.mk-sheet');
  await pf.locator('.kc-actions .btn', { hasText: 'Создать заявку' }).click();
  await pf.locator('#mk-bid').fill('500');
  await pf.locator('.kc-actions .btn.primary').click();
  await B.sleep(1200);
  await tab(pf, 'Мои сделки');
  await pf.locator('.mk-dtabs button', { hasText: 'Покупаю' }).click();
  await shot(pf, 'mb_deals_buy');
  ok('«Мои сделки»: «В заявках: 500», заявка на Солнце дня', (await pf.locator('.mk-bal').textContent()).includes('В заявках: 500')
    && await pf.locator('.mk-lot', { hasText: 'Солнце дня' }).count() === 1);
  const f3 = coins(F);
  await pf.locator('.mk-lot', { hasText: 'Солнце дня' }).click();
  await pf.getByRole('button', { name: 'Отменить заявку' }).click();
  await B.sleep(1200);
  ok('заявка отменена — 500 снова доступны', coins(F) === f3 + 500 && q(`select count(*) from public.card_bids where card_id = ${sun} and status = 'active'`) === '0');
  await pf.locator('.mk-dtabs button', { hasText: 'История' }).click();
  await B.sleep(1200);
  await shot(pf, 'mb_deals_hist');
  const hist = await pf.locator('.mk-hist').allTextContents();
  ok('история покупателя: 3 покупки, одна «по заявке»', hist.length === 3 && hist.filter(t => t.includes('по заявке')).length === 1);

  // 8. продавец: история — 3 продажи, «Продаю» пусто
  await openMarket(pa); await tab(pa, 'Мои сделки');
  await pa.locator('.mk-dtabs button', { hasText: 'История' }).click();
  await B.sleep(1200);
  await shot(pa, 'mb_seller_hist');
  const sh = await pa.locator('.mk-hist').allTextContents();
  ok('история продавца: 3 продажи (+90, +135, +108)', sh.length === 3 && sh.join(' ').includes('+90') && sh.join(' ').includes('+135') && sh.join(' ').includes('+108'));
  ok('монеты сходятся: продавец +333, покупатель −370, сгорело 37', coins(A) === a0 + 333 && coins(F) === f0 - 370);

  console.log(results.join('\n'));
  console.log(errors.length ? errors.slice(0, 20).join('\n') : 'ошибок на страницах нет');
  await browser.close();
  process.exit(results.some(r => r.startsWith('FAIL')) || errors.length ? 1 : 0);
})().catch(e => { console.error('СБОЙ', e); console.log(results.join('\n')); process.exit(1); });
