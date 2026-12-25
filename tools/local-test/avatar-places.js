// Своя картинка на аватарке во всех местах (25.12.2026): ответы, реакции (кружки у реакций), комментарии, «Мои друзья»,
// список комнат Дурака, Лавка (продавец), мини-профиль, шапка. У кого картинка — смайлик не показывается нигде:
// пока грузится / битая ссылка — нейтральный круг с буквой; сменил картинку — новая без чистки кэша; без картинки — как было.
// Пути и ссылки подменяет shim.js (localStorage 'mock-avatars', битые — 'mock-av-broken'); кому видна картинка, решает база
// (тест supabase/avatars/99_test.sql). База: ./full-db.sh md, сайт: DB=md node server.js. Запуск: DB=md node avatar-places.js
const B = require('./browser');
const { execFileSync } = require('child_process');
const DB = process.env.DB || 'md';
const q = (sql) => execFileSync('psql', ['-h', '/tmp', '-p', '5433', '-U', 'postgres', '-d', DB, '-qAt', '-c', sql]).toString().trim();
const asUser = (uid, sql) => execFileSync('psql', ['-h', '/tmp', '-p', '5433', '-U', 'postgres', '-d', DB, '-qAt',
  '-c', `set request.jwt.claims = '{"sub":"${uid}","role":"authenticated"}'`, '-c', sql]).toString().trim();
const me = q('select user_id from public.admins limit 1');
const [F, X] = q(`select id from public.profiles where id <> '${me}' order by created_at limit 2`).split('\n');
q(`update public.profiles set avatar = '🦊' where id = '${F}'`);     // у друга смайлик-аватарка и своя картинка
q(`update public.profiles set avatar = '🐸' where id = '${X}'`);     // у X — только смайлик
const fname = q(`select display_name from public.profiles where id = '${F}'`);
const xname = q(`select display_name from public.profiles where id = '${X}'`);
const mname = q(`select display_name from public.profiles where id = '${me}'`);
const letter = (s) => Array.from(s)[0].toUpperCase();
const t = '2026-11-18T08:00:00Z';
const tables = {
  answers: [
    { id: 1, user_id: me, body: 'Мой ответ', created_at: t, updated_at: t, profiles: { display_name: mname, color: '#E8743B', avatar: null } },
    { id: 2, user_id: F, body: 'Ответ друга', created_at: t, updated_at: t, profiles: { display_name: fname, color: '#4C8BF5', avatar: '🦊' } },
    { id: 3, user_id: X, body: 'Ответ X', created_at: t, updated_at: t, profiles: { display_name: xname, color: '#3C8D2F', avatar: '🐸' } }
  ],
  reactions: [{ answer_id: 1, user_id: F, emoji: 'laugh' }, { answer_id: 1, user_id: X, emoji: 'laugh' }],
  comments: [{ id: 10, answer_id: 1, user_id: F, body: 'Комментарий друга', created_at: t }]
};
const results = [];
const ok = (name, cond) => results.push((cond ? 'ok   ' : 'FAIL ') + name);
// как выглядят аватарки человека внутри области: картинка / буква / смайлик
async function faces(p, scope, uid) {
  return p.evaluate(([scope, uid]) => Array.from(document.querySelectorAll(scope + ' .avatar')).filter(a => !uid || a.getAttribute('data-av') === uid).map(a => {
    const img = a.querySelector('img.av-img');
    const txt = a.firstChild && a.firstChild.nodeType === 3 ? a.firstChild.nodeValue : '';
    return { tagged: a.hasAttribute('data-av'), img: !!(img && img.complete && img.naturalWidth > 0), src: img ? img.getAttribute('src') : '', txt, wait: a.classList.contains('pic-wait') };
  }), [scope, uid]);
}
const allPic = (list, l) => list.length > 0 && list.every(f => f.img && f.txt === l);
const fl = letter(fname);

