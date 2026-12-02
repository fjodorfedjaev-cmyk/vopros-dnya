// Функция отправки уведомлений «Вопроса дня».
// Вызывает её только сама база (через pg_net) с секретным заголовком x-hook-secret.
// Типы вызова: init (создать ключи), test, comment, reminder, sale (купили карточку в лавке), suggest (новое «Свой вопрос» — админу),
// duel (вызов на дуэль в Секторе, «вызов принят», новая комната, «соперник найден»).
// durak (новая комната в «Дураке» — всем, кто не в ней; «игра начинается, жми Готов» — тем, кто в комнате),
// poker (новый стол в «Покере» — всем, кто за ним не сидит), bid (заявка на покупку в лавке исполнилась — покупателю),
// friend (заявка в друзья — получателю; один раз на пару, перед отправкой база проверяет, что заявка жива и нет блокировки).
// Номера копий карточек в уведомлениях не показываются (с 02.12.2026).
import { createClient } from 'npm:@supabase/supabase-js@2.45.4';
import { sendPush, vapidKey, b64u } from './webpush.js';

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false }
});
// Ссылки в уведомлениях — относительные: помощник сайта (sw.js) открывает их на том адресе, где сайт установлен.
// Поэтому при смене домена функцию менять не нужно.
const SITE = './';
// «Контакт» отправителя для служб уведомлений (VAPID). Не обязан совпадать с адресом сайта.
const VAPID_SUBJECT = Deno.env.get('VAPID_SUBJECT') || 'https://fjodorfedjaev-cmyk.github.io/vopros-dnya/';
const cache: { secret?: string; vapid?: { key: CryptoKey; publicKey: string; subject: string } } = {};

function one(data: unknown) { return Array.isArray(data) ? data[0] : data; }
function cut(s: string, n: number) { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; }
function money(n: number) { const c = Math.round(Number(n || 0) * 100); return (c / 100).toLocaleString('ru-RU', { minimumFractionDigits: c % 100 ? 2 : 0, maximumFractionDigits: 2 }); }

async function hookSecret() {
  if (!cache.secret) { const r = await db.rpc('push_hook_secret'); cache.secret = (r.data as string) || undefined; }
  return cache.secret;
}

async function vapid() {
  if (cache.vapid) return cache.vapid;
  let row = one((await db.rpc('push_vapid_keys')).data) as { pub?: string; priv?: string } | undefined;
  if (!row || !row.pub || !row.priv) {
    // первый запуск: создаём ключи и сохраняем в Vault (если кто-то успел раньше — возьмём его ключи)
    const k = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const jwk = await crypto.subtle.exportKey('jwk', k.privateKey);
    const pub = b64u(await crypto.subtle.exportKey('raw', k.publicKey));
    await db.rpc('push_vapid_store', { p_public: pub, p_private: jwk.d });
    row = one((await db.rpc('push_vapid_keys')).data) as { pub?: string; priv?: string };
  }
  cache.vapid = { key: await vapidKey(row!.pub!, row!.priv!), publicKey: row!.pub!, subject: VAPID_SUBJECT };
  return cache.vapid;
}

