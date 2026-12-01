// Своя картинка на аватарку (01.12.2026). Два входа:
// 1) POST с картинкой (тело — сами байты), заголовок Authorization: Bearer <вход человека>. Здесь проверяется:
//    кто это; можно ли ему сейчас (avatar_begin: не ограничен, нет запрета, не больше 3 загрузок в сутки);
//    размер (до 2 МБ); тип — по содержимому файла, а не по имени (JPEG / PNG / WebP). Из файла вырезаются метаданные
//    (EXIF, XMP, текстовые поля — там бывают место и время съёмки, модель телефона). Файл кладётся в закрытое хранилище
//    avatars/<номер человека>/<случайное имя>, и база делает его аватаркой (avatar_set; старый — на стирание).
//    Сайт заранее обрезает и уменьшает картинку до 256×256 и перекодирует её — эти проверки на случай прямого запроса.
// 2) POST {"action":"purge"} с заголовком x-hook-secret — зовёт база по расписанию (pg_cron): стереть из хранилища
//    заменённые, убранные и картинки удалённых аккаунтов (список даёт avatar_purge_list).
import { createClient } from 'npm:@supabase/supabase-js@2.45.4';

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false }
});
const MAX_BYTES = 2 * 1024 * 1024;
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};
function json(o: unknown, status = 200) {
  return new Response(JSON.stringify(o), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
}
const cache: { secret?: string } = {};
async function hookSecret() {
  if (!cache.secret) { const r = await db.rpc('push_hook_secret'); cache.secret = (r.data as string) || undefined; }
  return cache.secret;
}

/* ---------- тип по содержимому и вырезание метаданных ---------- */
const eq = (b: Uint8Array, at: number, s: string) => s.split('').every((ch, i) => b[at + i] === ch.charCodeAt(0));
function sniff(b: Uint8Array): 'image/jpeg' | 'image/png' | 'image/webp' | null {
  if (b.length > 3 && b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF) return 'image/jpeg';
  if (b.length > 8 && b[0] === 0x89 && eq(b, 1, 'PNG') && b[4] === 0x0D && b[5] === 0x0A && b[6] === 0x1A && b[7] === 0x0A) return 'image/png';
  if (b.length > 12 && eq(b, 0, 'RIFF') && eq(b, 8, 'WEBP')) return 'image/webp';
  return null;
}
function concat(parts: Uint8Array[]) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
// JPEG: убрать APP1 (EXIF/XMP), APP3–APP15 и комментарии; всё с начала сжатых данных (SOS) — как есть
function cleanJpeg(b: Uint8Array): Uint8Array | null {
  const parts: Uint8Array[] = [b.subarray(0, 2)];
  let i = 2;
  while (i < b.length) {
    if (b[i] !== 0xFF) return null;
    while (b[i] === 0xFF && i < b.length) i++;            // байты-заполнители
    const m = b[i]; const start = i - 1;
    if (m === 0xD9) { parts.push(b.subarray(start, i + 1)); return concat(parts); }   // конец без данных
    if (m === 0xDA) { parts.push(b.subarray(start)); return concat(parts); }          // дальше — сжатая картинка
    if (m === 0x01 || (m >= 0xD0 && m <= 0xD7)) { parts.push(b.subarray(start, i + 1)); i++; continue; }
    if (i + 2 >= b.length) return null;
    const len = (b[i + 1] << 8) | b[i + 2];
    if (len < 2 || i + 1 + len > b.length) return null;
    const drop = m === 0xE1 || (m >= 0xE3 && m <= 0xEF) || m === 0xFE;
    if (!drop) parts.push(b.subarray(start, i + 1 + len));
    i = i + 1 + len;
  }
  return null;
}
// PNG: убрать текстовые поля, EXIF и время
function cleanPng(b: Uint8Array): Uint8Array | null {
  const parts: Uint8Array[] = [b.subarray(0, 8)];
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let i = 8, end = false;
  while (i + 12 <= b.length) {
    const len = dv.getUint32(i); const type = String.fromCharCode(b[i + 4], b[i + 5], b[i + 6], b[i + 7]);
    if (i + 12 + len > b.length) return null;
    if (!['tEXt', 'zTXt', 'iTXt', 'eXIf', 'tIME'].includes(type)) parts.push(b.subarray(i, i + 12 + len));
    i += 12 + len;
    if (type === 'IEND') { end = true; break; }
  }
  return end ? concat(parts) : null;
}
// WebP: убрать блоки EXIF и XMP, снять их флаги в VP8X, пересчитать размер
function cleanWebp(b: Uint8Array): Uint8Array | null {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const parts: Uint8Array[] = [];
  let i = 12;
  while (i + 8 <= b.length) {
    const type = String.fromCharCode(b[i], b[i + 1], b[i + 2], b[i + 3]);
    const len = dv.getUint32(i + 4, true); const full = 8 + len + (len & 1);
    if (i + 8 + len > b.length) return null;
    if (type !== 'EXIF' && type !== 'XMP ') {
      const chunk = b.slice(i, Math.min(i + full, b.length));
      if (type === 'VP8X' && chunk.length > 8) chunk[8] &= ~(0x08 | 0x04);
      parts.push(chunk);
    }
    i += full;
  }
  if (!parts.length) return null;
  const body = concat(parts);
  const head = new Uint8Array(12); head.set(b.subarray(0, 4)); head.set(b.subarray(8, 12), 8);
  new DataView(head.buffer).setUint32(4, body.length + 4, true);
  return concat([head, body]);
}
const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'only POST' }, 405);

  // 2) стирание по расписанию
  const hook = req.headers.get('x-hook-secret');
  if (hook) {
    const secret = await hookSecret();
    if (!secret || hook !== secret) return new Response('forbidden', { status: 403 });
    const list = ((await db.rpc('avatar_purge_list', { p_limit: 200 })).data || []) as { id: number; path: string }[];
    if (!list.length) return json({ purged: 0 });
    const rm = await db.storage.from('avatars').remove(list.map((x) => x.path));
    if (rm.error) return json({ error: rm.error.message }, 500);
    const mk = await db.rpc('avatar_mark_purged', { p_ids: list.map((x) => x.id) });
    return json({ purged: mk.data || 0 });
  }

  // 1) загрузка картинки. Тело дочитываем до ответа (иначе большой файл «зависает» на полпути), но не больше 8 МБ.
  const declared = Number(req.headers.get('content-length') || 0);
  if (declared > 4 * MAX_BYTES) return json({ error: 'avatar_too_big' }, 413);
  const raw = new Uint8Array(await req.arrayBuffer().catch(() => new ArrayBuffer(0)));
  const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  const u = token ? await db.auth.getUser(token) : null;
  const user = u && u.data && u.data.user;
  if (!user) return json({ error: 'not_signed_in' }, 401);
  if (!raw.length) return json({ error: 'avatar_bad_type' }, 400);
  if (raw.length > MAX_BYTES) return json({ error: 'avatar_too_big' }, 413);
  const mime = sniff(raw);
  if (!mime) return json({ error: 'avatar_bad_type' }, 400);
  const clean = mime === 'image/jpeg' ? cleanJpeg(raw) : mime === 'image/png' ? cleanPng(raw) : cleanWebp(raw);
  if (!clean || !clean.length) return json({ error: 'avatar_bad_type' }, 400);

  const can = await db.rpc('avatar_begin', { p_user: user.id });
  if (can.error) return json({ error: can.error.message }, 403);

  const path = user.id + '/' + crypto.randomUUID() + '.' + EXT[mime];
  const up = await db.storage.from('avatars').upload(path, clean, { contentType: mime, upsert: false, cacheControl: '31536000' });
  if (up.error) return json({ error: 'avatar_store_failed' }, 500);
  const set = await db.rpc('avatar_set', { p_user: user.id, p_path: path, p_bytes: clean.length, p_mime: mime });
  if (set.error) {
    await db.storage.from('avatars').remove([path]);
    return json({ error: set.error.message }, 403);
  }
  return json({ path, bytes: clean.length, mime });
});