(async () => {
  const browser = await B.launch(), errors = [];
  const p = await B.phone(browser, me, errors, { tag: 'я', width: 360 });
  await p.evaluate(([me, F, tb]) => {
    localStorage.setItem('mock-avatars', JSON.stringify({ [me]: me + '/m1.webp', [F]: F + '/a1.webp' }));
    localStorage.setItem('mock-tables', JSON.stringify(tb));
    localStorage.setItem('mock-rpc', JSON.stringify({}));
  }, [me, F, tables]);
  await p.reload(); await p.waitForSelector('.ans .avatar', { timeout: 15000 }); await B.sleep(900);

  // 1. Вопрос дня: ответы, реакции, комментарии, шапка
  ok('шапка: своя картинка', allPic(await faces(p, '.topbar, header', me), letter(mname)) || allPic(await faces(p, 'body', me), letter(mname)));
  ok('ответ друга: картинка, под ней буква (не 🦊)', allPic(await faces(p, '.ans:not(.mine) .ans-head', F), fl));
  ok('ответ X без картинки: смайлик 🐸 как раньше', (await faces(p, '.ans-head', X)).every(f => !f.img && f.txt === '🐸' && !f.wait));
  ok('кружки у реакций: у друга картинка, у X — смайлик', allPic(await faces(p, '.astack', F), fl) && (await faces(p, '.astack', X)).every(f => f.txt === '🐸'));
  await p.locator('.ans.mine .cmt-btn').first().click().catch(() => {}); await B.sleep(700);
  ok('комментарий друга: картинка', allPic(await faces(p, '.cmt', F), fl));
  ok('у друга смайлик 🦊 не виден нигде на странице', (await faces(p, 'body', F)).every(f => f.txt !== '🦊'));
  await p.screenshot({ path: __dirname + '/shots/avp_answers.png' });

  // 2. Мини-профиль: крупно
  await p.locator('.ans:not(.mine) .ans-head .person').first().click();
  await p.waitForSelector('.pf', { timeout: 5000 }); await B.sleep(500);
  ok('мини-профиль друга: картинка', allPic(await faces(p, '.pf', F), fl));
  await p.keyboard.press('Escape'); await B.sleep(200);

  // 3. «Мои друзья»
  await p.evaluate(([F, fname]) => localStorage.setItem('mock-rpc', JSON.stringify({
    my_friends: [{ user_id: F, name: fname, color: '#4C8BF5', avatar: '🦊', tag: '123456' }], my_friend_requests: [] })), [F, fname]);
  await p.locator('.bn-item', { hasText: 'Друзья' }).click(); await B.sleep(1200);
  ok('«Мои друзья»: картинка', allPic(await faces(p, '.fr-sect', F), fl));
  await p.screenshot({ path: __dirname + '/shots/avp_friends.png' });

  // 4. Комнаты Дурака: кружки игроков в списке
  const room = asUser(F, 'select public.durak_create(0)');
  await p.locator('.bn-item', { hasText: 'Игры' }).click(); await B.sleep(500);
  await p.locator('.game-switch button', { hasText: 'Карты' }).click(); await B.sleep(200);
  await p.locator('.cards-pick button', { hasText: 'Китайский дурак' }).click(); await B.sleep(1500);
  ok('список комнат Дурака: у игрока-друга картинка (комната ' + room + ')', allPic(await faces(p, '.dk-avs', F), fl));
  await p.screenshot({ path: __dirname + '/shots/avp_rooms.png' });
  q(`delete from public.durak_rooms where id = ${room}`);

  // 5. Лавка: продавец
  const rocket = q(`select id from public.cards order by id limit 1`);
  q(`update public.card_copies set state = 'owned', owner_id = '${F}' where id = (select id from public.card_copies where card_id = ${rocket} order by serial limit 1)`);
  if (q(`select count(*) from public.card_listings l join public.card_copies c on c.id = l.copy_id where c.card_id = ${rocket} and l.seller_id = '${F}' and l.closed_at is null`) === '0')
  asUser(F, `select public.market_sell((select id from public.card_copies where card_id = ${rocket} and owner_id = '${F}' order by serial limit 1), 150)`);
  const cname = q(`select name from public.cards where id = ${rocket}`);
  await p.locator('.bn-item', { hasText: 'Коллекция' }).click();
  await p.locator('.coll-switch button', { hasText: 'Лавка' }).click();
  await p.locator('.mk-tabs button', { hasText: 'Рынок' }).click();
  await p.locator('.mk-tl', { hasText: cname }).first().click();
  await p.waitForSelector('.mk-offer .person', { timeout: 6000 }); await B.sleep(700);
  ok('Лавка: у продавца картинка', allPic(await faces(p, '.mk-offer', F), fl));
  await p.screenshot({ path: __dirname + '/shots/avp_market.png' });

  // 6. Битая ссылка — нейтральный круг с буквой, не смайлик; потом картинку сменили — новая без чистки кэша
  await p.evaluate(([F, tb]) => { localStorage.setItem('mock-av-broken', JSON.stringify([F + '/a1.webp'])); localStorage.setItem('mock-tables', JSON.stringify(tb)); localStorage.removeItem('mock-rpc'); }, [F, tables]);
  await p.reload(); await p.waitForSelector('.ans .avatar', { timeout: 15000 }); await B.sleep(1200);
  const br = await faces(p, '.ans-head', F);
  ok('файл не открылся: круг с буквой «' + fl + '» (pic-wait), без 🦊', br.length > 0 && br.every(f => !f.img && f.wait && f.txt === fl));
  await p.screenshot({ path: __dirname + '/shots/avp_broken.png' });
  await p.evaluate(([F]) => { localStorage.removeItem('mock-av-broken'); localStorage.setItem('mock-avatars', JSON.stringify({ [F]: F + '/a2.webp' })); }, [F]);
  await p.reload(); await p.waitForSelector('.ans .avatar', { timeout: 15000 }); await B.sleep(1200);
  const nw = await faces(p, '.ans-head', F);
  ok('сменил картинку: после обновления страницы — новая (a2)', allPic(nw, fl) && nw.every(f => decodeURIComponent(f.src).includes('>a2<')));
  // 7. Буква сразу при открытии (телефон помнит, у кого картинка), а не смайлик
  const firstPaint = await p.evaluate(() => JSON.parse(localStorage.getItem('av-pic') || '{}'));
  ok('телефон помнит, у кого картинка (av-pic)', !!firstPaint[F]);
  // 8. Картинку убрали — снова смайлик
  await p.evaluate(() => localStorage.setItem('mock-avatars', JSON.stringify({})));
  await p.reload(); await p.waitForSelector('.ans .avatar', { timeout: 15000 }); await B.sleep(1200);
  ok('картинку убрали — снова смайлик 🦊, «помнит» сброшено', (await faces(p, '.ans-head', F)).every(f => !f.img && !f.wait && f.txt === '🦊')
    && !(await p.evaluate((F) => JSON.parse(localStorage.getItem('av-pic') || '{}')[F], F)));

  await p.evaluate(() => { localStorage.removeItem('mock-tables'); localStorage.removeItem('mock-avatars'); });
  q(`update public.profiles set avatar = null where id in ('${F}', '${X}')`);
  console.log(results.join('\n'));
  const real = errors.filter(e => !/404/.test(e));   // 404 — нарочно битая ссылка на картинку (шаг 6)
  console.log(real.length ? real.slice(0, 20).join('\n') : 'ошибок на странице нет (кроме нарочно битой картинки)');
  await browser.close();
  process.exit(results.some(r => r.startsWith('FAIL')) || real.length ? 1 : 0);
})().catch(e => { console.error('СБОЙ', e); console.log(results.join('\n')); process.exit(1); });