type Payload = { title: string; body: string; url: string; tag: string };
async function sendTo(user: string, payload: Payload) {
  const v = await vapid();
  const subs = ((await db.rpc('push_targets', { p_user: user })).data || []) as { endpoint: string; p256dh: string; auth: string }[];
  let sent = 0;
  for (const s of subs) {
    try {
      const st = await sendPush(s, payload, v);
      if (st === 404 || st === 410) await db.rpc('push_disable', { p_endpoint: s.endpoint });
      else if (st >= 200 && st < 300) sent++;
      else console.log('push status', st, new URL(s.endpoint).host);
    } catch (e) { console.log('push error', String(e)); }
  }
  return sent;
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('only POST', { status: 405 });
  const secret = await hookSecret();
  if (!secret || req.headers.get('x-hook-secret') !== secret) return new Response('forbidden', { status: 403 });
  const body = await req.json().catch(() => ({})) as Record<string, unknown>;
  const out: Record<string, unknown> = { type: body.type };

  if (body.type === 'init') {
    out.public = (await vapid()).publicKey;
  } else if (body.type === 'test' && typeof body.user_id === 'string') {
    out.sent = await sendTo(body.user_id, {
      title: '🔔 Уведомления работают', body: 'Так будут приходить напоминания и комментарии к твоим ответам.',
      url: SITE + '?tab=profile', tag: 'test'
    });
  } else if (body.type === 'comment') {
    const c = one((await db.rpc('push_comment_info', { p_comment: body.comment_id })).data) as
      { owner: string; commenter: string; kind: string; name: string; body: string; answer_id: number } | undefined;
    if (c && c.owner !== c.commenter) {
      out.sent = await sendTo(c.owner, {
        title: c.kind === 'fill' ? '💬 Комментарий к твоему слову' : '💬 Комментарий к твоему ответу',
        body: cut(c.name, 40) + ': ' + cut(c.body, 120),
        url: SITE + '?tab=' + (c.kind === 'fill' ? 'fill' : 'today'), tag: 'c' + c.answer_id
      });
    }
  } else if (body.type === 'reminder') {
    const list = ((await db.rpc('push_reminder_targets')).data || []) as { user_id: string; question: string | null }[];
    let sent = 0;
    for (const t of list) {
      sent += await sendTo(t.user_id, {
        title: 'Вопрос дня ждёт тебя 👀',
        body: t.question ? cut(t.question, 140) : 'Загляни: новый вопрос и слово дня уже ждут.',
        url: SITE + '?tab=today', tag: 'reminder'
      });
    }
    out.users = list.length; out.sent = sent;
  } else if (body.type === 'sale') {
    const s = one((await db.rpc('push_sale_info', { p_listing: body.listing_id })).data) as
      { seller: string; card_name: string; serial: number; copies: number; net: number; buyer_name: string } | undefined;
    if (s && s.seller) {
      out.sent = await sendTo(s.seller, {
        title: '🛒 Твою карточку купили',
        body: '«' + s.card_name + '» · +' + money(s.net) + ' 🪙 · покупатель: ' + cut(s.buyer_name, 40),
        url: SITE + '?tab=market', tag: 'sale' + body.listing_id
      });
    }
  } else if (body.type === 'bid') {
    const s = one((await db.rpc('push_bid_info', { p_listing: body.listing_id })).data) as
      { buyer: string; card_name: string; serial: number; copies: number; price: number; seller_name: string } | undefined;
    if (s && s.buyer) {
      out.sent = await sendTo(s.buyer, {
        title: '🛒 Заявка исполнена',
        body: '«' + s.card_name + '» · −' + money(s.price) + ' 🪙 · продавец: ' + cut(s.seller_name, 40),
        url: SITE + '?tab=market', tag: 'bid' + body.listing_id
      });
    }
  } else if (body.type === 'friend') {
    const f = one((await db.rpc('push_friend_info', { p_sender: body.sender, p_receiver: body.receiver })).data) as
      { receiver: string; sender_name: string } | undefined;
    out.alive = !!(f && f.receiver);   // заявка жива, блокировки нет, отправитель не ограничен
    if (f && f.receiver) {
      out.sent = await sendTo(f.receiver, {
        title: '👋 Заявка в друзья', body: cut(f.sender_name, 40) + ' хочет добавить тебя в друзья',
        url: SITE + '?tab=friends', tag: 'friend' + body.sender
      });
    } else out.sent = 0;
  } else if (body.type === 'suggest') {
    const list = ((await db.rpc('push_suggest_info', { p_id: body.suggestion_id })).data || []) as { admin: string; kind: string; body: string }[];
    let sent = 0;
    for (const t of list) {
      const kind = t.kind === 'fill' ? 'Слово' : t.kind === 'poll' ? 'Выбор' : 'Вопрос';
      sent += await sendTo(t.admin, {
        title: '📝 Новое предложение: ' + kind,
        body: cut(t.body, 140),
        url: SITE + '?tab=suggest', tag: 'sug' + body.suggestion_id
      });
    }
    out.sent = sent;
  } else if (body.type === 'duel') {
    const d = one((await db.rpc('push_duel_info', { p_id: body.duel_id })).data) as
      { p1: string; p2: string; p1_name: string; p2_name: string; stake: number } | undefined;
    if (d && body.event === 'invite') {
      out.sent = await sendTo(d.p2, {
        title: '⚔️ Вызов на дуэль', body: cut(d.p1_name, 40) + ' вызывает тебя в Сектор · ставка ' + d.stake + ' 🪙',
        url: SITE + '?tab=duel', tag: 'duel' + body.duel_id
      });
    } else if (d && body.event === 'room') {
      const list = ((await db.rpc('push_room_targets', { p_id: body.duel_id })).data || []) as { user_id: string }[];
      let sent = 0;
      for (const t of list) {
        sent += await sendTo(t.user_id, {
          title: '⚔️ Новая комната в Секторе', body: cut(d.p1_name, 40) + ' ждёт соперника · ставка ' + d.stake + ' 🪙',
          url: SITE + '?tab=duel', tag: 'room' + body.duel_id
        });
      }
      out.sent = sent;
    } else if (d && body.event === 'join') {
      out.sent = await sendTo(d.p1, {
        title: '⚔️ Соперник найден', body: cut(d.p2_name, 40) + ' в твоей комнате — заходи в Сектор и жми «Готов»',
        url: SITE + '?tab=duel', tag: 'duel' + body.duel_id
      });
    } else if (d && body.event === 'accept') {
      out.sent = await sendTo(d.p1, {
        title: '⚔️ Вызов принят', body: cut(d.p2_name, 40) + ' готовится к дуэли — заходи в Сектор и жми «Готов»',
        url: SITE + '?tab=duel', tag: 'duel' + body.duel_id
      });
    }
  } else if (body.type === 'durak') {
    const list = ((await db.rpc('push_durak_targets', { p_id: body.room_id, p_event: body.event })).data || []) as
      { user_id: string; creator_name: string; stake: number }[];
    let sent = 0;
    for (const t of list) {
      sent += await sendTo(t.user_id, body.event === 'start'
        ? { title: '🃏 Дурак начинается', body: 'Жми «Готов» — на это 30 секунд', url: SITE + '?tab=durak', tag: 'durak' + body.room_id }
        : { title: '🃏 Новая комната в Дураке', body: cut(t.creator_name, 40) + ' собирает игру · ' + (t.stake ? 'ставка ' + t.stake + ' 🪙' : 'без ставки'),
            url: SITE + '?tab=durak', tag: 'durak' + body.room_id });
    }
    out.sent = sent;
  } else if (body.type === 'poker') {
    const list = ((await db.rpc('push_poker_targets', { p_id: body.table_id, p_event: body.event })).data || []) as
      { user_id: string; creator_name: string; sb: number; bb: number }[];
    let sent = 0;
    for (const t of list) {
      sent += await sendTo(t.user_id, { title: '♠️ Новый стол в покере', body: cut(t.creator_name, 40) + ' за столом · блайнды ' + money(t.sb) + ' / ' + money(t.bb),
        url: SITE + '?tab=poker', tag: 'poker' + body.table_id });
    }
    out.sent = sent;
  } else {
    return new Response('unknown type', { status: 400 });
  }
  return new Response(JSON.stringify(out), { headers: { 'Content-Type': 'application/json' } });
});
