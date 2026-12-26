// Локальная проверка сайта: раздаёт файлы сайта (корень репозитория) на http://localhost:8099
// и выполняет вызовы «базы» в локальном Postgres через psql от имени того, кто «вошёл».
// Запуск: DB=имя_базы node server.js
const http = require('http'), fs = require('fs'), path = require('path'), { execFile } = require('child_process');
const ROOT = path.resolve(__dirname, '..', '..'), DB = process.env.DB || 'e2e';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webmanifest': 'application/json', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8' };
function psql(user, sql, asRole) {
  return new Promise((ok) => {
    const claims = JSON.stringify({ sub: user, role: 'authenticated' }).replace(/'/g, "''");
    execFile('psql', ['-h', '/tmp', '-p', '5433', '-U', 'postgres', '-d', DB, '-qAt', '-v', 'ON_ERROR_STOP=1',
      '-c', `set request.jwt.claims = '${claims}'`].concat(asRole ? ['-c', 'set role authenticated'] : [], ['-c', sql]), { maxBuffer: 1 << 24 }, (err, out, errOut) => {
      if (err) { const m = /ERROR:\s+(.*)/.exec(errOut || ''); ok({ error: { message: m ? m[1] : String(errOut || err) } }); return; }
      ok({ out: out.trim() });
    });
  });
}
// Таблицы ленты (ответы, реакции, комментарии) — по-настоящему, с правилами RLS от имени вошедшего (shim, 'local-feed').
const FEED = { answers: true, reactions: true, comments: true, comment_reactions: true };
function col(c) { return String(c).replace(/[^a-z_]/g, ''); }
function feedSql(q) {
  const t = col(q.table);
  const where = (q.filters || []).map(([op, c, v]) => op === 'in'
    ? (Array.isArray(v) && v.length ? col(c) + ' in (' + v.map(lit).join(',') + ')' : 'false')
    : op === 'is' ? col(c) + ' is ' + (v === null ? 'null' : v ? 'true' : 'false')
    : col(c) + ' = ' + lit(v)).join(' and ');
  const W = where ? ' where ' + where : '';
  const out = (rel) => `select coalesce(jsonb_agg(to_jsonb(r)), '[]')::text from ${rel} r`;
  if (q.op === 'select') {
    const emb = q.embed ? ` || jsonb_build_object('profiles', (select jsonb_build_object('display_name', p.display_name, 'color', p.color, 'avatar', p.avatar) from public.profiles p where p.id = t.user_id))` : '';
    const ord = q.order ? `order by t.${col(q.order[0])} ${q.order[1] ? 'asc' : 'desc'}` : '';
    return `select coalesce(jsonb_agg(to_jsonb(t)${emb} ${ord}), '[]')::text from public.${t} t${W}`;
  }
  if (q.op === 'delete') return `with r as (delete from public.${t}${W} returning *) ` + out('r');
  if (q.op === 'update') {
    const set = Object.keys(q.row || {}).map(k => col(k) + ' = ' + lit(q.row[k])).join(', ');
    return `with r as (update public.${t} set ${set}${W} returning *) ` + out('r');
  }
  const rows = Array.isArray(q.row) ? q.row : [q.row];
  const cols = Object.keys(rows[0] || {}).map(col);
  const vals = rows.map(r => '(' + Object.keys(rows[0]).map(k => lit(r[k])).join(', ') + ')').join(', ');
  let conflict = '';
  if (q.op === 'upsert' && q.onConflict) {
    const keys = String(q.onConflict).split(',').map(col);
    const upd = cols.filter(c => keys.indexOf(c) < 0).map(c => c + ' = excluded.' + c).join(', ');
    conflict = ` on conflict (${keys.join(', ')}) do ` + (upd ? 'update set ' + upd : 'nothing');
  }
  return `with r as (insert into public.${t} (${cols.join(', ')}) values ${vals}${conflict} returning *) ` + out('r');
}
function lit(v) {
  if (v === null || v === undefined) return 'null';
  if (Array.isArray(v) && v.every(x => typeof x === 'number')) return 'ARRAY[' + v.map(Number).join(',') + ']::integer[]';
  if (Array.isArray(v) || typeof v === 'object') return "'" + JSON.stringify(v).replace(/'/g, "''") + "'::jsonb";   // варианты «Выбора»
  if (typeof v === 'number') return String(v);
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  return "'" + String(v).replace(/'/g, "''") + "'";
}
// функции, которые возвращают таблицу (PostgREST отдаёт их массивом)
const SETS = { my_points: true, member_coins: true, member_stats: true,
  cards_deck: true, cards_catalog: true, cards_my: true, cards_open: true, cards_melt: true, cards_showcases: true, cards_members: true, cards_pack_gift: true, cards_pack_open: true, cards_pack_sale: true, cards_pack_buy: true,
  market_buy: true, market_lots: true, market_sell: true, market_bid: true, market_bid_reprice: true, market_bids: true, market_history: true,
  suggest_question: true, my_suggestions: true, admin_suggestions: true, sug_authors: true,
  ensure_today_question: true, ensure_today_fill: true, ensure_today_poll: true, poll_extras_today: true,
  people_brief: true, who_answered: true };
http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  if (req.method === 'POST' && u.pathname.startsWith('/mock/')) {
    let body = ''; for await (const c of req) body += c;
    const q = JSON.parse(body || '{}');
    let r;
    if (u.pathname === '/mock/rpc') {
      const name = String(q.name).replace(/[^a-z_]/g, '');
      const args = Object.keys(q.args || {}).map(k => k.replace(/[^a-z_]/g, '') + ' => ' + lit(q.args[k])).join(', ');
      const sql = SETS[name] ? `select coalesce(jsonb_agg(to_jsonb(x)), '[]')::text from public.${name}(${args}) x`
                             : `select public.${name}(${args})::text`;
      r = await psql(q.user, sql);
      if (!r.error) { try { r = { data: r.out === '' ? null : JSON.parse(r.out) }; } catch (e) { r = { data: r.out }; } }
    } else if (u.pathname === '/mock/feed' && FEED[col(q.table)]) {
      r = await psql(q.user, feedSql(q), true);
      if (!r.error) r = { data: JSON.parse(r.out || '[]') };
    } else if (u.pathname === '/mock/table') {
      const t = String(q.table).replace(/[^a-z_]/g, '');
      const where = (q.eq || []).map(([c, v]) => c.replace(/[^a-z_]/g, '') + ' = ' + lit(v)).join(' and ');
      r = await psql(q.user, `select coalesce(jsonb_agg(to_jsonb(t) order by t.created_at), '[]')::text from public.${t} t` + (where ? ' where ' + where : ''));
      if (!r.error) r = { data: JSON.parse(r.out) };
    }
    res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(r)); return;
  }
  let f = path.join(ROOT, decodeURIComponent(u.pathname === '/' ? '/index.html' : u.pathname));
  if (u.pathname === '/mock-supabase.js') f = path.join(__dirname, 'shim.js');
  if (!f.startsWith(ROOT) && !f.startsWith(__dirname)) { res.writeHead(403); res.end(); return; }
  fs.readFile(f, (err, data) => {
    if (err) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-store' }); res.end(data);
  });
}).listen(8099, () => console.log('mock on 8099'));
