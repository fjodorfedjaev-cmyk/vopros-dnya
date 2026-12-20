// Проверка (20.12.2026): вход «потерялся» в хранилище браузера на экране «Почти готово» — «Готово» должно пройти с ключом входа.
const { chromium } = require('playwright');
// Запуск: node lost-session.js [папка сайта] [порт]. Сервер Supabase подменён (page.route), рабочую базу не трогает.
const ROOT = process.argv[2] || require('path').join(__dirname, '../..'), PORT = process.argv[3] || 8098;
const http = require('http'), fs = require('fs'), path = require('path');
const srv = http.createServer((q, s) => {
  let p = decodeURIComponent(q.url.split('?')[0]); if (p === '/') p = '/index.html';
  fs.readFile(path.join(ROOT, p), (e, d) => { if (e) { s.writeHead(404); s.end(); return; }
    const t = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html' }[path.extname(p)] || 'application/octet-stream';
    s.writeHead(200, { 'Content-Type': t }); s.end(d); });
}).listen(PORT);
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
const now = Math.floor(Date.now() / 1000), UID = '11111111-2222-3333-4444-555555555555';
const TOKEN = b64({ alg: 'HS256', typ: 'JWT' }) + '.' + b64({ sub: UID, role: 'authenticated', exp: now + 3600, aud: 'authenticated' }) + '.sig';
const USER = { id: UID, aud: 'authenticated', role: 'authenticated', email: 'x@example.com', app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString() };
(async () => {
  const br = await chromium.launch(); const pg = await br.newPage({ viewport: { width: 390, height: 844 } });
  const seen = []; let joined = false;
  await pg.route('https://zbjhayjnxlvmpzxpiktg.supabase.co/**', async r => {
    const u = r.request().url(), auth = r.request().headers()['authorization'] || '';
    const who = auth === 'Bearer ' + TOKEN ? 'user' : 'anon';
    const j = (st, o) => r.fulfill({ status: st, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(o) });
    if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' } });
    if (u.includes('/auth/v1/user')) return j(200, USER);
    if (u.includes('/auth/v1/')) return j(200, {});
    if (u.includes('/rest/v1/rpc/join_site')) { seen.push('join_site:' + who);
      if (who !== 'user') return j(401, { code: '42501', message: 'permission denied for function join_site', details: null, hint: null });
      joined = true; return j(200, { via: 'link', inviter_name: 'Тест' }); }
    if (u.includes('/rest/v1/rpc/invite_signup_info')) { seen.push('invite_signup_info:' + who); return j(200, { has_invite: true, via: 'link', inviter_name: 'Тест' }); }
    if (u.includes('/rest/v1/profiles')) { seen.push('profiles:' + who);
      return j(200, joined ? { id: UID, display_name: 'Тест', color: '#12806F', avatar: null, zodiac: 'aries' } : null); }
    if (u.includes('/rest/v1/')) return j(200, []);
    return j(200, {});
  });
  await pg.route(/challenges\.cloudflare\.com/, r => r.abort());
  const hash = `#access_token=${TOKEN}&expires_at=${now + 3600}&expires_in=3600&refresh_token=rt1&token_type=bearer&type=signup`;
  await pg.goto(`http://localhost:${PORT}/?auth=signup${hash}`, { waitUntil: 'load' });
  await pg.waitForSelector('#name', { timeout: 15000 });
  // «Теряем» вход: стираем сохранённую сессию supabase-js, как это случилось во встроенном браузере почты.
  const removed = await pg.evaluate(() => { const k = Object.keys(localStorage).filter(k => k.includes('auth-token')); k.forEach(x => localStorage.removeItem(x)); return k; });
  await pg.fill('#name', 'Тест');
  await pg.locator('button.zod').first().click().catch(() => {});
  await pg.waitForTimeout(300);
  await pg.click('button[type=submit]');
  await pg.waitForTimeout(2500);
  const msg = await pg.locator('.msg').first().textContent().catch(() => '');
  const h1 = await pg.locator('h1').first().textContent().catch(() => '');
  console.log(JSON.stringify({ removed, seen, joined, msg, h1 }, null, 1));
  await pg.screenshot({ path: path.join(__dirname, 'shots', 'lost_session.png') });
  await br.close(); srv.close();
})().catch(e => { console.error(e); process.exit(1); });
