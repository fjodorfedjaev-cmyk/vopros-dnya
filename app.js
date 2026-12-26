/* Вопрос дня: логика сайта.
   Страница рисуется из JavaScript. Данные хранятся в Supabase: вход, профили, вопросы и ответы.
   Весь текст пользователей вставляется через textContent, поэтому в него нельзя подмешать чужой код. */
(function () {
  'use strict';

  var CFG = window.APP_CONFIG || {};
  var APP = CFG.APP_NAME || 'Вопрос дня';
  var root = document.getElementById('app');
  var sb = null;
  // Версия правил и политики: пишется в аккаунт при регистрации вместе с галочкой «16+».
  var TERMS_VERSION = '2026-12-02';   // редакция Правил и Политики, которую принимают при регистрации (и плашка «Мы переписали…»)
  // Адрес сайта для ссылок из писем — из config.js (SITE_URL). На другом адресе (локальная проверка) — текущая страница.
  function siteUrl() {
    var here = location.origin + location.pathname.replace(/[^\/]*$/, '');
    var s = CFG.SITE_URL;
    try { if (s && new URL(s).origin === location.origin) return s; } catch (e) { /* ничего */ }
    return here;
  }
  function authLink(kind) { return siteUrl() + '?auth=' + kind; }
  // Что пришло в адресе из письма (до того, как supabase-js его прочитает и очистит).
  var AUTH_URL = (function () {
    var q, h;
    try { q = new URLSearchParams(location.search); h = new URLSearchParams(location.hash.replace(/^#/, '')); } catch (e) { return {}; }
    return {
      kind: q.get('auth'),
      type: h.get('type') || q.get('type'),
      error: h.get('error_code') || q.get('error_code') || h.get('error') || q.get('error')
    };
  })();
  // Ссылки-приглашения: личная (?invite=код) и компании (?company=код). Запоминаем до входа/регистрации, открываем после.
  // При регистрации код уходит и на сервер (данные аккаунта), поэтому почту можно подтвердить в другом браузере.
  (function () {
    var q, c, i;
    try { q = new URLSearchParams(location.search); c = q.get('company'); i = q.get('invite'); } catch (e) { return; }
    var ok = false;
    if (c && /^[0-9a-f]{16}$/.test(c)) { try { localStorage.setItem('pending-company', c); localStorage.removeItem('pending-invite'); } catch (e) { /* ничего */ } ok = true; }
    else if (i && /^[0-9a-f]{12}$/.test(i)) { try { localStorage.setItem('pending-invite', i); localStorage.removeItem('pending-company'); } catch (e) { /* ничего */ } ok = true; }
    if (!c && !i) return;
    try { var u = new URL(location.href); u.searchParams.delete('company'); u.searchParams.delete('invite'); history.replaceState(null, '', u.pathname + u.search + u.hash); } catch (e) { /* ничего */ }
    return ok;
  })();
  function pendingInvite() {
    var r = { invite: null, company: null };
    try { r.invite = localStorage.getItem('pending-invite'); r.company = localStorage.getItem('pending-company'); } catch (e) { /* ничего */ }
    return r;
  }
  function openPendingInvite() {
    var c = null;
    try { c = localStorage.getItem('pending-invite'); localStorage.removeItem('pending-invite'); } catch (e) { return; }
    if (c && window.Friends && window.Friends.openInvite) window.Friends.openInvite(c);
  }
  function openPendingCompany() {
    var c = null;
    try { c = localStorage.getItem('pending-company'); localStorage.removeItem('pending-company'); } catch (e) { return; }
    if (c && window.Friends && window.Friends.openJoin) window.Friends.openJoin(c);
  }
  // Встроенный браузер почты на iPhone иногда «теряет» вход сразу после ссылки из письма: supabase-js
  // отправляет запрос как гость, и база отвечает «permission denied». Если сайт вошёл (S.session есть,
  // его ключ не истёк), а запрос к базе ушёл с гостевым ключом — подставляем ключ входа. Запросы входа (/auth/) не трогаем.
  function withSessionToken(url, opts) {
    var u = String((url && url.url) || url || '');
    var tok = S.session && S.session.access_token;
    if (!tok || !opts || !opts.headers || u.indexOf('/auth/v1/') >= 0) return opts;
    if (u.indexOf('/rest/v1/') < 0 && u.indexOf('/functions/v1/') < 0 && u.indexOf('/storage/v1/') < 0) return opts;
    if (S.session.expires_at && S.session.expires_at * 1000 < Date.now() + 5000) return opts;
    var h = new Headers(opts.headers);
    if (h.get('Authorization') !== 'Bearer ' + CFG.SUPABASE_KEY) return opts;
    h.set('Authorization', 'Bearer ' + tok);
    return Object.assign({}, opts, { headers: h });
  }
  function cleanAuthUrl() {
    if (!AUTH_URL.kind && !AUTH_URL.error && !AUTH_URL.type) return;
    try { history.replaceState(null, '', location.pathname); } catch (e) { /* ничего */ }
  }

  // Новые цвета — только в конец: по номеру сайт берёт серый (PALETTE[7]) для неизвестного участника.
  var PALETTE = ['#12806F', '#2F6FDE', '#8A4FD6', '#D6457A', '#D9622B', '#B8860B', '#3C8D2F', '#5B6770', '#C93535', '#1F9AC2', '#8A5A3B'];
  var PALETTE_NAMES = ['бирюзовый', 'синий', 'фиолетовый', 'розовый', 'оранжевый', 'золотистый', 'зелёный', 'серый', 'красный', 'голубой', 'коричневый'];
  var CAT = { deep: 'Глубокий', funny: 'Смешной', spicy: 'Провокационный' };
  // Огонёк серии: свой значок из icons.js (в тексте подменяется картинкой, как 🪙 — монетой).
  var FIRE = (window.Icons && Icons.FIRE) || '🔥';
  function ico(name, cls) { return window.Icons ? Icons.el(name, cls) : el('span', { class: cls || null }); }
  // Реакции: код в базе, эмодзи на экране, подпись для экранного диктора.
  var REACTIONS = [
    ['laugh', '😂', 'смешно'], ['fire', '🔥', 'огонь'], ['heart', '❤️', 'нравится'], ['wow', '🤯', 'взрыв мозга'],
    ['skull', '💀', 'я умер'], ['clap', '👏', 'браво'], ['cry', '😭', 'плачу'], ['eyes', '👀', 'интересно'],
    ['like', '👍', 'согласен'], ['dislike', '👎', 'не согласен'], ['think', '🤔', 'хм'], ['party', '🎉', 'ура'],
    ['hundred', '💯', 'в точку'], ['love', '😍', 'обожаю'], ['angry', '😡', 'злюсь'], ['sick', '🤢', 'фу'],
    ['shock', '😱', 'шок'], ['cool', '😎', 'круто'], ['pray', '🙏', 'спасибо'], ['clown', '🤡', 'клоун']
  ];
  // Основные обновления приходят мгновенно через Realtime; опрос раз в минуту — запасной вариант.
  var POLL_MS = 60000;
  // Эмодзи для аватарки. null — без эмодзи, тогда показывается первая буква имени.
  // Первые 24 — прежние (их уже выбрали друзья), дальше — смешные и кринжовые.
  var EMOJIS = ['😎', '🤠', '🥸', '🤓', '😈', '👻', '💀', '🤖', '👽', '🐱', '🐶', '🦊', '🐼', '🐸', '🐵', '🦁', '🐙', '🦄', '🍕', '🔥', '⚡', '🌚', '🎧', '🏀',
    '🤡', '😭', '🫠', '🥴', '😬', '🤪', '🙃', '😵‍💫', '🫡', '🤭', '😏', '🥹', '🤯', '😳', '🥵', '🥶',
    '🤑', '😜', '🤤', '🫣', '🫢', '😶‍🌫️', '🤮', '🤥', '🧐', '😤', '🤨', '😮‍💨', '🙄', '😩', '🥲', '😇',
    '🤗', '🫥', '😐', '🗿', '🤌', '🫵', '👀', '💅', '🤙', '🧠', '👹', '👺', '💩', '🧌', '👾', '🦆',
    '🐒', '🙈', '🙉', '🙊', '🐷', '🐔', '🦩', '🐊', '🦖', '🦍', '🐀', '🐌', '🦥', '🐧', '🐹', '🦦',
    '🦭', '🐟', '🦀', '🦐', '🥒', '🧀', '🌭', '🥑', '🧃', '🧻', '🪩', '💯'];

  var S = {
    stage: 'loading',        // loading | auth | join | app | fatal
    session: null,
    userId: null,
    email: '',
    authMode: 'login',       // login | register | forgot | check (проверь почту) | link-error | newpass
    check: null,             // { kind: signup | reset, email } — экран «Проверь почту»
    linkKind: null,          // какая ссылка из письма устарела: signup | reset
    recovery: false,         // пришли по ссылке «новый пароль»
    authNotice: null,        // сообщение на экране входа (например, «Аккаунт удалён»)
    profile: null,
    view: 'today',           // today (вопрос) | fill (слово) | poll (выбор) | horo | archive | profile
    kind: 'question',        // какая игра сейчас на экране: question, fill или poll
    archiveKind: 'question', // какая игра выбрана в архиве
    board: { week: null, all: null }, // рейтинг «Сектора»
    points: null,            // мои баллы: { balance, today, game_today }
    boardPeriod: 'week',
    gameState: null,         // start | play | over, пока открыта вкладка «Игра»
    gameMode: (function () { try { var m = localStorage.getItem('game-mode'); if (m === 'farm' || m === 'board') m = 'domino'; return m === 'domino' || m === 'shpion' || m === 'mafia' || m === 'one_card' || m === 'zigzag' || m === 'durak' || m === 'poker' || m === 'bluff' || m === 'casino' ? m : 'sector'; } catch (e) { return 'sector'; } })(), // sector | zigzag | durak | poker | bluff | domino | shpion | mafia | one_card | casino — что открыто во вкладке «Игры» (Ферма спрятана; старые «farm» и «board» → «Домино»)
    zz: null, zzBox: null,   // игра «Зигзаг», пока она на экране
    zzBoard: { week: null, all: null }, // рейтинг «Зигзага»
    zzBoardPeriod: 'week',
    zzSession: null,         // партия «Зигзага» в базе (Promise с её id)
    horoOpen: {},            // какие категории гороскопа раскрыты (сначала все закрыты)
    members: [],             // все участники
    stats: [],               // серии и счётчики по участникам
    coins: {},               // монеты каждого участника: user_id → баланс
    group: null,             // общая статистика компании
    commentDrafts: {},       // недописанные комментарии (панель «Обсуждение»)
    channel: null,           // подписка на мгновенные обновления
    pending: false,
    stale: false,
    fatal: '',
    loadSeq: 0,
    refreshing: false,
    timer: null
  };

  // Данные каждой игры хранятся отдельно. S.today, S.answers и т. д. указывают на данные игры, открытой сейчас (S.kind).
  function blankGame() {
    return { today: null, answers: [], who: [], reactions: [], comments: [], commentReactions: [], editing: false, draft: '', archive: null, authors: {}, authorsFor: '' };
  }
  S.kd = { question: blankGame(), fill: blankGame(), poll: blankGame() };
  // «Свой вопрос»: что предлагаем, откуда пришли, мои предложения, очередь на проверку (только у админа) и черновики.
  function blankSug() {
    var show = false;
    try { show = localStorage.getItem('sug-author') === '1'; } catch (e) { /* без хранилища — выключено */ }
    return { kind: 'question', from: 'today', mine: null, pending: null, admin: false, err: null, showAuthor: show,
      drafts: { question: '', fill: '', poll: { text: '', opts: ['', '', '', ''] } } };
  }
  S.sug = blankSug();
  ['today', 'answers', 'who', 'reactions', 'comments', 'commentReactions', 'editing', 'draft', 'archive'].forEach(function (k) {
    Object.defineProperty(S, k, {
      get: function () { return S.kd[S.kind][k]; },
      set: function (v) { S.kd[S.kind][k] = v; }
    });
  });
  var GAME_RPC = { question: 'ensure_today_question', fill: 'ensure_today_fill', poll: 'ensure_today_poll' };
  // Вкладка дня → вид ответа в базе.
  function kindOf(view) { return view === 'fill' ? 'fill' : view === 'poll' ? 'poll' : 'question'; }
  function isDayView(view) { return view === 'today' || view === 'fill' || view === 'poll'; }

  // Фраза с пропуском: «до ___ после». Ответ подставляется на место пропуска и подсвечивается.
  function fillSentence(prompt, answer, cls, blankId) {
    var parts = String(prompt || '').split('___');
    var mark = el('mark', { class: 'fill-ans' + (answer ? '' : ' empty'), id: blankId || null, text: answer || '______' });
    return el('p', { class: cls || 'ans-body' }, [parts[0] || '', mark, parts.slice(1).join('___')]);
  }
  // Текст ответа: для вопроса как есть, для «Слова» — вставленным во фразу дня.
  function answerBody(text, kind, prompt) {
    return kind === 'fill' ? fillSentence(prompt, text) : el('p', { class: 'ans-body', text: text });
  }

  /* ---------- маленькие помощники ---------- */

  function el(tag, props, kids) {
    var n = document.createElement(tag);
    if (props) {
      Object.keys(props).forEach(function (k) {
        var v = props[k];
        if (v === null || v === undefined || v === false) return;
        if (k === 'class') n.className = v;
        else if (k === 'text') setText(n, v);
        else if (k.slice(0, 2) === 'on') n.addEventListener(k.slice(2), v);
        else n.setAttribute(k, v === true ? '' : v);
      });
    }
    (kids || []).forEach(function (c) {
      if (c === null || c === undefined || c === false) return;
      if (typeof c !== 'string') { n.appendChild(c); return; }
      if (!window.Coin || !Coin.has(c)) { n.appendChild(document.createTextNode(c)); return; }
      var tmp = Coin.fill(document.createElement('span'), c);
      while (tmp.firstChild) n.appendChild(tmp.firstChild);
    });
    return n;
  }
  // Текст в элемент; смайлик 🪙 превращается в нашу монету (coin.js).
  function setText(n, t) {
    if (window.Coin && Coin.has(t)) Coin.fill(n, t);
    else n.textContent = t;
  }

  function safeColor(c) {
    return /^#[0-9A-Fa-f]{6}$/.test(c || '') ? c : PALETTE[0];
  }

  // Светлый ли цвет (тогда белая буква на нём не читается). Яркость по формуле для экранов (sRGB).
  function isLight(hex) {
    var c = safeColor(hex), r = parseInt(c.slice(1, 3), 16), g = parseInt(c.slice(3, 5), 16), b = parseInt(c.slice(5, 7), 16);
    return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 > 0.62;
  }

  function avatar(name, color, small, emoji) {
    var first = Array.from(String(name || '?'))[0] || '?';
    var a = el('span', { class: 'avatar' + (small ? ' sm' : '') + (emoji ? ' emoji' : ''), 'aria-hidden': 'true', text: emoji || first.toUpperCase(), 'data-l': first.toUpperCase() });
    a.style.setProperty('--c', safeColor(color));
    if (!emoji && isLight(color)) a.style.color = '#1A1A1A'; // на светлом цвете буква тёмная
    return a;
  }
  // Имя и аватарка человека: нажал — открывается его мини-профиль (people.js). Нажатие не уходит дальше
  // (не открывает меню ответа и т. п.). opts.cls — свой класс, opts.guard() вернёт false — сейчас открывать нельзя.
  function person(uid, kids, opts) {
    opts = opts || {};
    if (!uid) return el('span', { class: opts.cls || null }, kids);
    var b = el('button', { type: 'button', class: 'person' + (opts.cls ? ' ' + opts.cls : ''), 'aria-label': opts.label || null }, kids);
    Array.prototype.forEach.call(b.querySelectorAll('.avatar'), function (a) { avTag(a, uid); });   // своя картинка, если есть и видна
    b.addEventListener('click', function (ev) {
      ev.stopPropagation();
      if (opts.guard && opts.guard() === false) return;
      if (window.People) window.People.open(uid);
    });
    return b;
  }
  /* ----- Своя картинка на аватарке: путь — avatar_paths (всем, кто видит ник; блокировки в обе стороны скрывают —
     avatars_02), картинка — временная ссылка хранилища на час (createSignedUrls; хранилище само проверяет то же).
     У кого есть картинка, смайлик не показывается нигде: пока картинка грузится, ссылка обновляется или файл не открылся —
     нейтральный круг с первой буквой имени (класс pic-wait). Кто с картинкой — телефон помнит (localStorage av-pic),
     чтобы и при открытии сайта сразу рисовать букву, а не смайлик. Аватарки с номером человека помечены data-av. ----- */
  var AV = { path: {}, at: {}, url: {}, want: {}, timer: null, after: [], known: null };
  var AV_TTL = 3600, AV_RECHECK = 5 * 60 * 1000;
  function avKnown() {
    if (!AV.known) { try { AV.known = JSON.parse(localStorage.getItem('av-pic') || '{}') || {}; } catch (e) { AV.known = {}; } }
    return AV.known;
  }
  function avRemember(uid, has) {
    var k = avKnown();
    if (!!k[uid] === has) return;
    if (has) k[uid] = 1; else delete k[uid];
    var keys = Object.keys(k); if (keys.length > 500) keys.slice(0, keys.length - 500).forEach(function (x) { delete k[x]; });
    try { localStorage.setItem('av-pic', JSON.stringify(k)); } catch (e) { /* без хранилища тоже работает */ }
  }
  function avTag(a, uid) {
    if (!a || !uid) return a;
    a.setAttribute('data-av', uid);
    var p = AV.path[uid], u = p && AV.url[p];
    if (p === undefined || Date.now() - (AV.at[uid] || 0) > AV_RECHECK || (p && !(u && u.exp > Date.now()))) avWant(uid);
    var has = p === undefined ? !!avKnown()[uid] : !!p;
    avShow(a, u && u.url && u.exp > Date.now() ? u.url : null, has);
    return a;
  }
  // Буква вместо смайлика (у кого есть своя картинка) — и обратно, если картинку убрали.
  function avLetter(a, on) {
    var t = a.firstChild && a.firstChild.nodeType === 3 ? a.firstChild : null;
    if (on && !a.classList.contains('pic-wait')) {
      a.setAttribute('data-t', t ? t.nodeValue : ''); a.setAttribute('data-e', a.classList.contains('emoji') ? '1' : '');
      if (t) t.nodeValue = a.getAttribute('data-l') || '?';
      a.classList.remove('emoji'); a.classList.add('pic-wait');
    } else if (!on && a.classList.contains('pic-wait')) {
      if (t) t.nodeValue = a.getAttribute('data-t') || '';
      if (a.getAttribute('data-e') === '1') a.classList.add('emoji');
      a.removeAttribute('data-t'); a.removeAttribute('data-e'); a.classList.remove('pic-wait');
    }
  }
  function avShow(a, url, has) {
    var img = a.querySelector('img.av-img');
    avLetter(a, !!(url || has));
    if (!url) { if (img) img.remove(); a.classList.remove('pic'); return; }
    if (!img) {
      img = el('img', { class: 'av-img', alt: '', decoding: 'async', loading: 'lazy' });
      img.addEventListener('error', function () { img.remove(); a.classList.remove('pic'); });   // не открылась — остаётся буква
      a.appendChild(img);
    }
    if (img.getAttribute('src') !== url) img.setAttribute('src', url);
    a.classList.add('pic');
  }
  function avWant(uid) { AV.want[uid] = 1; if (!AV.timer) AV.timer = setTimeout(avLoad, 40); }
  async function avLoad() {
    AV.timer = null;
    var uids = Object.keys(AV.want); AV.want = {};
    if (!uids.length || !sb || S.stage !== 'app') return;
    var now = Date.now();
    try {
      var r = await sb.rpc('avatar_paths', { p_users: uids });
      if (r.error) throw r.error;
      var got = {}; (r.data || []).forEach(function (x) { got[x.user_id] = x.path; });
      var need = [];
      uids.forEach(function (u) {
        AV.path[u] = got[u] || null; AV.at[u] = now; avRemember(u, !!got[u]);
        var p = got[u]; if (p && !(AV.url[p] && AV.url[p].exp > now + 60000) && need.indexOf(p) < 0) need.push(p);
      });
      if (need.length) {
        var sg = await sb.storage.from('avatars').createSignedUrls(need, AV_TTL);
        var ok = {};
        (sg.data || []).forEach(function (x) { if (x && x.signedUrl && x.path) { ok[x.path] = 1; AV.url[x.path] = { url: x.signedUrl, exp: now + (AV_TTL - 120) * 1000 }; } });
        need.forEach(function (p) { if (!ok[p]) AV.url[p] = { url: null, exp: now + 5 * 60000 }; });   // не дали ссылку — 5 минут не спрашиваем
      }
    } catch (e) {
      uids.forEach(function (u) { AV.at[u] = now; if (AV.path[u] === undefined) AV.path[u] = null; });
    }
    uids.forEach(function (u) {
      var p = AV.path[u], x = p && AV.url[p];
      Array.prototype.forEach.call(document.querySelectorAll('[data-av="' + u + '"]'), function (a) { avShow(a, x && x.url ? x.url : null, !!p); });
    });
    var wait = AV.after; AV.after = [];
    wait.forEach(function (w) { if (uids.indexOf(w.uid) >= 0) { try { w.fn(!!AV.path[w.uid]); } catch (e) { /* ничего */ } } else AV.after.push(w); });
  }
  // Узнать, есть ли у человека своя картинка (сразу, если уже известно; иначе — когда придёт ответ базы)
  function avAfter(uid, fn) {
    if (AV.path[uid] !== undefined && Date.now() - (AV.at[uid] || 0) <= AV_RECHECK) { fn(!!AV.path[uid]); return; }
    AV.after.push({ uid: uid, fn: fn }); avWant(uid);
  }
  function avForget(uid) { delete AV.path[uid]; delete AV.at[uid]; }
  function avHas(uid) { return !!AV.path[uid]; }
  // Временная ссылка на любой файл, который мне можно видеть (модератору — картинки из жалоб)
  async function avUrl(path) {
    var x = AV.url[path];
    if (x && x.url && x.exp > Date.now()) return x.url;
    var r = await sb.storage.from('avatars').createSignedUrl(path, AV_TTL);
    if (r.error || !r.data) return null;
    AV.url[path] = { url: r.data.signedUrl, exp: Date.now() + (AV_TTL - 120) * 1000 };
    return r.data.signedUrl;
  }

  // Что уже есть на телефоне про участника — мини-профиль показывает это сразу, остальное догружает
  function memberInfo(uid) {
    var m = (S.members || []).filter(function (x) { return x.id === uid; })[0] || (S.people && S.people[uid]) || {};
    var st = (S.stats || []).filter(function (x) { return x.user_id === uid; })[0] || {};
    if (uid === S.userId && S.profile) m = S.profile;
    return {
      name: m.display_name || st.display_name || '', color: m.color || st.color, avatar: m.avatar || st.avatar, zodiac: m.zodiac || null,
      streak: st.current_streak, best_streak: st.best_streak, answers: st.total_answers, answered_today: st.answered_today,
      reactions: st.reactions_received, coins: S.coins && S.coins[uid] !== undefined ? S.coins[uid] : (uid === S.userId ? balance() : undefined)
    };
  }

  function parseDay(s) {
    var p = String(s).split('-');
    return new Date(+p[0], +p[1] - 1, +p[2]);
  }
  var fmtLong = new Intl.DateTimeFormat('ru-RU', { weekday: 'long', day: 'numeric', month: 'long' });
  var fmtTime = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit' });
  function dayLabel(day) { return fmtLong.format(parseDay(day)); }
  function timeLabel(iso) { try { return fmtTime.format(new Date(iso)); } catch (e) { return ''; } }

  function describeError(e) {
    var raw = (e && (e.message || e.error_description || e.details)) || String(e || '');
    var m = raw.toLowerCase();
    var text;
    if (m.indexOf('bad_code') >= 0) text = 'Код приглашения не подошёл. Проверь его и попробуй ещё раз.';
    else if (m.indexOf('bad_name') >= 0) text = 'Введи имя, под которым тебя увидят друзья.';
    else if (m.indexOf('not_member') >= 0) text = 'Сначала нужно ввести код приглашения.';
    else if (m.indexOf('sug_limit') >= 0) text = 'На проверке уже ' + SUG_LIMIT + ' твоих предложений — новое можно после проверки.';
    else if (m.indexOf('sug_need_blank') >= 0) text = 'Нужен ровно один пропуск ___ — туда друзья впишут слово.';
    else if (m.indexOf('sug_bad_text') >= 0) text = 'Текст должен быть от 5 до 200 символов.';
    else if (m.indexOf('sug_same_options') >= 0) text = 'Варианты не должны повторяться.';
    else if (m.indexOf('sug_bad_options') >= 0) text = 'Нужно 4 варианта, каждый до 60 символов.';
    else if (m.indexOf('sug_duplicate') >= 0) text = 'Такой уже есть или его уже предложили.';
    else if (m.indexOf('sug_reviewed') >= 0) text = 'Это предложение уже проверено.';
    else if (m.indexOf('not_admin') >= 0) text = 'Проверять предложения может только админ.';
    else if (m.indexOf('invalid login credentials') >= 0) text = 'Почта или пароль не подошли.';
    else if (m.indexOf('already registered') >= 0) text = 'Эта почта уже зарегистрирована. Открой вкладку «Вход».';
    else if (m.indexOf('should be different') >= 0 || m.indexOf('same_password') >= 0) text = 'Новый пароль должен отличаться от старого.';
    else if (m.indexOf('password should be') >= 0 || m.indexOf('weak') >= 0) text = 'Пароль слишком простой. Нужно хотя бы 8 символов.';
    else if (m.indexOf('valid email') >= 0 || m.indexOf('invalid email') >= 0) text = 'Проверь адрес почты.';
    else if (m.indexOf('email not confirmed') >= 0) text = 'Почта ещё не подтверждена. Открой ссылку из письма или отправь письмо ещё раз.';
    else if (m.indexOf('captcha_wait') >= 0) text = 'Дождись проверки «я не робот» над кнопкой и нажми ещё раз.';
    else if (m.indexOf('captcha_load') >= 0) text = 'Не загрузилась проверка «я не робот». Проверь интернет и обнови страницу.';
    else if (m.indexOf('captcha') >= 0) text = 'Проверка «я не робот» не прошла. Попробуй ещё раз.';
    else if (m.indexOf('only request this after') >= 0 || m.indexOf('for security purposes') >= 0) text = 'Слишком часто. Подожди минуту и попробуй ещё раз.';
    else if (m.indexOf('not authorized') >= 0 && m.indexOf('email') >= 0) text = 'На эту почту письмо сейчас не отправить. Напиши владельцу сайта.';
    else if (m.indexOf('error sending') >= 0) text = 'Не получилось отправить письмо. Попробуй чуть позже.';
    else if (m.indexOf('session missing') >= 0) text = 'Ссылка устарела. Запроси новую.';
    else if (m.indexOf('busy_games') >= 0) text = 'Сначала выйди из игр: Дурак, Покер или «Верю — не верю».';
    else if (m.indexOf('admin_account') >= 0) text = 'Аккаунт админа так удалить нельзя.';
    else if (m.indexOf('rate limit') >= 0 || m.indexOf('too many') >= 0) text = 'Слишком много попыток. Подожди немного и повтори.';
    else if (m.indexOf('signups not allowed') >= 0) text = 'Регистрация выключена в настройках Supabase.';
    else if (m.indexOf('row-level security') >= 0) text = S.mod && S.mod.restricted ? 'Аккаунт ограничен модератором: писать комментарии пока нельзя.' : 'Ответить можно только на вопрос за сегодня.';
    else if (m.indexOf('friend_request_limit') >= 0) text = 'Сегодня уже 20 заявок — это максимум. Завтра можно снова.';
    else if (m.indexOf('friends_limit_other') >= 0) text = 'У этого человека уже 200 друзей — больше нельзя.';
    else if (m.indexOf('friends_limit') >= 0) text = 'У тебя уже 200 друзей — это максимум.';
    else if (m.indexOf('friend_self') >= 0) text = 'Себя добавить нельзя.';
    else if (m.indexOf('friend_unavailable') >= 0) text = 'Этого человека добавить нельзя.';
    else if (m.indexOf('request_gone') >= 0) text = 'Заявки уже нет.';
    else if (m.indexOf('search_limit') >= 0) text = 'Слишком много поисков. Попробуй через час.';
    else if (m.indexOf('search_format') >= 0) text = 'Нужен ID: 6 цифр, например «123456» или «Имя#123456».';
    else if (m.indexOf('bad_visibility') >= 0) text = 'Такую видимость выбрать нельзя.';
    else if (m.indexOf('no_company') >= 0) text = 'Ты не в компании — «Компания» выбрать нельзя.';
    else if (m.indexOf('casino_off') >= 0) text = 'Казино сейчас выключено.';
    else if (m.indexOf('duels_off') >= 0) text = 'Дуэли в Секторе выключены.';
    else if (m.indexOf('avatar_limit') >= 0) text = 'Сегодня картинку уже меняли 3 раза. Попробуй завтра.';
    else if (m.indexOf('avatar_banned') >= 0) text = 'Модератор убрал картинку — новую пока загрузить нельзя.';
    else if (m.indexOf('avatar_too_big') >= 0) text = 'Картинка слишком большая: фото — до 10 МБ.';
    else if (m.indexOf('avatar_bad_type') >= 0) text = 'Подойдёт только картинка JPEG, PNG или WebP.';
    else if (m.indexOf('avatar_store_failed') >= 0 || m.indexOf('avatar_bad_path') >= 0) text = 'Не получилось сохранить картинку. Попробуй ещё раз.';
    else if (m.indexOf('invite_required') >= 0) text = 'Нужно приглашение: личная ссылка от участника.';
    else if (m.indexOf('invite_not_found') >= 0) text = 'Приглашение не работает: ссылку поменяли или она с ошибкой. Попроси новую.';
    else if (m.indexOf('invite_self') >= 0) text = 'Себя пригласить нельзя.';
    else if (m.indexOf('invite_change_limit') >= 0) text = 'Новую ссылку можно сделать раз в сутки.';
    else if (m.indexOf('email_disposable') >= 0 || m.indexOf('временная почта') >= 0) text = 'Временная почта не подходит. Зарегистрируйся с обычной почтой.';
    else if (m.indexOf('already_joined') >= 0) text = 'Профиль уже создан. Обнови страницу.';
    else if (m.indexOf('company_name') >= 0) text = 'Название — от 2 до 40 символов.';
    else if (m.indexOf('already_in_company') >= 0) text = 'Ты уже в компании. Чтобы вступить в другую, сначала выйди из своей.';
    else if (m.indexOf('already_member') >= 0) text = 'Этот человек уже в компании.';
    else if (m.indexOf('company_full') >= 0) text = 'В компании уже 20 человек — это максимум.';
    else if (m.indexOf('company_not_found') >= 0) text = 'Ссылка не работает: компании нет или владелец поменял ссылку.';
    else if (m.indexOf('company_create_limit') >= 0) text = 'Сегодня уже создано 3 компании — это максимум. Завтра можно снова.';
    else if (m.indexOf('company_invite_limit') >= 0) text = 'Сегодня уже 20 приглашений — это максимум. Завтра можно снова.';
    else if (m.indexOf('code_limit') >= 0) text = 'Слишком много проверок ссылок за час. Попробуй позже.';
    else if (m.indexOf('not_owner') >= 0) text = 'Это может только владелец компании.';
    else if (m.indexOf('not_friends') >= 0) text = 'Позвать в компанию можно только друга.';
    else if (m.indexOf('invite_gone') >= 0) text = 'Приглашение уже недействительно.';
    else if (m.indexOf('not_in_company') >= 0) text = 'Этого человека уже нет в компании.';
    else if (m.indexOf('company_self') >= 0) text = 'С собой так нельзя.';
    else if (m.indexOf('report_limit') >= 0) text = 'Сегодня уже 10 жалоб — это максимум. Завтра можно снова.';
    else if (m.indexOf('report_duplicate') >= 0) text = 'Ты уже жаловался на это. Мы посмотрим.';
    else if (m.indexOf('report_self') >= 0) text = 'На себя пожаловаться нельзя.';
    else if (m.indexOf('report_deleted') >= 0) text = 'Этот аккаунт удалён.';
    else if (m.indexOf('report_not_found') >= 0) text = 'Этого уже нет или его не видно.';
    else if (m.indexOf('report_note_long') >= 0) text = 'Пояснение — не длиннее 300 символов.';
    else if (m.indexOf('block_self') >= 0) text = 'Себя заблокировать нельзя.';
    else if (m.indexOf('block_unavailable') >= 0) text = 'Этого участника заблокировать нельзя.';
    else if (m.indexOf('room_unavailable') >= 0) text = 'Эта комната недоступна.';
    else if (m.indexOf('user_unavailable') >= 0) text = 'Этого человека позвать нельзя.';
    else if (m === 'restricted' || m.indexOf('restricted') === 0) text = 'Аккаунт ограничен модератором: это пока недоступно.';
    else if (m.indexOf('not_moderator') >= 0) text = 'Это только для модератора.';
    else if (m.indexOf('mod_self') >= 0) text = 'Себя предупредить или ограничить нельзя.';
    else if (m.indexOf('user_deleted') >= 0) text = 'Аккаунт удалён — это действие не нужно.';
    else if (m.indexOf('not_restricted') >= 0) text = 'Ограничение уже снято.';
    else if (m.indexOf('failed to fetch') >= 0 || m.indexOf('networkerror') >= 0 || m.indexOf('load failed') >= 0) text = 'Нет связи с сервером. Проверь интернет.';
    else if (m.indexOf('permission denied') >= 0 || m.indexOf('jwt') >= 0) text = 'Вход сбросился. Обнови страницу, а если не поможет — нажми «Выйти» и войди снова с почтой и паролем.';
    else if (m.indexOf('schema cache') >= 0 || m.indexOf('could not find the') >= 0 || m.indexOf('does not exist') >= 0) text = 'Сайт как раз обновляется. Обнови страницу через минуту.';
    else text = 'Что-то пошло не так.';
    return { text: text, raw: raw };
  }

  function showMsg(node, kind, text, raw) {
    node.className = 'msg' + (kind ? ' ' + kind : '');
    setText(node, text || '');
    if (raw && kind === 'err' && raw !== text) node.appendChild(el('small', { text: raw }));
  }
  function showError(node, e) {
    var d = describeError(e);
    showMsg(node, 'err', d.text, d.raw);
  }

  function plural(n, one, few, many) {
    var m10 = n % 10, m100 = n % 100;
    if (m10 === 1 && m100 !== 11) return one;
    if (m10 >= 2 && m10 <= 4 && (m100 < 10 || m100 >= 20)) return few;
    return many;
  }

  // Человек печатает в поле внутри этого блока? Тогда блок не перерисовываем, чтобы не сбить текст.
  function typingIn(node) {
    var a = document.activeElement;
    return !!(node && a && node.contains(a) && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA'));
  }

  /* Заглавная буква в начале поля и каждой новой строки — только в момент набора.
     Если человек стёр заглавную и напечатал строчную, она так и останется. */
  function isLower(c) { return c !== c.toUpperCase() && c === c.toLowerCase(); }
  function isUpper(c) { return c !== c.toLowerCase() && c === c.toUpperCase(); }
  function atLineStart(v, i) { return v.slice(v.lastIndexOf('\n', i - 1) + 1, i).trim() === ''; }
  function capAt(t, i) {
    var v = t.value, c = v.charAt(i);
    if (!c || !isLower(c) || c.toUpperCase().length !== 1 || !atLineStart(v, i)) return false;
    var s0 = t.selectionStart, e0 = t.selectionEnd;
    t.value = v.slice(0, i) + c.toUpperCase() + v.slice(i + 1);
    try { t.setSelectionRange(s0, e0); } catch (x) { /* ignore */ }
    return true;
  }
  function autoCap(t, ev) {
    var it = (ev && ev.inputType) || '';
    var pv = t._pv, v = t.value;
    if (it.indexOf('delete') === 0) {
      if (pv !== undefined && pv.length - v.length === 1) {
        var k = 0;
        while (k < v.length && pv.charAt(k) === v.charAt(k)) k++;
        if (isUpper(pv.charAt(k)) && atLineStart(pv, k)) t._noCap = true;
      }
      return;
    }
    if (ev && ev.isComposing) return;
    if (it.indexOf('insert') !== 0) return;
    if (t._noCap) { t._noCap = false; return; }
    if (it === 'insertText' && ev.data) capAt(t, t.selectionStart - ev.data.length);
  }

  // Блок занят: человек пишет текст в нём или в нём открыто окно реакций. Пустое поле с курсором не считается.
  function busy(node) {
    var typing = typingIn(node) && document.activeElement.value !== '';
    return typing || !!(openPicker && node && node.querySelector('.picker, .menu')) || !!(AM && node && node.contains(AM.node));
  }

  // Перерисовать блок и вернуть курсор в то же поле, если он там был.
  function keepFocus(node, fn) {
    var a = document.activeElement, id = null, s0 = null, e0 = null;
    if (node && a && node.contains(a) && a.id) {
      id = a.id;
      try { s0 = a.selectionStart; e0 = a.selectionEnd; } catch (x) { /* не текстовое поле */ }
    }
    fn();
    if (!id) return;
    var n = document.getElementById(id);
    if (!n) return;
    n.focus();
    try { if (s0 !== null) n.setSelectionRange(s0, e0); } catch (x) { /* ignore */ }
  }

  // Догоняем обновление, отложенное пока человек был занят.
  function flushStale() {
    if (!S.stale) return;
    setTimeout(function () {
      var f = document.getElementById('friends'), a = document.getElementById('answer-sect');
      if (busy(f) || busy(a)) return;
      S.stale = false;
      if (f) keepFocus(f, function () { fillFriends(f); });
      if (a && myAnswer() && !S.editing) keepFocus(a, function () { fillAnswer(a); });
    }, 150);
  }

  var reduceMotion = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

  // Иконки для нижней панели (статичная разметка, без пользовательских данных).
  var ICONS = {
    today: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16v11H9l-5 4z"/></svg>',
    archive: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>',
    horo: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l2.4 5.6 6 .6-4.6 4 1.4 5.9L12 16l-5.2 3.1 1.4-5.9-4.6-4 6-.6z"/></svg>',
    // коллекция: две карточки внахлёст
    cards: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="3" width="12" height="16" rx="2"/><path d="M5 7.5V19a2 2 0 0 0 2 2h9"/></svg>',
    fill: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 18h6M14 18h6"/><path d="M15.5 4.5l3 3L10 16l-4 1 1-4z"/></svg>',
    // геймпад: корпус, крестик слева, две кнопки справа
    game: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7.5 7h9a4.5 4.5 0 0 1 4.4 3.6l.9 4.6a2.6 2.6 0 0 1-4.6 2.1L15.6 15H8.4l-1.6 2.3a2.6 2.6 0 0 1-4.6-2.1l.9-4.6A4.5 4.5 0 0 1 7.5 7z"/><path d="M8 9.6v3.2M6.4 11.2h3.2"/><path d="M15.6 10.4h.01M17.6 12.2h.01"/></svg>',
    casino: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="3.5"/><path d="M12 3.5v3M12 17.5v3M3.5 12h3M17.5 12h3M6 6l2.1 2.1M15.9 15.9L18 18M6 18l2.1-2.1M15.9 8.1L18 6"/></svg>',
    stats: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 20v-8M12 20V5M19 20v-5"/></svg>',
    // друзья: двое
    friends: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="8.5" r="3.5"/><path d="M2.8 20c1.1-3.4 3.4-5.2 6.2-5.2s5.1 1.8 6.2 5.2"/><circle cx="17" cy="9.5" r="2.8"/><path d="M16 14.6c2.7 0 4.5 1.6 5.3 4.4"/></svg>',
    profile: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 21c1.6-4 4.6-6 8-6s6.4 2 8 6"/></svg>',
    // серый контурный смайлик с плюсом — кнопка «поставить реакцию»
    react: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10" cy="13" r="7"/><path d="M7.3 14.6c.7.9 1.6 1.4 2.7 1.4s2-.5 2.7-1.4"/><path d="M7.8 11h.01M12.2 11h.01"/><path d="M20 3v5M17.5 5.5h5"/></svg>'
  };
  function icon(name) { var i = el('span', { class: 'ico' }); i.innerHTML = ICONS[name]; return i; }

  // Двойной тап (или двойной клик мышью) по карточке. Кнопки, поля и комментарии не считаются.
  function onDoubleTap(node, fn) {
    var last = 0, lx = 0, ly = 0, fired = 0;
    function ignore(t) { return t && t.closest && t.closest('button, a, input, textarea, form, .picker, .menu, .rx, .cmt-peek'); }
    function fire() {
      var now = Date.now();
      if (now - fired < 450) return;
      fired = now;
      try { window.getSelection().removeAllRanges(); } catch (e) { /* ignore */ }
      fn();
    }
    node.addEventListener('dblclick', function (ev) { if (!ignore(ev.target)) { ev.preventDefault(); fire(); } });
    node.addEventListener('pointerup', function (ev) {
      if (ev.pointerType !== 'touch' || ignore(ev.target)) return;
      var now = Date.now();
      if (now - last < 320 && Math.abs(ev.clientX - lx) < 30 && Math.abs(ev.clientY - ly) < 30) { last = 0; fire(); }
      else { last = now; lx = ev.clientX; ly = ev.clientY; }
    });
  }

  // Большое сердце посреди карточки, как в Instagram.
  function heartBurst(node) {
    if (reduceMotion) return;
    var h = el('span', { class: 'burst', 'aria-hidden': 'true', text: '❤️' });
    node.appendChild(h);
    setTimeout(function () { h.remove(); }, 850);
  }

  // Конфетти на холсте: несколько десятков бумажек падают около полутора секунд.
  function confetti(canvas, count) {
    if (reduceMotion || !canvas.getContext) return;
    var ctx = canvas.getContext('2d');
    var W = canvas.width = window.innerWidth, H = canvas.height = window.innerHeight;
    var colors = ['#F2782C', '#FFB347', '#F5F2EF', '#FF6A3D', '#FFD54A'];
    var parts = [];
    for (var i = 0; i < count; i++) {
      parts.push({ x: W / 2 + (Math.random() - 0.5) * 120, y: H * 0.35, vx: (Math.random() - 0.5) * 11, vy: -Math.random() * 11 - 4,
        w: 6 + Math.random() * 6, h: 8 + Math.random() * 8, r: Math.random() * 6, vr: (Math.random() - 0.5) * 0.3, c: colors[i % colors.length] });
    }
    var start = performance.now();
    (function frame(t) {
      var k = (t - start) / 1600;
      ctx.clearRect(0, 0, W, H);
      if (k >= 1 || !canvas.isConnected) return;
      ctx.globalAlpha = Math.max(0, 1 - k * k);
      parts.forEach(function (p) {
        p.vy += 0.32; p.x += p.vx; p.y += p.vy; p.r += p.vr;
        ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.r); ctx.fillStyle = p.c; ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h); ctx.restore();
      });
      requestAnimationFrame(frame);
    })(start);
  }

  // Экран-празднование после ответа: подтверждение, серия и путь к ответам друзей.
  function showCelebration() {
    var st = myStats();
    var n = st ? st.current_streak : 0;
    var milestone = { 3: 'Три дня подряд!', 7: 'Неделя подряд!', 30: 'Месяц подряд!', 100: 'Сто дней подряд!' }[n];
    var others = S.answers.filter(function (a) { return a.user_id !== S.userId; }).length;
    var canvas = el('canvas', { class: 'confetti', 'aria-hidden': 'true' });
    var btn = el('button', { type: 'button', class: 'btn primary', text: others ? 'Смотреть, что ответили друзья' : 'Готово' });
    var overlay = el('div', { class: 'celebrate' + (milestone ? ' big' : ''), role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'cel-title' }, [
      canvas,
      el('div', { class: 'cel-card' }, [
        ico(milestone ? 'trophy' : 'sparkle', 'cel-emoji'),
        el('h2', { id: 'cel-title', class: 'cel-title', text: milestone || (S.kind === 'fill' ? 'Вписано!' : 'Ответ принят!') }),
        n ? el('p', { class: 'cel-streak', text: FIRE + ' Серия: ' + n + ' ' + plural(n, 'день', 'дня', 'дней') + ' подряд' }) : null,
        el('p', { class: 'muted', text: others
          ? 'Ответы друзей открыты: ' + others + ' ' + plural(others, 'ответ', 'ответа', 'ответов') + '.'
          : 'Ты ответил первым. Ответы друзей появятся, как только они ответят.' }),
        btn
      ])
    ]);
    function onKey(ev) { if (ev.key === 'Escape') close(); }
    function close() {
      overlay.remove();
      document.removeEventListener('keydown', onKey);
      var f = document.getElementById('friends');
      if (f && others) f.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
    }
    btn.addEventListener('click', close);
    overlay.addEventListener('click', function (ev) { if (ev.target === overlay || ev.target === canvas) close(); });
    document.addEventListener('keydown', onKey);
    document.body.appendChild(overlay);
    btn.focus();
    confetti(canvas, milestone ? 160 : 80);
  }

  function firstRow(data) { return Array.isArray(data) ? data[0] : data; }
  function mapQ(row) { return { day: row.q_day, id: row.q_id, category: row.q_category, text: row.q_text, options: row.q_options || null }; }
  function myAnswer() {
    for (var i = 0; i < S.answers.length; i++) if (S.answers[i].user_id === S.userId) return S.answers[i];
    return null;
  }
  function profileOf(a) { return a.profiles || {}; }

  /* ---------- реакции ---------- */

  function memberName(id) {
    if (id === S.userId) return 'ты';
    for (var i = 0; i < S.members.length; i++) if (S.members[i].id === id) return S.members[i].display_name;
    if (S.people && S.people[id]) return S.people[id].display_name;
    return 'кто-то';
  }

  // Кто какую реакцию поставил: { laugh: [id, id], fire: [...] }. field — answer_id или comment_id.
  function groupReactions(targetId, list, field) {
    field = field || 'answer_id';
    var g = {};
    list.forEach(function (r) {
      if (r[field] !== targetId) return;
      (g[r.emoji] = g[r.emoji] || []).push(r.user_id);
    });
    return g;
  }

  // Маленькие аватарки тех, кто поставил реакцию: до трёх, остальные — «+N».
  function avatarStack(userIds) {
    var box = el('span', { class: 'astack', 'aria-hidden': 'true' });
    userIds.slice(0, 3).forEach(function (id) {
      var m = id === S.userId && S.profile
        ? { name: S.profile.display_name, color: S.profile.color, avatar: S.profile.avatar }
        : memberOf(id);
      box.appendChild(avTag(avatar(m.name, m.color, true, m.avatar), id));
    });
    if (userIds.length > 3) box.appendChild(el('span', { class: 'more-n', text: '+' + (userIds.length - 3) }));
    return box;
  }

  // Открытое окно выбора реакций (одно на странице). Хранит функцию, которая его закрывает.
  var openPicker = null;
  function closePicker() {
    if (!openPicker) return;
    var close = openPicker;
    openPicker = null;
    close();
  }

  // Временные окошки на всём сайте (комментарии под ответом, правка ответа, «Новая комната»,
  // предупреждение «Выйти»…) закрываются нажатием в любое место мимо них — как во многих приложениях.
  // Окошко помечено data-dismiss="ключ"; кнопка, которая его открывает и закрывает, — data-dismiss-trigger="ключ"
  // (её нажатие — не «мимо»). Как закрыть, сообщает dismissible(ключ, функция); функция сама решает, можно ли
  // (например, правку ответа с изменённым текстом не закрываем, чтобы текст не пропал).
  // Закрываем после самого нажатия (setTimeout), чтобы нажатая кнопка успела сработать.
  // Окна поверх экрана (праздник, карточка, грядка, выбор в профиле) закрываются своим фоном — их не трогаем.
  // opts.blankOnly — закрывать только нажатием по пустому месту: другие кнопки, «Правила», «История игр», поля
  // это окошко не трогают (так в списках карточных игр: «Новая комната» и «История игр» открыты одновременно).
  var dismissers = {};
  var CONTROLS = 'button, a, summary, input, select, textarea, label, [role="button"], [contenteditable]';
  // opts.pass — нажатие мимо закрывает окошко, и нажатая кнопка тоже срабатывает (комментарии, правка ответа: это часть
  // страницы, а не всплывающее меню). Без pass (меню, выбор, «Выйти?») первое нажатие мимо только закрывает окошко —
  // кнопка под пальцем не срабатывает — и кнопка «Назад» на телефоне закрывает его.
  function dismissible(key, close, opts) { dismissers[key] = { close: close, blankOnly: !!(opts && opts.blankOnly), pass: !!(opts && opts.pass) }; }
  // Меню, которые сами следят за собой (меню «⋯» в «Друзьях», предупреждение переплавки): popRegister(узел, закрыть, opts) —
  // вернёт функцию «снять»; opts.pass — как у dismissible.
  var popsExtra = [];
  function popRegister(node, close, opts) {
    var p = { node: node, close: close, pass: !!(opts && opts.pass) };
    popsExtra.push(p);
    return function () { popsExtra = popsExtra.filter(function (x) { return x !== p; }); };
  }
  function safeRun(fn) { try { fn(); } catch (e) { /* не страшно */ } }
  // Что закрывает нажатие по t: { now: [меню — закрыть сразу, нажатие проглотить], later: [части страницы — после нажатия] }
  function outsideOf(t) {
    var res = { now: [], later: [] };
    if (!t || !t.closest) return res;
    // нажатие внутри окна поверх экрана закрывает только то, что лежит в этом же окне (меню «⋯» в листе снизу)
    var ovT = t.closest('.celebrate, .kc-overlay, .kr, .farm-back, .set-back, .set-pop');
    function sameLayer(node) { return !ovT || ovT.contains(node); }
    var inMenu = !!t.closest('.picker, .menu');
    // кнопка, открывшая это же меню, тоже «мимо»: касание закрывает (как и раньше), click проглатывается
    if (openPicker && !ovT && !inMenu) res.now.push(closePicker);
    popsExtra.slice().forEach(function (p) {
      if (!p.node.isConnected) { popsExtra = popsExtra.filter(function (x) { return x !== p; }); return; }
      if (!p.node.contains(t) && sameLayer(p.node)) (p.pass ? res.later : res.now).push(p.close);
    });
    if (inMenu) return res;
    var onControl = !!t.closest(CONTROLS);
    document.querySelectorAll('[data-dismiss]').forEach(function (node) {
      var key = node.getAttribute('data-dismiss');
      if (node.contains(t) || !sameLayer(node) || t.closest('[data-dismiss-trigger="' + key + '"]')) return;
      var d = dismissers[key];
      if (!d || (d.blankOnly && onControl)) return;
      (d.pass || d.blankOnly ? res.later : res.now).push(d.close);
    });
    return res;
  }
  // На iPhone Safari не присылает click, если нажали на «пустое» место (не кнопку), поэтому «мимо» ловим по касанию:
  // палец опустили и подняли почти на том же месте (не прокрутка). Обычный click — для мыши и клавиатуры.
  var TAP = { start: null, at: 0, swallowUntil: 0, later: null };
  function runLater() { var l = TAP.later; TAP.later = null; if (l) l.forEach(safeRun); }
  function onTapDown(ev) {
    if (ev.isPrimary === false || (ev.pointerType === 'mouse' && ev.button !== 0)) { TAP.start = null; return; }
    TAP.start = { x: ev.clientX, y: ev.clientY, t: Date.now(), target: ev.target };
    TAP.swallowUntil = 0;   // новое касание — «проглатывать» можно только click от того касания, которое закрыло меню
  }
  function onTapUp(ev) {
    var st = TAP.start; TAP.start = null;
    if (!st || Math.abs(ev.clientX - st.x) > 12 || Math.abs(ev.clientY - st.y) > 12 || Date.now() - st.t > 900) return;
    TAP.at = Date.now();
    var r = outsideOf(st.target);
    // нижнее меню вкладок — не «мимо»: вкладка сменится сразу (меню при этом закроется)
    if (r.now.length) { if (!(st.target.closest && st.target.closest('.bottom-nav'))) TAP.swallowUntil = Date.now() + 700; r.now.forEach(safeRun); }
    if (r.later.length) { TAP.later = r.later; setTimeout(runLater, 450); }   // после самого нажатия (click), чтобы кнопка успела сработать
  }
  function onOutsideClick(ev) {
    if (TAP.swallowUntil && Date.now() < TAP.swallowUntil) {
      // первое нажатие мимо меню только закрыло его — кнопку под пальцем не нажимаем
      TAP.swallowUntil = 0; ev.preventDefault(); ev.stopPropagation(); if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();
      return;
    }
    if (Date.now() - TAP.at < 900) { if (TAP.later) setTimeout(runLater, 0); return; }   // касание уже обработано
    var r = outsideOf(ev.target), todo = r.now.concat(r.later);
    if (todo.length) setTimeout(function () { todo.forEach(safeRun); }, 0);
  }
  // Кнопка «Назад» на телефоне закрывает верхнее окошко: пока что-то открыто, в истории браузера лежит один лишний шаг.
  // Окна поверх экрана (мини-профиль, «Что нового», листы снизу) закрываются так же, как нажатием по их фону.
  var POPH = { pushed: false, skip: false, timer: null };
  function topOverlay() { var all = document.querySelectorAll('.kc-overlay'); return all.length ? all[all.length - 1] : null; }
  function backTargets() {
    var list = [];
    if (openPicker) list.push(closePicker);
    popsExtra.forEach(function (p) { if (p.node.isConnected && !p.pass) list.push(p.close); });
    document.querySelectorAll('[data-dismiss]').forEach(function (node) {
      var d = dismissers[node.getAttribute('data-dismiss')];
      if (d && !d.pass && !d.blankOnly) list.push(d.close);
    });
    var ov = topOverlay();
    if (ov) list.push(function () { ov.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    return list;
  }
  function popSync() {
    POPH.timer = null;
    var open = backTargets().length > 0;
    if (open && !POPH.pushed) { try { history.pushState({ vdPop: 1 }, ''); POPH.pushed = true; } catch (e) { /* без истории тоже работает */ } }
    else if (!open && POPH.pushed && history.state && history.state.vdPop) { POPH.pushed = false; POPH.skip = true; try { history.back(); } catch (e) { POPH.skip = false; } }
    else if (!open && POPH.pushed) POPH.pushed = false;
  }
  function popSyncSoon() { if (!POPH.timer) POPH.timer = setTimeout(popSync, 0); }
  window.addEventListener('popstate', function () {
    if (POPH.skip) { POPH.skip = false; return; }
    if (!POPH.pushed) return;
    POPH.pushed = false;
    var list = backTargets();
    if (list.length) safeRun(list[0]);   // одно окошко за раз; если открыто ещё — шаг вернётся
    popSyncSoon();
  });
  // Ушёл на другую вкладку — меню и выборы закрываются (то, где можно что-то потерять, не трогаем: pass и blankOnly)
  function closeMenus() {
    closePicker();
    popsExtra.slice().forEach(function (p) { if (p.node.isConnected && !p.pass) safeRun(p.close); });
    document.querySelectorAll('[data-dismiss]').forEach(function (node) {
      var d = dismissers[node.getAttribute('data-dismiss')];
      if (d && !d.pass && !d.blankOnly) safeRun(d.close);
    });
    S.gamePick = null;
  }

  /* ---------- ответы: реакции, меню, обсуждение (новый вид с 26.12.2026) ----------
     Карточка ответа: текст и справа реакции «эмодзи + сколько»; под текстом — до двух последних комментариев.
     Нажатие на ответ открывает маленькое тёмное меню рядом с ним; «Ответить» и превью комментариев —
     нижнюю панель «Обсуждение» со всеми комментариями и полем ввода. Кнопок «⋯», «💬» и «🙂+» на карточке нет. */

  function myReaction(t) {
    var list = t.list();
    for (var i = 0; i < list.length; i++) if (list[i][t.field] === t.id && list[i].user_id === S.userId) return list[i].emoji;
    return null;
  }
  // Цель реакции: ответ (reactions) или комментарий (comment_reactions). list() — общий массив, он меняется на месте.
  function rxTarget(id, list, kind) {
    return { id: id, list: list, field: kind === 'comment' ? 'comment_id' : 'answer_id', table: kind === 'comment' ? 'comment_reactions' : 'reactions', redraw: function () {} };
  }
  // Поставить, сменить или убрать свою реакцию (одна на человека). Сначала на экране, потом в базе; не вышло — как было.
  async function setReaction(t, code) {
    var list = t.list();
    var before = list.filter(function (r) { return r[t.field] === t.id && r.user_id === S.userId; });
    function dropMine() { for (var i = list.length - 1; i >= 0; i--) if (list[i][t.field] === t.id && list[i].user_id === S.userId) list.splice(i, 1); }
    dropMine();
    var row = { user_id: S.userId, emoji: code };
    row[t.field] = t.id;
    if (code) list.push(row);
    t.redraw(code);
    if (code) { try { if (navigator.vibrate) navigator.vibrate(10); } catch (e) { /* не поддерживается */ } }
    try {
      var r = code
        ? await sb.from(t.table).upsert(row, { onConflict: t.field + ',user_id' })
        : await sb.from(t.table).delete().eq(t.field, t.id).eq('user_id', S.userId);
      if (r.error) throw r.error;
    } catch (e) {
      dropMine();
      before.forEach(function (x) { list.push(x); });
      t.redraw(null);
      toast('Не получилось поставить реакцию');
    }
  }
  // Реакции справа от текста: эмодзи и счётчик. На чужом — нажал на счётчик: поставил такую же (или убрал свою).
  // own — своё: только показываем (на своё реакцию ставить нельзя — так решает база).
  function rxChips(t, own) {
    var box = el('div', { class: 'rx' + (t.field === 'comment_id' ? ' small' : ''), role: 'group', 'aria-label': 'Реакции' });
    function draw(bumpCode) {
      var g = groupReactions(t.id, t.list(), t.field), my = myReaction(t);
      box.replaceChildren();
      REACTIONS.forEach(function (rc) {
        var users = g[rc[0]];
        if (!users || !users.length) return;
        var names = users.map(memberName).join(', ');
        var kids = [el('span', { class: 'emo', 'aria-hidden': 'true', text: rc[1] }), el('span', { class: 'n', 'aria-hidden': 'true', text: String(users.length) })];
        if (own) {
          box.appendChild(el('span', { class: 'rxc static', title: names, role: 'img', 'aria-label': rc[2] + ': ' + users.length + ' (' + names + ')' }, kids));
          return;
        }
        var mine = my === rc[0];
        box.appendChild(el('button', {
          type: 'button', class: 'rxc' + (mine ? ' on' : '') + (bumpCode === rc[0] && !reduceMotion ? ' bump' : ''), 'data-code': rc[0], 'aria-pressed': String(mine), title: names,
          'aria-label': rc[2] + ': ' + users.length + ' (' + names + ')' + (mine ? '. Нажми, чтобы убрать свою' : '. Нажми, чтобы поставить такую же'),
          onclick: function (ev) { ev.stopPropagation(); closeAMenu(); setReaction(t, mine ? null : rc[0]); }
        }, kids));
      });
      box.hidden = !box.firstChild;
    }
    t.redraw = function (c) { draw(c); };
    box.quick = function (code) { if (myReaction(t) !== code) setReaction(t, code); };
    draw();
    return box;
  }
  // Все реакции сеткой — пункт «Реакция» в меню. Своя подсвечена, нажал на неё ещё раз — убрал.
  function rxGrid(t) {
    var my = myReaction(t);
    return el('div', { class: 'rx-grid', role: 'group', 'aria-label': 'Выбери реакцию' }, REACTIONS.map(function (rc) {
      var on = my === rc[0];
      return el('button', {
        type: 'button', role: 'menuitemradio', class: 'pick', 'aria-checked': String(on), title: rc[2], text: rc[1],
        'aria-label': rc[2] + (on ? ' — твоя реакция, нажми, чтобы убрать' : ''),
        onclick: function (ev) { ev.stopPropagation(); closeAMenu(); setReaction(t, on ? null : rc[0]); }
      });
    }));
  }

  // Маленькое тёмное меню со значками рядом с сообщением: под ним, а если внизу нет места — над ним; не вылезает
  // за края экрана и за нижнее меню. Закрывается нажатием мимо (popRegister), Esc, «Назад», сменой вкладки.
  // host — блок, внутри которого меню лежит (position: relative), anchor — само сообщение.
  // fill(m) рисует пункты: m.set([...]) — заменить пункты (подменю), m.close() — закрыть.
  var AM = null;
  function closeAMenu() { if (AM) AM.close(); }
  function openAMenu(host, anchor, label, fill, opts) {
    opts = opts || {};
    closePicker(); closeAMenu();
    var menu = el('div', { class: 'menu amenu', role: 'menu', 'aria-label': label });
    var st = { node: menu, close: close };
    var unreg = null;
    function items() { return Array.prototype.slice.call(menu.querySelectorAll('button')); }
    function onKey(ev) {
      if (AM !== st) return;
      if (ev.key === 'Escape') { ev.stopPropagation(); ev.preventDefault(); close(true); return; }
      if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp' || ev.key === 'Home' || ev.key === 'End') {
        var list = items(), i = list.indexOf(document.activeElement);
        if (!list.length) return;
        ev.preventDefault();
        var n = ev.key === 'Home' ? 0 : ev.key === 'End' ? list.length - 1 : ev.key === 'ArrowDown' ? (i + 1) % list.length : (i <= 0 ? list.length - 1 : i - 1);
        list[n].focus();
      }
    }
    function close(back) {
      if (AM !== st) return;
      AM = null;
      if (unreg) unreg();
      document.removeEventListener('keydown', onKey, true);
      var had = menu.contains(document.activeElement);
      menu.remove();
      anchor.classList.remove('menu-on');
      host.classList.remove('menu-host');
      if ((back || had) && opts.returnFocus && opts.returnFocus.isConnected) { try { opts.returnFocus.focus({ preventScroll: true }); } catch (e) { /* ничего */ } }
      flushStale();
    }
    function place() {
      menu.style.left = '0px'; menu.style.top = '0px';
      var hr = host.getBoundingClientRect(), ar = anchor.getBoundingClientRect();
      var mw = menu.offsetWidth, mh = menu.offsetHeight;
      var vw = document.documentElement.clientWidth || window.innerWidth;
      var vv = window.visualViewport, vh = vv ? vv.height + vv.offsetTop : window.innerHeight;
      var nav = document.querySelector('.bottom-nav'), bottom = vh - 8;
      if (nav && !host.closest('.kc-overlay')) { var nr = nav.getBoundingClientRect(); if (nr.height && nr.top > 0) bottom = Math.min(bottom, nr.top - 8); }
      var below = ar.bottom + 6, above = ar.top - 6 - mh, y;
      if (below + mh <= bottom) y = below;
      else if (above >= 8) y = above;
      else y = Math.max(8, Math.min(bottom - mh, (opts.y || ar.top) - mh / 2));
      var x = opts.x != null ? opts.x - 28 : ar.left;
      x = Math.max(8, Math.min(x, vw - 8 - mw));
      menu.style.left = Math.round(x - hr.left) + 'px';
      menu.style.top = Math.round(y - hr.top) + 'px';
    }
    var api = {
      set: function (kids) {
        menu.replaceChildren.apply(menu, kids.filter(Boolean));
        place();
        var f = menu.querySelector('[aria-checked="true"]') || menu.querySelector('button');
        if (f) { try { f.focus({ preventScroll: true }); } catch (e) { f.focus(); } }
      },
      close: function () { close(false); }
    };
    if (S.ansHint) hideAnsHint(true);   // меню открыли — подсказка больше не нужна (до расчёта места: лента сдвинется)
    AM = st;
    host.appendChild(menu);
    host.classList.add('menu-host');
    anchor.classList.add('menu-on');
    unreg = popRegister(menu, function () { close(false); });
    document.addEventListener('keydown', onKey, true);
    menu.addEventListener('focusout', function (ev) { if (ev.relatedTarget && !menu.contains(ev.relatedTarget)) close(false); });
    fill(api);
  }
  // Пункты, общие для меню: тонкая черта, строка-подпись.
  function menuSep() { return el('div', { class: 'menu-sep', role: 'separator' }); }
  function menuMeta(text) { return el('p', { class: 'menu-meta', text: text }); }
  function selecting() { var s = window.getSelection ? String(window.getSelection()) : ''; return !!s; }

  // Подсказка при первом заходе (один раз на аккаунт, помнит телефон): закрывается нажатием или первым открытым меню.
  function ansHintKey() { return 'ans-hint:' + (S.userId || ''); }
  function hideAnsHint(remember) {
    S.ansHint = false;
    if (remember) { try { localStorage.setItem(ansHintKey(), '1'); } catch (e) { /* без хранилища — до перезагрузки */ } }
    var h = document.querySelector('.ans-hint');
    if (h) h.remove();
  }
  function ansHint() {
    if (S.ansHint === false) return null;
    try { if (localStorage.getItem(ansHintKey())) { S.ansHint = false; return null; } } catch (e) { /* покажем */ }
    S.ansHint = true;
    return el('li', { class: 'ans-hint-li' }, [el('button', {
      type: 'button', class: 'ans-hint', onclick: function (ev) { ev.stopPropagation(); hideAnsHint(true); }
    }, [ico('info'), el('span', { text: 'Нажми на ответ, чтобы ответить, поставить реакцию, скопировать или пожаловаться' }), el('span', { class: 'sr', text: '. Нажми, чтобы закрыть подсказку' })])]);
  }

  /* ---------- комментарии ---------- */

  function memberOf(id) {
    for (var i = 0; i < S.members.length; i++) if (S.members[i].id === id) return { name: S.members[i].display_name, color: S.members[i].color, avatar: S.members[i].avatar };
    var p = S.people && S.people[id];
    if (p) return { name: p.display_name, color: p.color, avatar: p.avatar };
    return { name: 'Кто-то', color: PALETTE[7] };
  }
  // Люди не из моего списка (автор ответа в ленте, комментария, реакции): имя, цвет, аватар.
  function rememberPerson(a) {
    if (!a || !a.user_id || !a.profiles) return;
    S.people = S.people || {};
    S.people[a.user_id] = { display_name: a.profiles.display_name, color: a.profiles.color, avatar: a.profiles.avatar };
  }
  async function loadPeople(lists) {
    S.people = S.people || {};
    var known = {}; (S.members || []).forEach(function (m) { known[m.id] = 1; });
    var ids = [];
    lists.forEach(function (l) { (l || []).forEach(function (x) { var u = x.user_id; if (u && u !== S.userId && !known[u] && !S.people[u] && ids.indexOf(u) < 0) ids.push(u); }); });
    if (!ids.length) return;
    try {
      var r = await sb.rpc('people_brief', { p_ids: ids });
      if (r.error) return;
      (r.data || []).forEach(function (x) { S.people[x.user_id] = { display_name: x.display_name, color: x.color, avatar: x.avatar }; });
    } catch (e) { /* без имени — «Кто-то» */ }
  }

  var SEND_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5M5.5 11.5L12 5l6.5 6.5"/></svg>';
  function commentsOf(answerId, list) { return list.filter(function (c) { return c.answer_id === answerId; }); }
  function cmtName(uid) { return uid === S.userId ? 'Ты' : memberOf(uid).name; }

  // Под текстом ответа: два последних комментария (от раннего к позднему) по одной строке и «Ещё N».
  // Нажал — открывается «Обсуждение». Комментариев нет — блока нет.
  function cmtPeek(a, ctx) {
    var items = commentsOf(a.id, ctx.comments());
    if (!items.length) return null;
    var last = items.slice(-2), more = items.length - last.length;
    return el('button', {
      type: 'button', class: 'cmt-peek', 'aria-label': 'Комментарии: ' + items.length + '. Открыть обсуждение',
      onclick: function (ev) { ev.stopPropagation(); openThread(a, ctx, false); }
    }, [more > 0 ? el('span', { class: 'cp-more', text: 'Ещё ' + more }) : null].concat(last.map(function (c) {
      return el('span', { class: 'cp-line' }, [el('b', { class: 'cp-name', text: cmtName(c.user_id) }), ' ', el('span', { text: c.body })]);
    })));
  }

  // «Обсуждение»: нижняя панель с ответом, всеми комментариями и полем ввода (на телефоне поле — над клавиатурой).
  // ctx — откуда ответ: { kind, prompt, reactions(), comments(), creacts(), changed() }.
  function openThread(a, ctx, focusInput) {
    closeAMenu(); closePicker();
    if (S.thread) S.thread.close();
    var p = profileOf(a), aname = p.display_name || memberOf(a.user_id).name || 'Без имени';
    var ownAnswer = a.user_id === S.userId;
    var ov = el('div', { class: 'kc-overlay kc-bottom th-overlay', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Обсуждение ответа' });
    var sheet = el('div', { class: 'kb-sheet th-sheet' });
    var list = el('ul', { class: 'th-list', 'aria-label': 'Комментарии' });
    var scroller = el('div', { class: 'th-scroll' });
    var editing = null;   // комментарий, который сейчас правят
    var input = el('textarea', { id: 'th-input', rows: 1, maxlength: 500, autocomplete: 'off', autocapitalize: 'off', 'data-cap': '1', 'aria-label': 'Комментарий', placeholder: 'Написать комментарий…', enterkeyhint: 'send' });
    input.value = S.commentDrafts[a.id] || '';
    var btn = el('button', { type: 'submit', class: 'send', 'aria-label': 'Отправить', title: 'Отправить' });
    btn.innerHTML = SEND_ICON;
    var editBar = el('div', { class: 'th-edit', hidden: true });
    var msg = el('p', { class: 'msg', role: 'status' });
    var back = document.activeElement;
    function sync() {
      if (!editing) S.commentDrafts[a.id] = input.value;
      btn.disabled = !input.value.trim();
      input.style.height = 'auto';
      input.style.height = Math.min(input.scrollHeight, 120) + 'px';
    }
    input.addEventListener('input', sync);
    input.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) { ev.preventDefault(); form.requestSubmit ? form.requestSubmit() : form.dispatchEvent(new Event('submit', { cancelable: true })); }
    });
    // заметно прокрутил список — меню комментария закрывается (мелкий сдвиг при открытии не считается)
    var sc0 = 0;
    scroller.addEventListener('scroll', function () {
      if (!(AM && sheet.contains(AM.node))) { sc0 = scroller.scrollTop; return; }
      if (Math.abs(scroller.scrollTop - sc0) > 40) closeAMenu();
    }, { passive: true });

    function setEdit(c) {
      editing = c;
      if (c) {
        editBar.hidden = false;
        editBar.replaceChildren(el('span', { text: 'Изменение комментария' }), el('button', { type: 'button', class: 'link quiet', text: 'Отмена', onclick: function (ev) { ev.stopPropagation(); setEdit(null); input.focus(); } }));
        input.value = c.body;
      } else {
        editBar.hidden = true;
        input.value = S.commentDrafts[a.id] || '';
      }
      sync();
    }

    function drawOrig() {
      var rxT = rxTarget(a.id, ctx.reactions, 'answer');
      return el('div', { class: 'th-orig' }, [
        el('div', { class: 'ans-head' }, [
          person(a.user_id, [avatar(aname, p.color, true, p.avatar), el('span', { class: 'ans-name', text: ownAnswer ? 'Твой ответ' : aname })], { cls: 'ans-who', label: 'Профиль: ' + aname, guard: function () { close(); } }),
          el('span', { class: 'ans-time', text: timeLabel(a.created_at) })
        ]),
        el('div', { class: 'ans-main' }, [answerBody(a.body, ctx.kind, ctx.prompt), rxChips(rxT, ownAnswer)])
      ]);
    }
    function drawList() {
      var items = commentsOf(a.id, ctx.comments());
      list.replaceChildren.apply(list, items.length ? items.map(cmtItem) : [el('li', { class: 'th-empty muted', text: 'Комментариев пока нет — напиши первый.' })]);
      if (editing && !items.some(function (c) { return c.id === editing.id; })) setEdit(null);
    }
    function cmtItem(c) {
      var m = memberOf(c.user_id), mine = c.user_id === S.userId;
      var t = rxTarget(c.id, ctx.creacts, 'comment');
      var main = el('div', { class: 'cmt-main', tabindex: '0', role: 'button', 'aria-haspopup': 'menu', 'aria-label': 'Комментарий: ' + (mine ? 'твой' : m.name) + '. Открыть действия' }, [
        el('div', { class: 'cmt-head' }, [
          el('span', { class: 'cmt-name', text: mine ? 'Ты' : m.name }),
          el('span', { class: 'cmt-time', text: timeLabel(c.created_at) + (c.edited_at ? ' · изменён' : '') })
        ]),
        el('p', { class: 'cmt-body', text: c.body }),
        mine && c.hidden_at ? el('p', { class: 'hidden-note', text: 'Скрыт: его видят только ты и модератор.' }) : null
      ]);
      var li = el('li', { class: 'cmt' }, [
        person(c.user_id, [avatar(m.name, m.color, true, m.avatar)], { cls: 'cmt-who', label: 'Профиль: ' + (m.name || 'без имени'), guard: function () { close(); } }),
        el('div', { class: 'cmt-col' }, [main, rxChips(t, mine)])
      ]);
      function open(ev) {
        if (selecting()) return;
        ev.stopPropagation();
        openAMenu(sheet, li, mine ? 'Действия с твоим комментарием' : 'Действия с комментарием: ' + m.name, function (mn) {
          function first() {
            var items = mine ? [
              menuItem('copy', 'Скопировать', async function () { mn.close(); toast((await copyText(c.body)) ? 'Скопировано' : 'Не получилось скопировать'); }),
              c.hidden_at ? null : menuItem('edit', 'Изменить', function () { mn.close(); setEdit(c); input.focus(); input.setSelectionRange(input.value.length, input.value.length); }),
              menuSep(),
              menuItem('trash', 'Удалить', function () { mn.set(confirm()); }, 'danger')
            ] : [
              menuItem('reply', 'Ответить', function () {
                mn.close();
                if (editing) setEdit(null);
                var tag = '@' + m.name + ' ', cur = input.value;
                input.value = cur.indexOf(tag) === 0 ? cur : tag + cur.replace(/^@\S+\s/, '');
                sync(); input.focus(); input.setSelectionRange(input.value.length, input.value.length);
              }),
              menuItem('smile', 'Реакция', function () { mn.set([rxGrid(t)]); }),
              menuItem('copy', 'Скопировать', async function () { mn.close(); toast((await copyText(c.body)) ? 'Скопировано' : 'Не получилось скопировать'); }),
              menuSep(),
              menuItem('flag', 'Пожаловаться', function () { mn.close(); if (window.Moderation) window.Moderation.report('comment', c.id, m.name); }, 'report')
            ];
            mn.set(items);
          }
          function confirm() {
            return [el('p', { class: 'menu-q', text: 'Удалить комментарий?' }), el('div', { class: 'row' }, [
              el('button', { type: 'button', class: 'btn danger', text: 'Удалить', onclick: function (e2) { e2.stopPropagation(); mn.close(); remove(c); } }),
              el('button', { type: 'button', class: 'btn', text: 'Отмена', onclick: function (e2) { e2.stopPropagation(); mn.close(); } })
            ])];
          }
          first();
        }, { returnFocus: main, x: ev.clientX || null, y: ev.clientY || null });
      }
      li.addEventListener('click', function (ev) {
        if (ev.target.closest('button, a, .menu, .rx')) return;
        open(ev);
      });
      main.addEventListener('keydown', function (ev) { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); open(ev); } });
      return li;
    }
    async function remove(c) {
      var arr = ctx.comments(), idx = arr.indexOf(c);
      if (idx >= 0) arr.splice(idx, 1);
      drawList(); ctx.changed();
      try {
        var r = await sb.from('comments').delete().eq('id', c.id);
        if (r.error) throw r.error;
        toast('Комментарий удалён');
      } catch (e) {
        arr = ctx.comments();
        if (arr.indexOf(c) < 0) { arr.push(c); arr.sort(function (x, y) { return String(x.created_at).localeCompare(String(y.created_at)); }); }
        drawList(); ctx.changed();
        toast('Не получилось удалить');
      }
    }
    var form = el('form', {
      class: 'th-form',
      onsubmit: async function (ev) {
        ev.preventDefault();
        var text = input.value.trim();
        if (!text || btn.disabled) return;
        btn.disabled = true;
        showMsg(msg, '', '');
        try {
          var cols = 'id, answer_id, user_id, body, created_at, edited_at, hidden_at';
          if (editing) {
            var c = editing;
            if (text === c.body) { setEdit(null); return; }
            var u = await sb.from('comments').update({ body: text }).eq('id', c.id).select(cols).single();
            if (u.error) throw u.error;
            Object.assign(c, u.data);
            var arr = ctx.comments();
            arr.forEach(function (x) { if (x.id === c.id) Object.assign(x, u.data); });
            setEdit(null);
            toast('Комментарий изменён');
          } else {
            var r = await sb.from('comments').insert({ answer_id: a.id, user_id: S.userId, body: text }).select(cols).single();
            if (r.error) throw r.error;
            var all = ctx.comments();
            if (!all.some(function (x) { return x.id === r.data.id; })) all.push(r.data);
            S.commentDrafts[a.id] = '';
            input.value = '';
            sync();
          }
          drawList(); ctx.changed();
          scroller.scrollTop = scroller.scrollHeight;
        } catch (e) {
          showError(msg, e);
        } finally {
          btn.disabled = !input.value.trim();
        }
      }
    }, [input, btn]);

    // Клавиатура на телефоне: окно занимает только видимую часть экрана, поэтому поле ввода — над клавиатурой.
    var vv = window.visualViewport;
    function fit() {
      if (!vv) return;
      ov.style.top = Math.round(vv.offsetTop) + 'px';
      ov.style.bottom = 'auto';
      ov.style.height = Math.round(vv.height) + 'px';
    }
    function onKey(ev) { if (ev.key === 'Escape' && !AM) { ev.stopPropagation(); close(); } }
    function close() {
      if (S.thread !== th) return;
      S.thread = null;
      closeAMenu();
      if (vv) { vv.removeEventListener('resize', fit); vv.removeEventListener('scroll', fit); }
      document.removeEventListener('keydown', onKey, true);
      ov.remove();
      if (!document.querySelector('.kc-overlay')) document.body.classList.remove('pf-lock');
      ctx.changed();
      if (back && back.isConnected && back.focus) { try { back.focus({ preventScroll: true }); } catch (e) { /* ничего */ } }
    }
    var th = { close: close, redraw: function () { if (!AM || !sheet.contains(AM.node)) drawList(); }, answerId: a.id };
    S.thread = th;
    ov.addEventListener('click', function (ev) { if (ev.target === ov) close(); });
    document.addEventListener('keydown', onKey, true);
    if (vv) { vv.addEventListener('resize', fit); vv.addEventListener('scroll', fit); fit(); }
    scroller.append(drawOrig(), el('h2', { class: 'th-title', id: 'th-title', tabindex: '-1', text: 'Обсуждение' }), list);
    sheet.append(
      el('span', { class: 'kb-grip', 'aria-hidden': 'true' }),
      el('button', { type: 'button', class: 'kb-close', 'aria-label': 'Закрыть', text: '×', onclick: close }),
      scroller, editBar, msg, form);
    ov.appendChild(sheet);
    document.body.appendChild(ov);
    document.body.classList.add('pf-lock');
    drawList();
    sync();
    if (focusInput) { input.focus(); input.setSelectionRange(input.value.length, input.value.length); }
    else { var h = sheet.querySelector('#th-title'); if (h) h.focus({ preventScroll: true }); }
    scroller.scrollTop = focusInput ? scroller.scrollHeight : 0;
  }

  /* ---------- знаки зодиака и гороскоп ---------- */

  // Код знака, символ, название, даты. ︎ — показать символ как текст, а не как цветной эмодзи.
  var ZODIAC = [
    ['aries', '♈', 'Овен', '21.03–19.04'], ['taurus', '♉', 'Телец', '20.04–20.05'],
    ['gemini', '♊', 'Близнецы', '21.05–20.06'], ['cancer', '♋', 'Рак', '21.06–22.07'],
    ['leo', '♌', 'Лев', '23.07–22.08'], ['virgo', '♍', 'Дева', '23.08–22.09'],
    ['libra', '♎', 'Весы', '23.09–22.10'], ['scorpio', '♏', 'Скорпион', '23.10–21.11'],
    ['sagittarius', '♐', 'Стрелец', '22.11–21.12'], ['capricorn', '♑', 'Козерог', '22.12–19.01'],
    ['aquarius', '♒', 'Водолей', '20.01–18.02'], ['pisces', '♓', 'Рыбы', '19.02–20.03']
  ];
  function zodiacOf(code) { return ZODIAC.filter(function (z) { return z[0] === code; })[0] || null; }

  // Упрощённые созвездия: точки в квадрате 100×100, соединённые линиями (собственная стилизация).
  var STARS = {
    aries: [[[14, 58], [38, 44], [62, 40], [84, 52]]],
    taurus: [[[12, 18], [36, 44], [50, 56], [62, 44], [88, 20]], [[50, 56], [46, 74], [40, 88]]],
    gemini: [[[24, 12], [26, 40], [22, 66], [18, 88]], [[64, 12], [66, 40], [70, 66], [76, 88]], [[26, 40], [66, 40]]],
    cancer: [[[50, 14], [50, 46], [22, 82]], [[50, 46], [80, 80]]],
    leo: [[[20, 34], [32, 18], [50, 20], [56, 36], [44, 48], [60, 70], [84, 76], [80, 52], [56, 36]]],
    virgo: [[[14, 20], [30, 34], [46, 30], [56, 48], [48, 70], [30, 86]], [[56, 48], [76, 54], [88, 76]]],
    libra: [[[16, 62], [34, 30], [66, 30], [84, 62]], [[34, 30], [50, 14], [66, 30]], [[16, 62], [24, 82]]],
    scorpio: [[[10, 24], [22, 30], [34, 34], [44, 46], [48, 62], [56, 76], [70, 82], [84, 74], [88, 60]], [[22, 30], [18, 14]]],
    sagittarius: [[[18, 76], [34, 60], [50, 52], [66, 36], [84, 18]], [[50, 52], [56, 72], [40, 84]], [[66, 36], [76, 50]]],
    capricorn: [[[14, 30], [30, 60], [52, 80], [86, 46], [62, 34], [14, 30]]],
    aquarius: [[[10, 38], [24, 30], [38, 40], [52, 30], [66, 40], [80, 30], [92, 40]], [[24, 62], [40, 70], [56, 62], [72, 70]]],
    pisces: [[[12, 18], [24, 34], [36, 52], [52, 70], [70, 60], [88, 66]], [[52, 70], [46, 88]]]
  };

  var SVGNS = 'http://www.w3.org/2000/svg';
  function svgEl(tag, attrs) {
    var n = document.createElementNS(SVGNS, tag);
    Object.keys(attrs).forEach(function (k) { n.setAttribute(k, attrs[k]); });
    return n;
  }
  // Картинка знака: тёмный квадрат, россыпь мелких звёзд и созвездие светящимися линиями.
  function constellation(code, size) {
    var svg = svgEl('svg', { viewBox: '0 0 100 100', width: size, height: size, class: 'const', 'aria-hidden': 'true' });
    var gid = 'g' + code + Math.random().toString(36).slice(2, 7);
    var defs = svgEl('defs', {});
    var grad = svgEl('radialGradient', { id: gid, cx: '50%', cy: '40%', r: '75%' });
    grad.appendChild(svgEl('stop', { offset: '0%', 'stop-color': '#3A2416' }));
    grad.appendChild(svgEl('stop', { offset: '100%', 'stop-color': '#121212' }));
    defs.appendChild(grad);
    svg.appendChild(defs);
    svg.appendChild(svgEl('rect', { x: 0, y: 0, width: 100, height: 100, rx: 14, fill: 'url(#' + gid + ')' }));
    // фоновые звёзды — всегда одинаковые для знака
    var h = hash32(code + '|sky');
    for (var i = 0; i < 26; i++) {
      h = (Math.imul(h, 1664525) + 1013904223) >>> 0;
      var x = h % 100; h = (Math.imul(h, 1664525) + 1013904223) >>> 0;
      var y = h % 100; h = (Math.imul(h, 1664525) + 1013904223) >>> 0;
      svg.appendChild(svgEl('circle', { cx: x, cy: y, r: (h % 3 === 0) ? 0.7 : 0.4, fill: '#E8E6E3', opacity: 0.35 + (h % 40) / 100 }));
    }
    (STARS[code] || []).forEach(function (line) {
      var pts = line.map(function (pt) { return pt.join(','); }).join(' ');
      svg.appendChild(svgEl('polyline', { points: pts, fill: 'none', stroke: '#F2782C', 'stroke-opacity': 0.35, 'stroke-width': 5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
      svg.appendChild(svgEl('polyline', { points: pts, fill: 'none', stroke: '#FFC08A', 'stroke-width': 1.4, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
      line.forEach(function (pt) {
        svg.appendChild(svgEl('circle', { cx: pt[0], cy: pt[1], r: 3.4, fill: '#F2782C', opacity: 0.35 }));
        svg.appendChild(svgEl('circle', { cx: pt[0], cy: pt[1], r: 1.8, fill: '#FFF4E8' }));
      });
    });
    return svg;
  }

  // Простой хэш строки (FNV-1a): по знаку и дате всегда получается одно и то же число.
  function hash32(str) {
    var h = 2166136261;
    for (var i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
    return h >>> 0;
  }

  var HORO_CATS = [
    ['love', 'Любовь', '<path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/>'],
    ['work', 'Работа и учёба', '<rect x="3.5" y="7.5" width="17" height="12" rx="2.5"/><path d="M9 7.5V6a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v1.5M3.5 13h17"/>'],
    ['money', 'Финансы', '<rect x="3.5" y="6" width="17" height="13" rx="2.5"/><path d="M3.5 10h12a2 2 0 0 1 2 2v0a2 2 0 0 1-2 2h-1M16.5 12h.01"/><path d="M6 6l9-2.5 1.2 2.5"/>'],
    ['mood', 'Настроение', '<circle cx="12" cy="12" r="8.5"/><path d="M8.5 13.8c.9 1.3 2.1 2 3.5 2s2.6-.7 3.5-2M9 9.5h.01M15 9.5h.01"/>'],
    ['luck', 'Удача', '<circle cx="9" cy="9" r="3.2"/><circle cx="15" cy="9" r="3.2"/><circle cx="9" cy="15" r="3.2"/><circle cx="15" cy="15" r="3.2"/><path d="M15 17.5l3 3"/>']
  ];
  var DAY_COLORS = [
    ['Оранжевый', '#F2782C'], ['Красный', '#E5484D'], ['Розовый', '#E55BA0'], ['Фиолетовый', '#8E5BE8'],
    ['Синий', '#3E7BFA'], ['Голубой', '#4CC3FF'], ['Бирюзовый', '#1FB8A6'], ['Зелёный', '#3DBA5D'],
    ['Мятный', '#7EE0B5'], ['Жёлтый', '#F5C842'], ['Золотой', '#D4A72C'], ['Белый', '#F2F2F2'],
    ['Серебряный', '#B8BEC6'], ['Бордовый', '#9B2C45'], ['Коричневый', '#8B5E3C'], ['Чёрный', '#0A0A0A']
  ];

  function tallinnDay() {
    try {
      return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Tallinn', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    } catch (e) { return new Date().toISOString().slice(0, 10); }
  }

  // Гороскоп знака на день: звёзды, текст для каждой категории, счастливое число и цвет.
  function horoscopeFor(code, day) {
    var texts = window.HOROSCOPE_TEXTS || {};
    var cats = HORO_CATS.map(function (c) {
      var v = hash32(code + '|' + day + '|' + c[0] + '|stars') % 100;
      var stars = v < 5 ? 1 : v < 20 ? 2 : v < 50 ? 3 : v < 80 ? 4 : 5;
      var pool = (texts[c[0]] && texts[c[0]][String(stars)]) || [];
      var text = pool.length ? pool[hash32(code + '|' + day + '|' + c[0] + '|text') % pool.length] : '';
      return { key: c[0], title: c[1], icon: c[2], stars: stars, text: text };
    });
    return {
      cats: cats,
      lucky: hash32(code + '|' + day + '|lucky') % 99 + 1,
      color: DAY_COLORS[hash32(code + '|' + day + '|color') % DAY_COLORS.length]
    };
  }

  function catIcon(path) {
    var i = el('span', { class: 'cat-ico', 'aria-hidden': 'true' });
    i.innerHTML = '<svg viewBox="0 0 24 24">' + path + '</svg>';
    return i;
  }

  function starRow(n) {
    var box = el('span', { class: 'stars', 'aria-label': n + ' из 5' });
    for (var i = 1; i <= 5; i++) box.appendChild(el('span', { class: i <= n ? 'on' : 'off', 'aria-hidden': 'true', text: i <= n ? '★' : '☆' }));
    return box;
  }

  // Выбор знака: 12 кнопок с символом, названием и датами.
  function zodiacPicker(current, onPick) {
    var box = el('div', { class: 'zodiacs', role: 'radiogroup', 'aria-label': 'Знак зодиака' });
    ZODIAC.forEach(function (z, i) {
      box.appendChild(el('button', {
        type: 'button', class: 'zod', role: 'radio', 'data-sign': z[0], 'aria-checked': String(current === z[0]),
        onclick: function () {
          onPick(z[0]);
          Array.prototype.forEach.call(box.children, function (x, j) { x.setAttribute('aria-checked', String(j === i)); });
        }
      }, [el('span', { class: 'zod-g', 'aria-hidden': 'true' }, [ico(z[0])]), el('span', { class: 'zod-n', text: z[2] })]));
    });
    return box;
  }

  var fmtDayYear = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' });

  function viewHoroscope() {
    var z = zodiacOf(S.profile.zodiac);
    if (!z) {
      return [el('section', { class: 'card horo-empty' }, [
        el('h2', { class: 'horo-empty-title', text: 'Укажи свой знак зодиака' }),
        el('p', { class: 'muted', text: 'Гороскоп откроется, как только ты выберешь знак в профиле. Это займёт пару секунд.' }),
        el('button', { type: 'button', class: 'btn primary', text: 'Выбрать знак', onclick: function () {
          S.profileOpen = 'zodiac'; // в профиле сразу раскроется выбор знака
          go('profile');
          setTimeout(function () { var p = document.getElementById('zodiac-field'); if (p) p.scrollIntoView({ block: 'center' }); }, 50);
        } })
      ])];
    }
    var day = (S.today && S.today.day) || tallinnDay();
    var h = horoscopeFor(z[0], day);
    var list = el('div', { class: 'horo-list' });
    h.cats.forEach(function (c) {
      var open = !!S.horoOpen[c.key];
      var panel = el('div', { class: 'horo-panel', id: 'horo-' + c.key, 'aria-hidden': String(!open) }, [
        el('div', { class: 'horo-panel-in' }, [el('div', { class: 'horo-text', text: c.text })])
      ]);
      var btn = el('button', {
        type: 'button', class: 'horo-row', 'aria-expanded': String(open), 'aria-controls': 'horo-' + c.key,
        onclick: function () {
          var now = btn.getAttribute('aria-expanded') !== 'true';
          S.horoOpen[c.key] = now;
          btn.setAttribute('aria-expanded', String(now));
          panel.setAttribute('aria-hidden', String(!now));
          item.classList.toggle('open', now);
        }
      }, [catIcon(c.icon), el('span', { class: 'horo-title', text: c.title }), starRow(c.stars), el('span', { class: 'chev', 'aria-hidden': 'true' })]);
      var item = el('div', { class: 'horo-item' + (open ? ' open' : '') }, [btn, panel]);
      list.appendChild(item);
    });
    var sw = el('span', { class: 'color-dot', 'aria-hidden': 'true' });
    sw.style.background = h.color[1];
    return [el('section', { class: 'card horo' }, [
      el('div', { class: 'horo-head' }, [
        constellation(z[0], 92),
        el('div', { class: 'horo-head-text' }, [
          el('span', { class: 'horo-date', text: fmtDayYear.format(parseDay(day)).replace(' г.', '') }),
          el('h2', { class: 'horo-sign' }, [el('span', { class: 'horo-glyph', 'aria-hidden': 'true' }, [ico(z[0])]), el('span', { text: z[2] })]),
          el('span', { class: 'muted', text: 'Твой гороскоп на сегодня' })
        ])
      ]),
      el('hr', { class: 'divider' }),
      list,
      el('hr', { class: 'divider' }),
      el('div', { class: 'tiles two' }, [
        el('div', { class: 'tile' }, [el('span', { class: 'tile-l', text: 'Счастливое число' }), el('span', { class: 'tile-n big', text: String(h.lucky) })]),
        el('div', { class: 'tile' }, [el('span', { class: 'tile-l', text: 'Цвет дня' }), el('span', { class: 'tile-color' }, [sw, el('span', { text: h.color[0] })])])
      ])
    ])];
  }

  /* ---------- загрузка данных ---------- */

  async function loadUserData() {
    var seq = ++S.loadSeq;
    if (!S.session) { S.stage = 'auth'; render(); return; }
    if (S.recovery) { S.stage = 'auth'; S.authMode = 'newpass'; render(); return; }
    S.stage = 'loading'; render();
    try {
      var p = await sb.from('profiles').select('id, display_name, color, avatar, zodiac').eq('id', S.userId).maybeSingle();
      if (seq !== S.loadSeq) return;
      if (p.error) throw p.error;
      if (!p.data) { S.profile = null; S.stage = 'join'; render(); return; }
      S.profile = p.data;
      S.kind = 'question';
      loadModeration();
      await Promise.all([loadExtra(), loadBoardFlags()]);
      await loadToday();
      if (seq !== S.loadSeq) return;
      S.stage = 'app'; S.view = 'today'; S.kind = 'question'; render();
      openTabFromLink();
      openPendingCompany();
      openPendingInvite();
      setTimeout(checkFriendNotices, 600);   // плашка «Тебе пришла заявка в друзья» — когда сайт уже открыт
      maybeShowInstallHint();
      refreshPushState(true).then(maybeShowPushHint);
      refreshSugBadge();
      startPolling();
    } catch (e) {
      if (seq !== S.loadSeq) return;
      S.stage = 'fatal'; S.fatal = e; render();
    }
  }

  // Мой ID (#), видимость ответов по умолчанию, выбирал ли уже (экран первого выбора).
  async function loadExtra() {
    try {
      var r = await sb.rpc('my_profile_extra');
      S.extra = (!r.error && r.data) ? Object.assign({ loaded: true }, r.data) : { loaded: false };
    } catch (e) { S.extra = { loaded: false }; }
  }

  // Модератор ли я, ограничен ли мой аккаунт; непрочитанные предупреждения модератора — окном при входе.
  function loadModeration() {
    S.mod = S.mod || {};
    sb.rpc('my_moderation').then(function (r) {
      if (r.error) return;
      S.mod = r.data || {};
      if (S.stage === 'app' && S.view === 'profile') render();
    }).catch(function () { /* тихо */ });
    if (window.Moderation) setTimeout(function () { window.Moderation.checkWarnings(); }, 600);
  }

  /* ----- Плашка «Тебе пришла заявка в друзья от …» при входе (friend_notices; friends_02_notices) ----- */
  // Только новые (ещё не видел) входящие заявки; база не отдаёт заявки от заблокированных, ограниченных и отменённые.
  // «Посмотреть» — вкладка «Друзья» (там заявки), «×» — закрыть; в обоих случаях заявки считаются увиденными.
  async function checkFriendNotices() {
    if (S.stage !== 'app' || document.querySelector('.fr-notice')) return;
    var r;
    try { r = await sb.rpc('friend_notices'); } catch (e) { checkDocsNotice(); return; }
    if (!r || r.error || !(r.data || []).length || S.stage !== 'app') { checkDocsNotice(); return; }
    var list = r.data, first = list[0];
    var text = list.length === 1 ? 'Тебе пришла заявка в друзья от ' + (first.name || 'участника')
      : 'Тебе пришли заявки в друзья: ' + (first.name || 'участник') + ' и ещё ' + (list.length - 1);
    var box = el('div', { class: 'fr-notice', role: 'status' });
    function done() { box.remove(); sb.rpc('friend_notices_seen').then(function () {}, function () {}); setTimeout(checkDocsNotice, 300); }
    box.append(
      avTag(avatar(first.name, first.color, true, first.avatar), first.sender),
      el('span', { class: 'fr-notice-t', text: text }),
      el('button', { type: 'button', class: 'btn primary fr-notice-go', text: 'Посмотреть', onclick: function () {
        done();
        try { localStorage.setItem('fr-tab', 'friends'); } catch (e) { /* ничего */ }
        if (window.Friends && window.Friends.showFriendsTab) window.Friends.showFriendsTab();
        switchTab('friends');
      } }),
      el('button', { type: 'button', class: 'fr-notice-x', 'aria-label': 'Закрыть', text: '×', onclick: done }));
    document.body.appendChild(box);
  }

  // Плашка «Мы переписали Правила и Политику приватности подробнее» — один раз на устройстве (localStorage docs-seen = TERMS_VERSION).
  // Повторного согласия не нужно. Кто при регистрации уже принял эту редакцию (terms_version в аккаунте), плашку не видит.
  // Показывается после плашки о заявках в друзья, перед «Что нового» (все — сверху, по очереди).
  function checkDocsNotice() {
    if (S.stage !== 'app' || document.querySelector('.fr-notice')) return;
    var seen = false;
    try { seen = localStorage.getItem('docs-seen') === TERMS_VERSION; } catch (e) { seen = true; }
    if (seen) { checkWhatsNew(); return; }
    function mark() { try { localStorage.setItem('docs-seen', TERMS_VERSION); } catch (e) { /* ничего */ } }
    var meta = (S.session && S.session.user && S.session.user.user_metadata) || {};
    if (meta.terms_version && meta.terms_version >= TERMS_VERSION) { mark(); checkWhatsNew(); return; }
    var box = el('div', { class: 'fr-notice docs-notice', role: 'status' });
    function done() { box.remove(); mark(); setTimeout(checkWhatsNew, 300); }
    box.append(
      el('span', { class: 'fr-notice-t' }, [
        'Мы переписали ', el('a', { href: 'rules.html', target: '_blank', rel: 'noopener', text: 'Правила' }),
        ' и ', el('a', { href: 'privacy.html', target: '_blank', rel: 'noopener', text: 'Политику приватности' }),
        ' подробнее. Почитать — внизу Профиля.']),
      el('button', { type: 'button', class: 'btn primary fr-notice-go', text: 'Понятно', onclick: done }));
    document.body.appendChild(box);
  }

  // Плашка «Что нового» (whatsnew.js) — третья в очереди: заявка в друзья → документы → «Что нового».
  function checkWhatsNew() {
    if (S.stage !== 'app' || document.querySelector('.fr-notice')) return;
    if (window.WhatsNew && window.WhatsNew.check) window.WhatsNew.check();
  }

  async function loadToday() {
    var k = S.kind;
    var r = await sb.rpc(GAME_RPC[k]);
    if (r.error) throw r.error;
    var row = firstRow(r.data);
    if (!row) throw new Error(k === 'fill' ? 'Фраза на сегодня не найдена' : k === 'poll' ? 'Выбор на сегодня не найден' : 'Вопрос на сегодня не найден');
    S.kd[k].today = mapQ(row);
    await loadDay(k);
  }

  async function loadDay(kind) {
    var k = kind || S.kind, G = S.kd[k];
    if (!G.today) return;
    var day = G.today.day;
    // Чужие ответы — лентой из базы (сначала друзья, свежие сверху, по 20), свой — отдельно.
    var want = Math.min(50, Math.max(20, G.feedCount || 0));
    var res = await Promise.all([
      sb.from('answers').select('id, user_id, body, created_at, updated_at, hidden_at, visibility, profiles!answers_user_id_fkey(display_name, color, avatar)').eq('day', day).eq('kind', k).eq('user_id', S.userId),
      sb.rpc('who_answered', { p_day: day, p_kind: k }),
      sb.from('profiles').select('id, display_name, color, avatar, zodiac').order('created_at', { ascending: true }),
      sb.rpc('member_stats'),
      sb.rpc('my_points'),
      sb.rpc('feed_answers', { p_day: day, p_kind: k, p_limit: want, p_cursor: null }),
      k === 'poll' ? sb.rpc('poll_counts', { p_day: day }) : Promise.resolve({ data: null })
    ]);
    for (var i = 0; i < 3; i++) if (res[i].error) throw res[i].error;
    if (res[5].error) throw res[5].error;
    applyPoints(res[4]);
    if (k === 'poll') await loadPollExtras();
    await loadAuthors(k);
    var feed = res[5].data || {};
    var others = feed.items || [];
    others.forEach(rememberPerson);
    var answers = (res[0].data || []).concat(others);
    G.feedNext = feed.next || null;
    G.feedCount = others.length;
    G.pollCounts = res[6] && !res[6].error ? res[6].data : null;
    var extra = await Promise.all([loadReactions(answers), loadComments(answers)]);
    G.answers = answers;
    G.who = res[1].data || [];
    S.members = res[2].data || [];
    var creacts = await loadCommentReactions(extra[1]);
    await loadPeople([extra[0], extra[1], creacts]);
    G.reactions = extra[0];
    G.comments = extra[1];
    G.commentReactions = creacts;
    // Статистика не должна ломать главный экран: если не загрузилась, просто не показываем серию.
    S.stats = res[3].error ? [] : (res[3].data || []);
  }

  // «Показать ещё» в ленте: следующая страница по курсору.
  async function loadMoreFeed() {
    var k = S.kind, G = S.kd[k];
    if (!G.feedNext || !G.today) return;
    var r = await sb.rpc('feed_answers', { p_day: G.today.day, p_kind: k, p_limit: 20, p_cursor: G.feedNext });
    if (r.error) throw r.error;
    var items = (r.data && r.data.items) || [];
    items.forEach(rememberPerson);
    var extra = await Promise.all([loadReactions(items), loadComments(items)]);
    var creacts = await loadCommentReactions(extra[1]);
    await loadPeople([extra[0], extra[1], creacts]);
    G.answers = G.answers.concat(items);
    G.reactions = (G.reactions || []).concat(extra[0]);
    G.comments = (G.comments || []).concat(extra[1]);
    G.commentReactions = (G.commentReactions || []).concat(creacts);
    G.feedNext = (r.data && r.data.next) || null;
    G.feedCount = (G.feedCount || 0) + items.length;
  }

  // Авторы вышедших «Своих вопросов»: база отдаёт только тех, кто при отправке включил «Показывать автора».
  // Спрашиваем один раз на набор номеров (обычный + дополнительные «Выборы»); не загрузилось — просто без автора.
  async function loadAuthors(k) {
    var G = S.kd[k];
    var ids = [G.today && G.today.id].concat(k === 'poll' ? (S.pollX || []).map(function (x) { return x.poll_id; }) : [])
      .filter(function (x) { return x != null; });
    var key = ids.join(',');
    if (!ids.length || key === G.authorsFor) return;
    try {
      var r = await sb.rpc('sug_authors', { p_kind: k, p_ids: ids });
      if (r.error) throw r.error;
      var map = {};
      (r.data || []).forEach(function (x) { map[x.target_id] = x.user_id; });
      G.authors = map; G.authorsFor = key;
    } catch (e) { /* без автора тоже работает */ }
  }
  // «Автор · аватарка Имя» под вопросом; нажал на имя — мини-профиль
  function authorLine(kind, id) {
    var uid = id != null && S.kd[kind] && S.kd[kind].authors ? S.kd[kind].authors[id] : null;
    if (!uid) return null;
    var m = (S.members || []).filter(function (x) { return x.id === uid; })[0];
    if (uid === S.userId && S.profile) m = S.profile;
    if (!m) return null;
    var name = m.display_name || 'Без имени';
    return el('p', { class: 'q-author' }, [
      el('span', { class: 'q-author-l', text: 'Автор' }),
      person(uid, [avatar(name, m.color, true, m.avatar), el('span', { class: 'q-author-n', text: name })], { cls: 'q-author-who', label: 'Автор: ' + name })
    ]);
  }

  async function loadComments(answers) {
    var ids = answers.map(function (a) { return a.id; });
    if (!ids.length) return [];
    var r = await sb.from('comments').select('id, answer_id, user_id, body, created_at, edited_at, hidden_at').in('answer_id', ids).order('created_at', { ascending: true });
    if (r.error) throw r.error;
    return r.data || [];
  }

  async function loadCommentReactions(comments) {
    var ids = comments.map(function (c) { return c.id; });
    if (!ids.length) return [];
    var r = await sb.from('comment_reactions').select('comment_id, user_id, emoji').in('comment_id', ids);
    if (r.error) throw r.error;
    return r.data || [];
  }

  function myStats() {
    for (var i = 0; i < S.stats.length; i++) if (S.stats[i].user_id === S.userId) return S.stats[i];
    return null;
  }

  async function loadReactions(answers) {
    var ids = answers.map(function (a) { return a.id; });
    if (!ids.length) return [];
    var r = await sb.from('reactions').select('answer_id, user_id, emoji').in('answer_id', ids);
    if (r.error) throw r.error;
    return r.data || [];
  }

  async function loadArchive() {
    var k = S.archiveKind;
    var r = await sb.rpc(k === 'fill' ? 'past_fills' : 'past_questions', { p_limit: 30 });
    if (r.error) throw r.error;
    S.kd[k].archive = r.data || [];
  }

  async function loadStats() {
    var res = await Promise.all([sb.rpc('member_stats'), sb.rpc('my_points'), sb.rpc('member_coins')]);
    if (!res[0].error) S.stats = res[0].data || [];
    applyPoints(res[1]);
    // монеты каждого участника: user_id → баланс (для таблицы «Участники»)
    if (!res[2].error) { S.coins = {}; (res[2].data || []).forEach(function (r) { S.coins[r.user_id] = Number(r.coins); }); }
  }

  /* ----- монеты (валюта сайта) ----- */
  // Монеты начисляет база: за ответы, серию и игру; тратятся и выигрываются в казино. Здесь только показываем.
  function applyPoints(mine) {
    if (mine && !mine.error) S.points = firstRow(mine.data) || null;
    updatePointsChip();
    checkLevel();
  }

  /* ----- Опыт и уровень (всё считает база: my_xp, xp_level_seen) ----- */
  // После каждого обновления баланса — тихо узнаём опыт; новый уровень — окно «Уровень N! +X монет».
  var LV = { busy: false, at: 0, shown: 0 };
  function checkLevel(force) {
    if (S.stage !== 'app' || LV.busy || (!force && Date.now() - LV.at < 2500)) return;
    LV.busy = true; LV.at = Date.now();
    sb.rpc('my_xp').then(function (r) {
      LV.busy = false;
      if (r.error || !r.data) return;
      S.xp = r.data;
      var card = document.getElementById('xp-card');
      if (card) card.replaceWith(xpCard());
      updateXpChip();
      var n = r.data.new_levels;
      if (n && n.to > LV.shown) { LV.shown = n.to; showLevelUp(n); }
    }, function () { LV.busy = false; });
  }
  function showLevelUp(n) {
    if (document.querySelector('.lvl-sheet')) return;
    var ov = el('div', { class: 'kc-overlay pf-overlay md-overlay', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Новый уровень' });
    var sheet = el('div', { class: 'pf md-sheet lvl-sheet' });
    function close() {
      ov.remove(); if (!document.querySelector('.kc-overlay')) document.body.classList.remove('pf-lock');
      sb.rpc('xp_level_seen').then(function () { loadPoints(); });
    }
    ov.addEventListener('click', function (ev) { if (ev.target === ov) close(); });
    var coins = el('p', { class: 'lvl-coins' });
    setText(coins, '+' + fmt(n.coins) + ' 🪙');
    sheet.append.apply(sheet, [
      el('div', { class: 'lvl-badge', 'aria-hidden': 'true', text: String(n.to) }),
      el('h2', { class: 'lvl-title', text: 'Уровень ' + n.to + '!' }),
      coins,
      n.to - n.from > 1 ? el('p', { class: 'muted', text: 'За уровни ' + (n.from + 1) + '–' + n.to }) : null,
      el('div', { class: 'kc-actions' }, [el('button', { type: 'button', class: 'btn primary', text: 'Отлично', onclick: close })])
    ].filter(Boolean));
    ov.appendChild(sheet); document.body.appendChild(ov); document.body.classList.add('pf-lock');
  }
  // Профиль: уровень, шкала до следующего, опыт всего и за неделю.
  function xpCard() {
    var x = S.xp;
    if (!x) { checkLevel(true); return el('div', { class: 'card xp-card', id: 'xp-card' }, [el('p', { class: 'muted', text: 'Загружаю опыт…' })]); }
    var xp = Math.floor(Number(x.xp) || 0), lo = Number(x.floor) || 0, hi = Number(x.next) || 100;
    var have = Math.max(0, Math.floor(Number(x.xp) - lo)), need = Math.max(1, Math.round(hi - lo));
    var pct = Math.max(0, Math.min(100, have / need * 100));
    return el('div', { class: 'card xp-card', id: 'xp-card' }, [
      el('div', { class: 'xp-head' }, [el('span', { class: 'lvl-badge small', text: String(x.level) }),
        el('div', { class: 'xp-titles' }, [el('b', { text: 'Уровень ' + x.level }), el('span', { class: 'muted', text: 'Опыт: ' + xp.toLocaleString('ru-RU') + ' · за неделю ' + Math.floor(Number(x.week_xp) || 0).toLocaleString('ru-RU') })])]),
      el('div', { class: 'xp-bar', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': String(need), 'aria-valuenow': String(have), 'aria-label': 'До уровня ' + (x.level + 1) },
        [el('span', { style: 'width:' + pct.toFixed(1) + '%' })]),
      el('p', { class: 'muted xp-next', text: have.toLocaleString('ru-RU') + ' / ' + need.toLocaleString('ru-RU') + ' до уровня ' + (x.level + 1) + ' · награда ' + x.next_reward + ' монет' }),
      streakLine('xp-streak')
    ]);
  }
  // Серия дней: «🔥 Серия: K дней» (в Профиле и в окне шкалы уровня). Серия увеличивает опыт за ежедневные задания (до ×1,5).
  function streakNow() { var st = myStats(); return st ? (st.current_streak || 0) : 0; }
  function streakLine(cls) {
    var n = streakNow();
    return el('p', { class: 'streak-line ' + (cls || '') }, [FIRE + ' Серия: ' + n + ' ' + plural(n, 'день', 'дня', 'дней')]);
  }
  // Шкала опыта наверху: «Ур. N» и тонкая полоска до следующего уровня (всё из my_xp — уровень, нижний и верхний порог).
  function xpProgress(x) {
    var lo = Number(x.floor) || 0, hi = Number(x.next) || 100;
    var have = Math.max(0, Math.floor(Number(x.xp) - lo)), need = Math.max(1, Math.round(hi - lo));
    return { have: have, need: need, left: Math.max(0, need - have), pct: Math.max(0, Math.min(100, have / need * 100)) };
  }
  function xpChipKids(x) {
    var pr = xpProgress(x);
    return [el('span', { class: 'xp-chip-l', text: 'Ур. ' + x.level }),
      el('span', { class: 'xp-mini', 'aria-hidden': 'true' }, [el('span', { style: 'width:' + pr.pct.toFixed(1) + '%' })])];
  }
  function updateXpChip() {
    var c = document.getElementById('xp-chip');
    if (!c) return;
    var x = S.xp;
    c.hidden = !x;
    if (!x) return;
    var pr = xpProgress(x);
    c.replaceChildren.apply(c, xpChipKids(x));
    c.setAttribute('aria-label', 'Уровень ' + x.level + ', до уровня ' + (x.level + 1) + ' осталось ' + pr.left + ' опыта. Подробнее');
    c.setAttribute('title', 'Уровень ' + x.level + ' · ' + pr.have + ' / ' + pr.need);
  }
  // Окно по нажатию на шкалу: уровень, сколько до следующего, серия и что она даёт.
  function xpSheet() {
    var x = S.xp;
    if (!x) { checkLevel(true); return; }
    var pr = xpProgress(x);
    var ov = el('div', { class: 'kc-overlay pf-overlay md-overlay', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Уровень и серия' });
    var sheet = el('div', { class: 'pf md-sheet xp-sheet' });
    function onKey(ev) { if (ev.key === 'Escape') { ev.stopPropagation(); close(); } }
    function close() { document.removeEventListener('keydown', onKey, true); ov.remove(); if (!document.querySelector('.kc-overlay')) document.body.classList.remove('pf-lock'); }
    document.addEventListener('keydown', onKey, true);
    ov.addEventListener('click', function (ev) { if (ev.target === ov) close(); });
    sheet.append(
      el('button', { type: 'button', class: 'pf-close kc-close', 'aria-label': 'Закрыть', text: '×', onclick: close }),
      el('div', { class: 'xp-sheet-head' }, [el('span', { class: 'lvl-badge small', 'aria-hidden': 'true', text: String(x.level) }),
        el('div', { class: 'xp-titles' }, [el('b', { text: 'Уровень ' + x.level }),
          el('span', { class: 'muted', text: pr.left.toLocaleString('ru-RU') + ' ' + plural(pr.left, 'опыт', 'опыта', 'опыта') + ' до уровня ' + (x.level + 1) })])]),
      el('div', { class: 'xp-bar', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': String(pr.need), 'aria-valuenow': String(pr.have), 'aria-label': 'До уровня ' + (x.level + 1) },
        [el('span', { style: 'width:' + pr.pct.toFixed(1) + '%' })]),
      el('p', { class: 'muted xp-next', text: pr.have.toLocaleString('ru-RU') + ' / ' + pr.need.toLocaleString('ru-RU') + ' · за уровень ' + (x.level + 1) + ' — ' + x.next_reward + ' монет' }),
      streakLine('xp-sheet-streak'),
      el('p', { class: 'muted small xp-sheet-note', text: 'Серия увеличивает опыт за ежедневные задания — до ×1,5.' }),
      el('div', { class: 'kc-actions' }, [el('button', { type: 'button', class: 'btn', text: 'Профиль', onclick: function () { close(); go('profile'); } })]));
    ov.appendChild(sheet); document.body.appendChild(ov); document.body.classList.add('pf-lock');
  }
  async function loadPoints() {
    applyPoints(await sb.rpc('my_points'));
  }
  function balance() { return S.points ? Number(S.points.balance) || 0 : 0; }
  // Казино сообщает новый баланс сразу после ставки.
  function setBalance(v) {
    if (typeof v !== 'number') return;
    if (!S.points) S.points = { balance: 0, today: 0, game_today: 0 };
    S.points.balance = v;
    updatePointsChip();
  }
  // Монеты до сотых: 1 234,56 (лишние нули не показываем).
  function fmt(n) { return (Math.round(Number(n || 0) * 100) / 100).toLocaleString('ru-RU', { minimumFractionDigits: 0, maximumFractionDigits: 2 }); }
  // В шапке — целые монеты; сотые видны только когда осталось меньше 10.
  function fmtHead(n) {
    n = Number(n || 0);
    if (n < 10) return n.toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return Math.floor(n).toLocaleString('ru-RU');
  }
  function updatePointsChip() {
    var c = document.getElementById('points-chip');
    if (!c) return;
    c.hidden = !S.points;
    setText(c, '🪙 ' + fmtHead(balance()));
    c.setAttribute('title', 'Монеты: ' + fmt(balance()));
  }
  function pointsWord(n) { return plural(n, 'монета', 'монеты', 'монет'); }
  // Сколько прибавилось с прошлого баланса — до сотых (без хвостов вида 29,999999 от вычитания дробных чисел в браузере).
  function gainSince(before) { return Math.round((balance() - before) * 100) / 100; }
  // В самом уведомлении — целое число (решение автора 01.12): «+30 монет». Баланс и расчёты не трогаем.
  function gainToast(n) { var r = Math.round(n); if (r > 0) toast('+' + r + ' ' + pointsWord(r) + ' 🪙'); }

  function startPolling() {
    if (!S.timer) S.timer = setInterval(refreshQuietly, POLL_MS);
    startLive();
  }
  function stopPolling() {
    if (S.timer) { clearInterval(S.timer); S.timer = null; }
    stopLive();
  }

  // Мгновенные обновления: база сама сообщает, что появился ответ, реакция или комментарий.
  // Сообщения приходят только о тех записях, которые этому человеку можно видеть.
  var bumpTimer = null;
  function bump() {
    clearTimeout(bumpTimer);
    bumpTimer = setTimeout(refreshQuietly, 400);
  }
  function startLive() {
    if (S.channel || !sb || typeof sb.channel !== 'function') return;
    try {
      S.channel = sb.channel('live-' + S.userId)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'answers' }, bump)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'reactions' }, bump)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'comments' }, bump)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'comment_reactions' }, bump)
        .subscribe();
    } catch (e) {
      S.channel = null; /* остаётся опрос раз в минуту */
    }
  }
  function stopLive() {
    if (!S.channel) return;
    try { sb.removeChannel(S.channel); } catch (e) { /* уже закрыт */ }
    S.channel = null;
  }

  // Раньше наверху была серия дней; теперь там шкала опыта, а серия — в её окне и в Профиле (строка в карточке уровня).
  function updateStreakChip() {
    updateXpChip();
    var line = document.querySelector('.xp-card .xp-streak');
    if (line) line.replaceWith(streakLine('xp-streak'));
  }

  // Тихое обновление: подтягивает новые ответы и смену дня, не трогая поле, в котором человек печатает.
  async function refreshQuietly() {
    if (S.stage !== 'app' || document.hidden) return;
    if (!isDayView(S.view)) return;
    if (S.refreshing) { S.pending = true; return; }
    S.refreshing = true;
    try {
      if (!S.today) return;
      var prevDay = S.today.day;
      var hadMine = !!myAnswer();
      var r = await sb.rpc(GAME_RPC[S.kind]);
      if (r.error) throw r.error;
      var row = firstRow(r.data);
      if (row && row.q_day !== prevDay) {
        S.today = mapQ(row); S.editing = false; S.draft = '';
        await loadDay();
        render();
        return;
      }
      await loadDay();
      updateStreakChip();
      var ps = document.getElementById('poll-sect');
      if (ps && !S.pollBusy) fillPoll(ps);
      var f = document.getElementById('friends');
      if (f) { if (busy(f)) S.stale = true; else keepFocus(f, function () { fillFriends(f); }); }
      // Свой ответ перерисовываем, только если его не редактируют и не пишут к нему комментарий.
      var a = document.getElementById('answer-sect');
      if (a && myAnswer() && !S.editing) { if (busy(a)) S.stale = true; else keepFocus(a, function () { fillAnswer(a); }); }
      else if (a && !hadMine && myAnswer()) fillAnswer(a);
      if (S.thread) S.thread.redraw();
    } catch (e) {
      /* тихо: следующая попытка при новом событии или через минуту */
    } finally {
      S.refreshing = false;
      if (S.pending) { S.pending = false; bump(); }
    }
  }

  /* ---------- экраны ---------- */

  function shell(children) { return el('div', { class: 'wrap' }, children); }

  function screenLoading() {
    return shell([el('div', { class: 'card narrow' }, [el('p', { class: 'muted', text: 'Загружаю…' })])]);
  }

  function screenFatal() {
    var d = describeError(S.fatal);
    return shell([el('div', { class: 'card narrow' }, [
      el('h1', { text: 'Не получилось загрузить' }),
      el('p', { class: 'lead', text: d.text }),
      d.raw && d.raw !== d.text ? el('p', { class: 'msg' }, [el('small', { text: d.raw })]) : null,
      el('div', { class: 'row' }, [
        el('button', { type: 'button', class: 'btn primary', text: 'Повторить', onclick: function () { boot(); } }),
        S.session ? el('button', { type: 'button', class: 'link quiet', text: 'Выйти', onclick: signOut }) : null
      ])
    ])]);
  }

  /* ----- вход, регистрация, почта, новый пароль ----- */

  // Капча Cloudflare Turnstile. Без TURNSTILE_SITE_KEY в config.js — капчи нет (box.node = null, токен пустой).
  var tsLoading = null;
  function loadTurnstile() {
    if (window.turnstile) return Promise.resolve();
    if (!tsLoading) tsLoading = new Promise(function (ok, bad) {
      var s = document.createElement('script');
      s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      s.async = true;
      s.onload = function () { ok(); };
      s.onerror = function () { tsLoading = null; bad(new Error('captcha_load')); };
      document.head.appendChild(s);
    });
    return tsLoading;
  }
  function captchaBox() {
    var key = CFG.TURNSTILE_SITE_KEY;
    if (!key) return { node: null, get: function () { return Promise.resolve(undefined); }, reset: function () {} };
    var box = el('div', { class: 'captcha' });
    var st = { id: null, token: null, wait: [], failed: false };
    function done(t) { st.token = t; var w = st.wait; st.wait = []; w.forEach(function (f) { f(t); }); }
    loadTurnstile().then(function () {
      if (!box.isConnected) return;
      st.id = window.turnstile.render(box, {
        sitekey: key, language: 'ru', theme: 'dark',
        callback: done,
        'expired-callback': function () { st.token = null; },
        // Виджет не смог проверить (нет сети, адрес сайта не добавлен в Cloudflare): не держим кнопку —
        // отправляем без токена; если Supabase требует капчу, он сам ответит понятной ошибкой.
        'error-callback': function () { st.token = null; st.failed = true; done(undefined); return true; }
      });
    }).catch(function () {
      st.failed = true; done(undefined);
      setText(box, 'Не загрузилась проверка «я не робот». Проверь интернет и обнови страницу.');
      box.classList.add('msg', 'err');
    });
    return {
      node: box,
      get: function () {
        if (st.token) return Promise.resolve(st.token);
        if (st.failed) return Promise.resolve(undefined);
        return new Promise(function (ok, bad) {
          st.wait.push(ok);
          setTimeout(function () { bad(new Error('captcha_wait')); }, 20000);
        });
      },
      reset: function () { st.token = null; st.failed = false; if (st.id !== null && window.turnstile) { try { window.turnstile.reset(st.id); } catch (e) { /* ничего */ } } }
    };
  }

  // «Отправить ещё раз» — не чаще раза в минуту (сервер тоже не даст чаще). Помним и после перезагрузки.
  var RESEND_MS = 60000;
  function resendLeft(email) {
    try {
      var v = JSON.parse(localStorage.getItem('resend-at') || 'null');
      if (v && v.email === email) return Math.max(0, v.at + RESEND_MS - Date.now());
    } catch (e) { /* ничего */ }
    return 0;
  }
  function resendMark(email) { try { localStorage.setItem('resend-at', JSON.stringify({ email: email, at: Date.now() })); } catch (e) { /* ничего */ } }

  async function sendAuthMail(kind, email, captchaToken) {
    var r = kind === 'reset'
      ? await sb.auth.resetPasswordForEmail(email, { redirectTo: authLink('reset'), captchaToken: captchaToken })
      : await sb.auth.resend({ type: 'signup', email: email, options: { emailRedirectTo: authLink('signup'), captchaToken: captchaToken } });
    if (r.error) throw r.error;
    resendMark(email);
  }

  function legalLinks() {
    return el('p', { class: 'legal-links muted' }, [
      el('a', { href: 'rules.html', target: '_blank', rel: 'noopener', text: 'Правила' }),
      document.createTextNode(' · '),
      el('a', { href: 'privacy.html', target: '_blank', rel: 'noopener', text: 'Политика приватности' })
    ]);
  }

  function emailField() {
    var email = el('input', { type: 'email', id: 'email', autocomplete: 'email', inputmode: 'email', autocapitalize: 'off', spellcheck: 'false', required: true });
    email.value = S.email;
    email.addEventListener('input', function () { S.email = email.value; });
    return email;
  }

  // Регистрация без ссылки: только по приглашению. Вход для тех, у кого уже есть аккаунт, — как раньше.
  function screenNeedInvite() {
    return shell([el('div', { class: 'card narrow stack' }, [
      el('h1', { text: APP }),
      el('div', { class: 'segment', role: 'group', 'aria-label': 'Вход или регистрация' }, [
        el('button', { type: 'button', text: 'Вход', 'aria-pressed': 'false', onclick: function () { S.authMode = 'login'; render(); } }),
        el('button', { type: 'button', text: 'Регистрация', 'aria-pressed': 'true' })
      ]),
      el('h2', { class: 'need-inv-title', text: 'Нужно приглашение от участника' }),
      el('p', { text: 'Зарегистрироваться можно только по личной ссылке. Попроси друга, который уже здесь: «Друзья» → «Пригласить друга» — и открой ссылку из сообщения.' }),
      el('p', { class: 'muted', text: 'Уже есть аккаунт? Нажми «Вход».' }),
      el('button', { type: 'button', class: 'link quiet', text: 'У меня есть общий код', onclick: function () { S.codeSignup = true; render(); } }),
      legalLinks()
    ])]);
  }

  function goCheck(kind, email) { S.check = { kind: kind, email: email }; S.authMode = 'check'; render(); }

  function screenAuth() {
    var m = S.authMode;
    if (m === 'check') return screenCheckMail();
    if (m === 'link-error') return screenLinkError();
    if (m === 'newpass') return screenNewPassword();
    if (m === 'forgot') return screenForgot();
    var isReg = m === 'register';
    var pend = pendingInvite();
    var hasInv = !!(pend.invite || pend.company);
    if (isReg && !hasInv && !S.codeSignup) return screenNeedInvite();
    var email = emailField();
    var pass = el('input', { type: 'password', id: 'password', autocomplete: isReg ? 'new-password' : 'current-password', required: true, minlength: isReg ? 8 : null });
    var agree = isReg ? el('input', { type: 'checkbox', id: 'agree', required: true }) : null;
    var cap = captchaBox();
    var msg = el('p', { class: 'msg', role: 'status' });
    var btn = el('button', { type: 'submit', class: 'btn primary', text: isReg ? 'Зарегистрироваться' : 'Войти' });
    var extra = el('div');
    if (S.authNotice) showMsg(msg, 'ok', S.authNotice);

    function mode(mm) { return function () { S.authNotice = null; S.authMode = mm; render(); }; }

    var form = el('form', {
      class: 'card narrow',
      onsubmit: async function (ev) {
        ev.preventDefault();
        var em = email.value.trim();
        S.email = em;
        S.authNotice = null;
        extra.replaceChildren();
        if (isReg && !agree.checked) { showMsg(msg, 'err', 'Отметь галочку: тебе 16+ и ты принимаешь правила.'); return; }
        btn.disabled = true;
        showMsg(msg, '', isReg ? 'Создаю аккаунт…' : 'Вхожу…');
        try {
          var token = await cap.get();
          var r = isReg
            ? await sb.auth.signUp({ email: em, password: pass.value, options: {
                emailRedirectTo: authLink('signup'), captchaToken: token,
                data: Object.assign({ age_16: true, terms_version: TERMS_VERSION, terms_at: new Date().toISOString() },
                  pend.invite ? { invite: pend.invite } : pend.company ? { company: pend.company } : {}) } })
            : await sb.auth.signInWithPassword({ email: em, password: pass.value, options: { captchaToken: token } });
          if (r.error) throw r.error;
          if (!r.data.session) {
            // Подтверждение почты включено: письмо ушло, ждём, пока человек откроет ссылку.
            resendMark(em);
            goCheck('signup', em);
            return;
          }
          if (S.userId !== r.data.session.user.id) {
            S.session = r.data.session; S.userId = r.data.session.user.id;
            await loadUserData();
          }
        } catch (e) {
          cap.reset();
          showError(msg, e);
          btn.disabled = false;
          var raw = String((e && e.message) || '').toLowerCase();
          if (raw.indexOf('email not confirmed') >= 0) {
            extra.appendChild(el('button', { type: 'button', class: 'btn', text: 'Отправить письмо ещё раз', onclick: function () { goCheck('signup', em); } }));
          }
        }
      }
    }, [
      el('h1', { text: APP }),
      el('p', { class: 'lead', text: 'Один вопрос в день для своих. Ответь сам, и увидишь, что ответили друзья.' }),
      el('div', { class: 'segment', role: 'group', 'aria-label': 'Вход или регистрация' }, [
        el('button', { type: 'button', text: 'Вход', 'aria-pressed': String(!isReg), onclick: mode('login') }),
        el('button', { type: 'button', text: 'Регистрация', 'aria-pressed': String(isReg), onclick: mode('register') })
      ]),
      el('div', { class: 'field' }, [el('label', { for: 'email', text: 'Почта' }), email]),
      el('div', { class: 'field' }, [
        el('label', { for: 'password', text: isReg ? 'Пароль (от 8 символов)' : 'Пароль' }),
        pass
      ]),
      isReg ? el('label', { class: 'check-row', for: 'agree' }, [
        agree,
        el('span', {}, [
          document.createTextNode('Мне 16+ и я принимаю '),
          el('a', { href: 'rules.html', target: '_blank', rel: 'noopener', text: 'правила' }),
          document.createTextNode(' и '),
          el('a', { href: 'privacy.html', target: '_blank', rel: 'noopener', text: 'политику приватности' })
        ])
      ]) : null,
      cap.node,
      el('div', { class: 'row' }, [
        btn,
        isReg ? null : el('button', { type: 'button', class: 'link quiet', text: 'Забыли пароль?', onclick: mode('forgot') })
      ]),
      msg,
      extra,
      isReg ? el('p', { class: 'muted', text: hasInv
        ? 'Тебя пригласили. После регистрации придёт письмо — подтверди почту (можно и на другом устройстве), и ты сразу окажешься у друга.'
        : 'После регистрации придёт письмо для подтверждения почты, потом понадобится общий код.' }) : null,
      legalLinks()
    ]);
    return shell([form]);
  }

  function screenForgot() {
    var email = emailField();
    var cap = captchaBox();
    var msg = el('p', { class: 'msg', role: 'status' });
    var btn = el('button', { type: 'submit', class: 'btn primary', text: 'Прислать ссылку' });
    var form = el('form', {
      class: 'card narrow',
      onsubmit: async function (ev) {
        ev.preventDefault();
        var em = email.value.trim();
        S.email = em;
        var left = resendLeft(em);
        if (left) { showMsg(msg, 'err', 'Письмо уже ушло. Новое можно через ' + Math.ceil(left / 1000) + ' с.'); return; }
        btn.disabled = true;
        showMsg(msg, '', 'Отправляю…');
        try {
          await sendAuthMail('reset', em, await cap.get());
          goCheck('reset', em);
        } catch (e) {
          cap.reset();
          showError(msg, e);
          btn.disabled = false;
        }
      }
    }, [
      el('h1', { text: 'Новый пароль' }),
      el('p', { class: 'lead', text: 'Напиши почту, с которой регистрировался. Пришлём ссылку — по ней придумаешь новый пароль.' }),
      el('div', { class: 'field' }, [el('label', { for: 'email', text: 'Почта' }), email]),
      cap.node,
      el('div', { class: 'row' }, [
        btn,
        el('button', { type: 'button', class: 'link quiet', text: 'Ко входу', onclick: function () { S.authMode = 'login'; render(); } })
      ]),
      msg,
      legalLinks()
    ]);
    return shell([form]);
  }

  function screenCheckMail() {
    var c = S.check || { kind: 'signup', email: S.email };
    var cap = captchaBox();
    var msg = el('p', { class: 'msg', role: 'status' });
    var btn = el('button', { type: 'button', class: 'btn' });
    var timer = null;
    function tick() {
      if (!btn.isConnected && timer) { clearInterval(timer); timer = null; return; }
      var left = resendLeft(c.email);
      if (left > 0) {
        var s = Math.ceil(left / 1000);
        btn.disabled = true;
        setText(btn, 'Отправить ещё раз · ' + Math.floor(s / 60) + ':' + ('0' + (s % 60)).slice(-2));
      } else {
        btn.disabled = false;
        setText(btn, 'Отправить ещё раз');
        if (timer) { clearInterval(timer); timer = null; }
      }
    }
    function startTimer() { tick(); if (!timer) timer = setInterval(tick, 500); }
    btn.onclick = async function () {
      if (resendLeft(c.email)) return;
      btn.disabled = true;
      showMsg(msg, '', 'Отправляю…');
      try {
        await sendAuthMail(c.kind, c.email, await cap.get());
        cap.reset();
        showMsg(msg, 'ok', 'Отправили ещё раз. Проверь почту и папку «Спам».');
      } catch (e) {
        cap.reset();
        showError(msg, e);
      }
      startTimer();
    };
    setTimeout(startTimer, 0);
    var isReset = c.kind === 'reset';
    return shell([el('div', { class: 'card narrow' }, [
      el('h1', { text: 'Проверь почту' }),
      el('p', { class: 'lead' }, [
        document.createTextNode(isReset ? 'Если такой аккаунт есть, мы отправили ссылку на ' : 'Мы отправили письмо на '),
        el('b', { text: c.email }),
        document.createTextNode(isReset ? '. Открой её и придумай новый пароль.' : '. Открой ссылку из письма — и сразу попадёшь в игру.')
      ]),
      el('p', { class: 'muted', text: 'Письма нет? Подожди минуту и загляни в папку «Спам» или «Промоакции».' }),
      cap.node,
      el('div', { class: 'row' }, [
        btn,
        el('button', { type: 'button', class: 'link quiet', text: isReset ? 'Ко входу' : 'Изменить почту', onclick: function () { S.authMode = isReset ? 'login' : 'register'; render(); } })
      ]),
      msg
    ])]);
  }

  function screenLinkError() {
    var kind = S.linkKind === 'reset' ? 'reset' : 'signup';
    var email = emailField();
    var cap = captchaBox();
    var msg = el('p', { class: 'msg', role: 'status' });
    var btn = el('button', { type: 'submit', class: 'btn primary', text: 'Выслать новую ссылку' });
    var form = el('form', {
      class: 'card narrow',
      onsubmit: async function (ev) {
        ev.preventDefault();
        var em = email.value.trim();
        S.email = em;
        var left = resendLeft(em);
        if (left) { showMsg(msg, 'err', 'Письмо уже ушло. Новое можно через ' + Math.ceil(left / 1000) + ' с.'); return; }
        btn.disabled = true;
        showMsg(msg, '', 'Отправляю…');
        try {
          await sendAuthMail(kind, em, await cap.get());
          goCheck(kind, em);
        } catch (e) {
          cap.reset();
          showError(msg, e);
          btn.disabled = false;
        }
      }
    }, [
      el('h1', { text: 'Ссылка устарела' }),
      el('p', { class: 'lead', text: 'Эта ссылка уже использована или прошло слишком много времени. Напиши почту — пришлём новую.' }),
      kind === 'signup' ? el('p', { class: 'muted', text: 'Если почта уже подтверждена, просто войди.' }) : null,
      el('div', { class: 'field' }, [el('label', { for: 'email', text: 'Почта' }), email]),
      cap.node,
      el('div', { class: 'row' }, [
        btn,
        el('button', { type: 'button', class: 'link quiet', text: 'Ко входу', onclick: function () { S.authMode = 'login'; render(); } })
      ]),
      msg
    ]);
    return shell([form]);
  }

  function screenNewPassword() {
    var p1 = el('input', { type: 'password', id: 'np1', autocomplete: 'new-password', required: true, minlength: 8 });
    var p2 = el('input', { type: 'password', id: 'np2', autocomplete: 'new-password', required: true, minlength: 8 });
    var msg = el('p', { class: 'msg', role: 'status' });
    var btn = el('button', { type: 'submit', class: 'btn primary', text: 'Сохранить пароль' });
    var form = el('form', {
      class: 'card narrow',
      onsubmit: async function (ev) {
        ev.preventDefault();
        if (p1.value.length < 8) { showMsg(msg, 'err', 'Нужно хотя бы 8 символов.'); return; }
        if (p1.value !== p2.value) { showMsg(msg, 'err', 'Пароли не совпадают.'); return; }
        btn.disabled = true;
        showMsg(msg, '', 'Сохраняю…');
        try {
          var r = await sb.auth.updateUser({ password: p1.value });
          if (r.error) throw r.error;
          S.recovery = false;
          S.authMode = 'login';
          await loadUserData();
          toast('Пароль изменён');
        } catch (e) {
          showError(msg, e);
          btn.disabled = false;
        }
      }
    }, [
      el('h1', { text: 'Придумай новый пароль' }),
      el('p', { class: 'lead', text: 'Дальше входи с этим паролем.' }),
      el('div', { class: 'field' }, [el('label', { for: 'np1', text: 'Новый пароль (от 8 символов)' }), p1]),
      el('div', { class: 'field' }, [el('label', { for: 'np2', text: 'Ещё раз' }), p2]),
      el('div', { class: 'row' }, [
        btn,
        el('button', { type: 'button', class: 'link quiet', text: 'Выйти', onclick: function () { S.recovery = false; signOut(); } })
      ]),
      msg
    ]);
    return shell([form]);
  }

  // onAny() — если передан, в конце есть радужный круг «Любой цвет»: по нажатию открывается своя палитра сайта.
  function swatchPicker(current, onPick, onAny) {
    var box = el('div', { class: 'swatches', role: 'radiogroup', 'aria-label': 'Цвет' });
    function mark(k) { Array.prototype.forEach.call(box.children, function (x, j) { x.setAttribute('aria-checked', String(j === k)); }); }
    PALETTE.forEach(function (c, i) {
      var b = el('button', {
        type: 'button', class: 'swatch', role: 'radio', 'aria-label': PALETTE_NAMES[i],
        'aria-checked': String(c.toLowerCase() === current.toLowerCase()),
        onclick: function () { onPick(c); mark(i); }
      });
      b.style.setProperty('--c', c);
      box.appendChild(b);
    });
    if (onAny) {
      var custom = PALETTE.map(function (c) { return c.toLowerCase(); }).indexOf(current.toLowerCase()) < 0;
      var any = el('button', { type: 'button', class: 'swatch any' + (custom ? ' set' : ''), role: 'radio', 'aria-checked': String(custom), 'aria-label': 'Любой цвет', onclick: function () { onAny(); } });
      if (custom) any.style.setProperty('--c', current);
      box.appendChild(any);
    }
    return box;
  }

  /* ----- своя палитра: любой оттенок, в стиле сайта ----- */
  function hexToHsv(hex) {
    var c = safeColor(hex), r = parseInt(c.slice(1, 3), 16) / 255, g = parseInt(c.slice(3, 5), 16) / 255, b = parseInt(c.slice(5, 7), 16) / 255;
    var max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min, h = 0;
    if (d) h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return { h: (h * 60 + 360) % 360, s: max ? d / max : 0, v: max };
  }
  function hsvToHex(h, s, v) {
    function f(n) { var k = (n + h / 60) % 6; return v - v * s * Math.max(0, Math.min(k, 4 - k, 1)); }
    return '#' + [f(5), f(3), f(1)].map(function (x) { return ('0' + Math.round(x * 255).toString(16)).slice(-2); }).join('').toUpperCase();
  }
  // Квадрат «насыщенность × яркость» и полоска оттенка. onChange(hex) — пока двигаешь, onDone(hex) — «Готово».
  function colorMixer(current, onChange, onDone) {
    var hsv = hexToHsv(current);
    var area = el('div', { class: 'mix-area', role: 'slider', 'aria-label': 'Насыщенность и яркость', tabindex: '0' });
    var thumb = el('span', { class: 'mix-thumb' });
    area.appendChild(thumb);
    var hue = el('input', { type: 'range', class: 'mix-hue', min: 0, max: 359, step: 1, value: String(Math.round(hsv.h)), 'aria-label': 'Оттенок' });
    var dot = el('span', { class: 'mix-dot' });
    var code = el('span', { class: 'mix-code' });
    function hex() { return hsvToHex(hsv.h, hsv.s, hsv.v); }
    function show(fire) {
      area.style.setProperty('--h', String(hsv.h));
      thumb.style.left = (hsv.s * 100) + '%';
      thumb.style.top = ((1 - hsv.v) * 100) + '%';
      var c = hex();
      thumb.style.background = c; dot.style.background = c; code.textContent = c;
      if (fire) onChange(c);
    }
    function pick(ev) {
      var r = area.getBoundingClientRect();
      hsv.s = Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width));
      hsv.v = 1 - Math.min(1, Math.max(0, (ev.clientY - r.top) / r.height));
      show(true);
    }
    area.addEventListener('pointerdown', function (ev) { ev.preventDefault(); try { area.setPointerCapture(ev.pointerId); } catch (e) { /* ничего */ } pick(ev); });
    area.addEventListener('pointermove', function (ev) { if (ev.buttons || ev.pointerType === 'touch') { if (area.hasPointerCapture && area.hasPointerCapture(ev.pointerId)) pick(ev); } });
    area.addEventListener('keydown', function (ev) {
      var d = { ArrowLeft: [-0.05, 0], ArrowRight: [0.05, 0], ArrowUp: [0, 0.05], ArrowDown: [0, -0.05] }[ev.key];
      if (!d) return;
      ev.preventDefault();
      hsv.s = Math.min(1, Math.max(0, hsv.s + d[0])); hsv.v = Math.min(1, Math.max(0, hsv.v + d[1])); show(true);
    });
    hue.addEventListener('input', function () { hsv.h = Number(hue.value); show(true); });
    show(false);
    return el('div', { class: 'mix' }, [
      area, hue,
      el('div', { class: 'mix-row' }, [dot, code, el('button', { type: 'button', class: 'btn primary mix-ok', text: 'Готово', onclick: function () { onDone(hex()); } })])
    ]);
  }

  function screenJoin() {
    var color = PALETTE[0];
    var zodiac = null;
    var pend = pendingInvite();
    var info = S.joinInfo;
    if (!info) {
      sb.rpc('invite_signup_info', { p_invite: pend.invite, p_company: pend.company }).then(function (r) {
        S.joinInfo = r.error ? { failed: true } : (r.data || {}); if (S.stage === 'join') render();
      });
      return shell([el('div', { class: 'card narrow' }, [el('p', { class: 'muted', text: 'Проверяю приглашение…' })])]);
    }
    var name = el('input', { type: 'text', id: 'name', maxlength: 40, autocomplete: 'nickname', autocapitalize: 'words', required: true });
    var code = el('input', { type: 'text', id: 'code', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' });
    var showCode = !info.has_invite;
    var msg = el('p', { class: 'msg', role: 'status' });
    var btn = el('button', { type: 'submit', class: 'btn primary', text: 'Готово' });
    var lead = info.has_invite
      ? (info.via === 'company' ? 'Приглашение в компанию «' + (info.company_name || '') + '»' + (info.inviter_name ? ' от ' + info.inviter_name : '') + '. Осталось выбрать имя.'
         : 'Приглашение от ' + (info.inviter_name || 'участника') + '. Осталось выбрать имя — и вы сразу станете друзьями (заявка уйдёт сама).')
      : info.had_code ? 'Приглашение не работает: ссылку поменяли или она с ошибкой. Попроси у друга новую ссылку и открой её здесь.'
      : 'Нужно приглашение от участника: попроси у друга личную ссылку и открой её. Если у тебя есть общий код — введи его ниже.';
    var form = el('form', {
      class: 'card narrow',
      onsubmit: async function (ev) {
        ev.preventDefault();
        if (!zodiac) { showMsg(msg, 'err', 'Выбери свой знак зодиака.'); return; }
        btn.disabled = true;
        showMsg(msg, '', 'Создаю профиль…');
        try {
          var r = await sb.rpc('join_site', { p_name: name.value, p_color: color, p_zodiac: zodiac, p_invite: pend.invite, p_company: pend.company, p_code: code.value || null });
          if (r.error) throw r.error;
          var res = r.data || {};
          try {
            localStorage.removeItem('pending-invite');
            if (res.company_code) localStorage.setItem('pending-company', res.company_code); else localStorage.removeItem('pending-company');
          } catch (e) { /* ничего */ }
          S.joinInfo = null;
          await loadUserData();
          if (res.via === 'link' && res.inviter_name) toast('Заявка в друзья отправлена: ' + res.inviter_name);
        } catch (e) {
          showError(msg, e);
          btn.disabled = false;
        }
      }
    }, [
      el('h1', { text: 'Почти готово' }),
      el('p', { class: info.has_invite ? 'lead' : 'lead need-inv', text: lead }),
      el('div', { class: 'field' }, [el('label', { for: 'name', text: 'Имя' }), name]),
      el('div', { class: 'field' }, [el('span', { class: 'lbl', text: 'Цвет' }), swatchPicker(color, function (c) { color = c; })]),
      el('div', { class: 'field' }, [el('span', { class: 'lbl', text: 'Знак зодиака' }), zodiacPicker(null, function (zz) { zodiac = zz; })]),
      showCode ? el('div', { class: 'field' }, [el('label', { for: 'code', text: 'Общий код (если есть)' }), code]) : null,
      el('div', { class: 'row' }, [
        btn,
        el('button', { type: 'button', class: 'link quiet', text: 'Выйти', onclick: signOut })
      ]),
      msg
    ]);
    return shell([form]);
  }

  /* ----- основной экран ----- */

  var TITLES = { friends: 'Друзья', mod: 'Модерация', today: 'Вопрос дня', fill: 'Слово дня', poll: 'Выбор дня', horo: 'Гороскоп дня', game: 'Сектор', casino: 'Казино', cards: 'Коллекция', archive: 'Архив', suggest: 'Свой вопрос', admin: 'Админ', profile: 'Профиль' };
  // «Коллекция» — в центре: самое заметное место. Гороскоп живёт в переключателе вкладки «Вопрос».
  // Казино живёт внутри «Игр» (режим игры), на его месте — «Друзья».
  var TABS = [['today', 'Вопрос'], ['game', 'Игры'], ['cards', 'Коллекция'], ['friends', 'Друзья'], ['profile', 'Профиль']];
  // «Вопрос», «Слово», «Выбор» и «Гороскоп» живут на одной вкладке: внутри переключатель.
  function navKey(view) { return view === 'fill' || view === 'poll' || view === 'horo' ? 'today' : view === 'mod' || view === 'admin' ? 'profile' : view; }
  function navTarget(key) { return key === 'today' ? (S.lastDay || 'today') : key; }
  function titleFor(view) {
    if (view === 'archive') return S.archiveKind === 'fill' ? 'Прошлые фразы' : 'Прошлые вопросы';
    if (view === 'game' && S.gameMode === 'domino') return 'Домино';
    if (view === 'game' && S.gameMode === 'shpion') return 'Шпион';
    if (view === 'game' && S.gameMode === 'mafia') return 'Мафия';
    if (view === 'game' && S.gameMode === 'one_card') return 'Одна карта';
    if (view === 'game' && S.gameMode === 'casino') return 'Казино';
    if (view === 'game' && S.gameMode === 'zigzag') return 'Зигзаг';
    if (view === 'game' && S.gameMode === 'durak') return 'Дурак';
    if (view === 'game' && S.gameMode === 'poker') return 'Покер';
    if (view === 'game' && S.gameMode === 'bluff') return 'Верю — не верю';
    return TITLES[view] || APP;
  }

  function header() {
    var tabs = TABS;
    // Шкала опыта и уровня (вместо серии дней); нажатие — окно «Уровень N», сколько до следующего, серия.
    var chip = el('button', { type: 'button', id: 'xp-chip', class: 'streak-chip xp-chip', onclick: xpSheet }, S.xp ? xpChipKids(S.xp) : []);
    chip.hidden = !S.xp;
    if (S.xp) {
      var pr0 = xpProgress(S.xp);
      chip.setAttribute('aria-label', 'Уровень ' + S.xp.level + ', до уровня ' + (S.xp.level + 1) + ' осталось ' + pr0.left + ' опыта. Подробнее');
      chip.setAttribute('title', 'Уровень ' + S.xp.level + ' · ' + pr0.have + ' / ' + pr0.need);
    } else checkLevel(true);
    var pchip = el('button', {
      type: 'button', id: 'points-chip', class: 'streak-chip points-chip',
      title: 'Монеты: ' + fmt(balance()), text: '🪙 ' + fmtHead(balance()), onclick: function () { go('profile'); }
    });
    pchip.hidden = !S.points;
    return el('header', { class: 'sect' }, [
      el('div', { class: 'top' }, [
        el('h1', { class: 'brand', text: titleFor(S.view) }),
        el('span', { class: 'me' }, [
          pchip,
          chip,
          el('span', { class: 'name', text: S.profile.display_name }),
          avTag(avatar(S.profile.display_name, S.profile.color, false, S.profile.avatar), S.userId)
        ])
      ]),
      el('nav', { class: 'tabs', 'aria-label': 'Разделы' }, tabs.map(function (t) {
        return el('button', {
          type: 'button', class: 'tab', text: t[1], 'aria-current': navKey(S.view) === t[0] ? 'page' : null,
          onclick: function () { switchTab(navTarget(t[0])); }
        });
      }))
    ]);
  }

  async function go(view) {
    closeMenus();
    if (view === 'mod') { S.admTab = 'reports'; view = 'admin'; }   // «Модерация» теперь — раздел «Жалобы» в «Админ»
    // старые ссылки на «Казино» — теперь это режим во вкладке «Игры»
    if (view === 'casino') { S.gameMode = casinoOn() ? 'casino' : 'sector'; try { localStorage.setItem('game-mode', S.gameMode); } catch (e) { /* ничего */ } view = 'game'; }
    if (view !== 'profile' && S.profileOpen) closeSetPop(); // ушёл из профиля — окошко выбора закрывается
    S.view = view;
    if (isDayView(view)) {
      S.kind = kindOf(view);
      S.lastDay = view;
      S.editing = false;
      if (!S.today) {
        render();
        try { await loadToday(); } catch (e) { S.stage = 'fatal'; S.fatal = e; render(); return; }
        if (S.view !== view) return;
      }
    }
    if (view === 'horo') S.lastDay = 'horo';
    if (view === 'archive') {
      S.kind = S.archiveKind;
      if (!S.archive) {
        render();
        try { await loadArchive(); } catch (e) { S.kd[S.archiveKind].archive = []; }
        if (S.view !== view) return;
      }
    }
    if (view === 'admin') {
      render();
      try { await loadSuggest(); S.sug.err = null; } catch (e) { S.sug.err = e; }
      if (S.view !== view) return;
      if (S.sug.pickPending) {   // пришли из уведомления «Новое предложение» — сразу вид, где оно ждёт
        S.sug.pickPending = false;
        var pa = S.sug.pending || [];
        if (pa.length && !pa.some(function (x) { return x.s_kind === S.sug.admKind; })) S.sug.admKind = pa[0].s_kind;
      }
    }
    if (view === 'suggest') {
      render();
      try { await loadSuggest(); S.sug.err = null; } catch (e) { S.sug.err = e; }
      if (S.view !== view) return;
      // пришли из уведомления «Новое предложение» — сразу показываем вид, где оно ждёт
      if (S.sug.pickPending) {
        S.sug.pickPending = false;
        var pend = S.sug.pending || [];
        if (pend.length && !pend.some(function (x) { return x.s_kind === S.sug.kind; })) S.sug.kind = pend[0].s_kind;
      }
    }
    if (view === 'profile') {
      render();
      await loadStats();
      if (S.view !== view) return;
    }
    if (view === 'game') {
      render();
      if (S.gameMode === 'casino' && !casinoOn()) S.gameMode = 'sector';
      if ((S.gameMode === 'shpion' || S.gameMode === 'mafia' || S.gameMode === 'one_card') && !boardOn(S.gameMode)) S.gameMode = 'domino';
      if (S.gameMode === 'domino') { if (window.Domino) window.Domino.enter(); }
      else if (S.gameMode === 'shpion') { if (window.Shpion) window.Shpion.enter(); }
      else if (S.gameMode === 'mafia') { if (window.Mafia) window.Mafia.enter(); }
      else if (S.gameMode === 'one_card') { if (window.OneCard) window.OneCard.enter(); }
      else if (S.gameMode === 'sector') { loadBoard().then(function () { if (S.view === 'game') fillBoard(); }); if (window.Duels) window.Duels.enter(); }
      else if (S.gameMode === 'durak') { if (window.Durak) window.Durak.enter(); }
      else if (S.gameMode === 'poker') { if (window.Poker) window.Poker.enter(); }
      else if (S.gameMode === 'bluff') { if (window.Bluff) window.Bluff.enter(); }
      else if (S.gameMode === 'casino') { if (window.Casino) window.Casino.enter(); }
      else loadZzBoard().then(zzBoardLoaded);
      return;
    }
    if (view === 'friends') { render(); return; }
    if (view === 'cards') {
      render();
      if (window.Collection) window.Collection.enter();
      return;
    }
    render();
    if (isDayView(view)) refreshQuietly();
  }

  function screenApp() {
    var body;
    if (S.view !== 'game') { stopGame(); stopZigzag(); if (window.Duels) window.Duels.leave(); }
    if ((S.view !== 'game' || S.gameMode !== 'farm') && window.Farm) window.Farm.leave();
    if ((S.view !== 'game' || S.gameMode !== 'durak') && window.Durak) window.Durak.leave();
    if ((S.view !== 'game' || S.gameMode !== 'poker') && window.Poker) window.Poker.leave();
    if ((S.view !== 'game' || S.gameMode !== 'bluff') && window.Bluff) window.Bluff.leave();
    if ((S.view !== 'game' || S.gameMode !== 'domino') && window.Domino) window.Domino.leave();
    if ((S.view !== 'game' || S.gameMode !== 'shpion') && window.Shpion) window.Shpion.leave();
    if ((S.view !== 'game' || S.gameMode !== 'mafia') && window.Mafia) window.Mafia.leave();
    if ((S.view !== 'game' || S.gameMode !== 'one_card') && window.OneCard) window.OneCard.leave();
    if (!(S.view === 'game' && S.gameMode === 'casino') && window.Casino) window.Casino.leave();
    if (S.view !== 'cards' && window.Collection) window.Collection.leave();
    if (S.view === 'game') body = viewGame();
    else if (S.view === 'cards') body = window.Collection ? [window.Collection.view()] : [el('p', { class: 'empty', text: 'Коллекция не загрузилась. Обнови страницу.' })];
    else if (S.view === 'archive') body = viewArchive();
    else if (S.view === 'suggest') body = viewSuggest();
    else if (S.view === 'admin') body = viewAdmin();
    else if (S.view === 'profile') body = viewProfile();
    else if (S.view === 'friends') body = window.Friends ? window.Friends.view() : [el('p', { class: 'empty', text: 'Друзья не загрузились. Обнови страницу.' })];
    else if (S.view === 'horo') body = [daySwitch()].concat(viewHoroscope());
    else if (!S.today) body = [el('p', { class: 'muted', text: 'Загружаю…' })];
    else body = viewToday();
    var w = shell([header()].concat(body).concat([bottomNav()]));
    w.classList.add('has-bottom-nav');
    if (S.slideDir && !reduceMotion) w.classList.add('slide-' + S.slideDir);
    return w;
  }

  // Переход на вкладку: мягкая анимация и возврат к месту, где эту вкладку листали в прошлый раз.
  S.scroll = {};
  function switchTab(view, dir) {
    if (view === S.view) { window.scrollTo({ top: 0, behavior: reduceMotion ? 'auto' : 'smooth' }); return; }
    S.scroll[S.view] = window.scrollY;
    S.slideDir = dir || 'fade';
    clearTimeout(switchTab.timer);
    switchTab.timer = setTimeout(function () { S.slideDir = null; }, 450);
    go(view).then(function () {
      if (S.view === view) window.scrollTo(0, S.scroll[view] || 0);
    });
  }

  /* ----- смахивание между вкладками на телефоне ----- */
  // Влево — следующая вкладка, вправо — предыдущая. Не срабатывает в полях ввода, в таблице, которую листают вбок,
  // в окне реакций, меню и на празднике.
  function setupSwipe() {
    var sx = 0, sy = 0, t0 = 0, active = false;
    document.addEventListener('touchstart', function (ev) {
      active = false;
      if (S.stage !== 'app' || ev.touches.length !== 1 || window.innerWidth > 640) return;
      var t = ev.target;
      if (t.closest && t.closest('input, textarea, .table-wrap, .picker, .menu, .celebrate, .bottom-nav, .emojis, .zodiacs, .swatches, .farm-back, .set-pop, .kc-overlay, .kr')) return;
      if (openPicker) return;
      if (S.gameState === 'play' || (t.closest && t.closest('.sector-field, .zz-field'))) return; // во время игры вкладки не листаются
      sx = ev.touches[0].clientX; sy = ev.touches[0].clientY; t0 = Date.now(); active = true;
    }, { passive: true });
    document.addEventListener('touchend', function (ev) {
      if (!active) return;
      active = false;
      var p = ev.changedTouches[0];
      var dx = p.clientX - sx, dy = p.clientY - sy;
      if (Date.now() - t0 > 700 || Math.abs(dx) < 70 || Math.abs(dx) < Math.abs(dy) * 1.8) return;
      var sel = window.getSelection ? String(window.getSelection()) : '';
      if (sel) return;
      var i = TABS.map(function (x) { return x[0]; }).indexOf(navKey(S.view));
      var next = i + (dx < 0 ? 1 : -1);
      if (i < 0 || next < 0 || next >= TABS.length) return;
      switchTab(navTarget(TABS[next][0]), dx < 0 ? 'left' : 'right');
    }, { passive: true });
  }

  // Нижняя панель на телефоне: до неё легко дотянуться большим пальцем.
  function bottomNav() {
    var items = TABS;
    return el('nav', { class: 'bottom-nav', 'aria-label': 'Разделы' }, items.map(function (t) {
      return el('button', {
        type: 'button', class: 'bn-item', 'aria-current': navKey(S.view) === t[0] ? 'page' : null,
        onclick: function () { switchTab(navTarget(t[0])); }
      }, [icon(t[0]), el('span', { class: 'bn-label', text: t[1] })]);
    }));
  }

  /* ----- сегодня ----- */

  // Шапка карточки дня: дата слева, справа — кнопка «Предложить свой» (видна сразу рядом с вопросом).
  function qhead(day, kind) {
    return el('div', { class: 'qhead' }, [el('span', { class: 'date', text: day ? dayLabel(day) : '' }), suggestBtn(kind)]);
  }

  function questionCard(q) {
    if (S.kind === 'fill') {
      var mine = myAnswer();
      return el('section', { class: 'card qcard', 'aria-label': 'Фраза дня' }, [
        qhead(q.day, 'fill'),
        fillSentence(q.text, mine && !S.editing ? mine.body : (S.draft || ''), 'qtext', 'fill-blank'),
        authorLine('fill', q.id)
      ]);
    }
    return el('section', { class: 'card qcard', 'aria-label': 'Вопрос дня' }, [
      qhead(q.day, 'question'),
      el('p', { class: 'qtext q-accent', text: q.text }),
      authorLine('question', q.id)
    ]);
  }

  // Живой предпросмотр: пока человек печатает, слово появляется прямо во фразе.
  function updateBlank(text) {
    var b = document.getElementById('fill-blank');
    if (!b) return;
    b.textContent = text || '______';
    b.classList.toggle('empty', !text);
  }

  function viewToday() {
    if (S.kind === 'poll') return [daySwitch(), viewPoll()];
    var a = el('section', { class: 'sect', id: 'answer-sect' });
    fillAnswer(a);
    var f = el('section', { class: 'sect', id: 'friends' });
    fillFriends(f);
    // Карточка с вопросом (фразой) живёт внутри answer-sect: после ответа в ней же снизу показан твой ответ.
    var past = el('div', { class: 'past-link' }, [el('button', {
      type: 'button', class: 'link quiet',
      text: S.kind === 'fill' ? 'Прошлые фразы →' : 'Прошлые вопросы →',
      onclick: function () { openArchive(S.kind); }
    })]);
    return [daySwitch(), inviteGiftCard(), a, f, past].filter(Boolean);
  }

  // Подарок новичку, пришедшему по приглашению: ответ на вопрос дня в 2 разных дня → бесплатный пак.
  function inviteGiftCard() {
    var iv = S.extra && S.extra.invite;
    if (!iv || S.kind !== 'question') return null;
    var packs = iv.packs || 1, packWord = packs === 1 ? 'пак' : packs + ' ' + plural(packs, 'пак', 'пака', 'паков');
    if (iv.rewarded) {
      var at = iv.rewarded_at ? new Date(iv.rewarded_at).getTime() : 0;
      if (Date.now() - at > 3 * 86400000) return null;
      return el('div', { class: 'card gift-card done' }, [
        el('b', { text: 'Подарок получен: ' + packWord + ' «Начало»' }),
        el('p', { class: 'muted', text: 'Открой в Коллекции — это бесплатное открытие карточки.' }),
        el('button', { type: 'button', class: 'btn', text: 'В Коллекцию', onclick: function () { go('cards'); } })
      ]);
    }
    if (iv.checked) return null;
    var left = Math.max(0, (iv.need || 2) - (iv.days || 0));
    if (!left) return null;
    return el('div', { class: 'card gift-card' }, [
      el('b', { text: 'Подарок новичку — бесплатное открытие карточки' }),
      el('p', { text: 'Ответь на вопрос дня ещё в ' + left + ' ' + plural(left, 'день', 'дня', 'дней') + ' и получи ' + packWord + ' «Начало».' }),
      el('div', { class: 'gift-steps', 'aria-label': 'Дней с ответом: ' + (iv.days || 0) + ' из ' + (iv.need || 2) },
        [0, 1].map(function (k) { return el('span', { class: 'gift-step' + (k < (iv.days || 0) ? ' on' : '') }); })),
      iv.answered_today ? el('p', { class: 'muted', text: 'Сегодня уже засчитано — приходи завтра.' }) : null
    ]);
  }

  // Переключатель «Вопрос / Слово / Выбор». Анимация едет в сторону выбранной кнопки.
  var DAY_TABS = [['today', 'Вопрос'], ['fill', 'Слово'], ['poll', 'Выбор'], ['horo', 'Гороскоп']];
  function daySwitch() {
    var cur = DAY_TABS.map(function (x) { return x[0]; }).indexOf(S.view);
    return el('div', { class: 'segment day-switch four', role: 'group', 'aria-label': 'Вопрос, слово, выбор или гороскоп' }, DAY_TABS.map(function (x, i) {
      return el('button', {
        type: 'button', text: x[1], 'aria-pressed': String(S.view === x[0]),
        onclick: function () { if (S.view !== x[0]) switchTab(x[0], i > cur ? 'left' : 'right'); }
      });
    }));
  }

  /* ----- «Выбор дня»: вопрос с вариантами ----- */
  // Ответ — номер варианта ('0'…'3'). Голоса друзей видны после своего выбора (так же закрывает база).
  // Выбор можно поменять до конца дня: просто нажми другой вариант.
  // Под обычным «Выбором» — до 2 дополнительных от друзей (одобренные «Свой вопрос»). Они хранятся
  // отдельно (poll_extras_today / poll_extra_vote), +30 за каждый, на серию не влияют.
  function viewPoll() {
    var sect = el('section', { class: 'sect', id: 'poll-sect' });
    fillPoll(sect);
    return sect;
  }
  function fillPoll(sect) {
    var q = S.kd.poll.today;
    var answers = S.kd.poll.answers || [];
    var mine = null;
    answers.forEach(function (a) { if (a.user_id === S.userId) mine = a; });
    var cards = [pollCard({
      slot: 1, head: qhead(q && q.day, 'poll'), text: q ? q.text : '', author: q ? authorLine('poll', q.id) : null,
      options: q && q.options, chosen: mine ? Number(mine.body) : -1,
      votes: mine ? answers.map(function (a) { return { user_id: a.user_id, choice: Number(a.body) }; }) : null,
      counts: S.kd.poll.pollCounts || null,
      pick: function (i) { votePoll(sect, i); }
    })];
    // дополнительные — только если они на тот же день, что и обычный
    (S.pollX || []).forEach(function (x) {
      if (!q || x.q_day !== q.day) return;
      cards.push(pollCard({
        slot: x.slot, head: null, text: x.q_text, options: x.q_options, author: authorLine('poll', x.poll_id),
        chosen: x.my_choice == null ? -1 : x.my_choice, votes: x.votes || null,
        pick: function (i) { voteExtra(sect, x, i); }
      }));
    });
    sect.replaceChildren.apply(sect, cards);
  }
  // Одна карточка «Выбора»: варианты; после своего выбора — полоски, проценты и аватарки.
  function pollCard(o) {
    var opts = Array.isArray(o.options) ? o.options : [];
    var chosen = o.chosen, mine = chosen >= 0;
    var votes = opts.map(function () { return []; });
    if (mine && o.votes) o.votes.forEach(function (v) { if (votes[v.choice]) votes[v.choice].push(v.user_id); });
    // проценты — по всем голосам (просто числа из базы), аватарки — только тех, кого тебе видно
    var cnt = o.counts ? opts.map(function (_, i) { return +(o.counts[String(i)] || 0); }) : null;
    var total = cnt ? cnt.reduce(function (n, v) { return n + v; }, 0) : votes.reduce(function (n, v) { return n + v.length; }, 0);
    var list = el('div', { class: 'poll-opts' + (mine ? ' done' : ''), role: 'group', 'aria-label': 'Варианты ответа' }, opts.map(function (text, i) {
      var n = cnt ? cnt[i] : votes[i].length, pct = total ? Math.round(n * 100 / total) : 0;
      var kids = [el('span', { class: 'po-text', text: String(text) })];
      if (mine) {
        var bar = el('span', { class: 'po-bar', 'aria-hidden': 'true' });
        bar.style.width = pct + '%';
        kids.unshift(bar);
        kids.push(el('span', { class: 'po-side' }, [n ? avatarStack(votes[i]) : null, el('span', { class: 'po-pct', text: pct + '%' })]));
      }
      return el('button', {
        type: 'button', class: 'po' + (i === chosen ? ' mine' : ''), 'aria-pressed': String(i === chosen),
        'aria-label': String(text) + (mine ? ': ' + pct + '%' : ''),
        disabled: S.pollBusy ? true : null,
        onclick: function () { if (i !== chosen) o.pick(i); }
      }, kids);
    }));
    return el('div', { class: 'card qcard poll-card', 'data-slot': String(o.slot) }, [
      o.head,
      el('p', { class: 'qtext', text: o.text || '' }),
      o.author || null,
      list,
      el('p', { class: 'muted small poll-foot', text: mine
        ? (total === 1 ? 'Пока выбрал только ты' : 'Выбрали: ' + total)
        : 'Голоса друзей откроются после выбора' })
    ]);
  }
  // После первого выбора полоски «вырастают»
  function pollReveal(sect, slot) {
    var box = sect.querySelector('[data-slot="' + slot + '"] .poll-opts');
    if (box && !reduceMotion) box.classList.add('reveal');
  }
  async function loadPollExtras() {
    try {
      var r = await sb.rpc('poll_extras_today');
      if (r.error) throw r.error;
      S.pollX = r.data || [];
    } catch (e) { /* не загрузились — обычный «Выбор» всё равно работает */ }
  }
  async function votePoll(sect, i) {
    var q = S.kd.poll.today;
    if (S.pollBusy || !q) return;
    var first = !S.kd.poll.answers.some(function (a) { return a.user_id === S.userId; });
    var balBefore = balance();
    S.pollBusy = true; fillPoll(sect);
    try {
      var r = await sb.from('answers').upsert(
        { user_id: S.userId, day: q.day, kind: 'poll', body: String(i), updated_at: new Date().toISOString() },
        { onConflict: 'user_id,day,kind' }
      );
      if (r.error) throw r.error;
      await loadDay('poll');
      S.pollBusy = false;
      fillPoll(sect);
      if (first) pollReveal(sect, 1);
      var gained = gainSince(balBefore);
      if (first && gained > 0) gainToast(gained);
    } catch (e) {
      S.pollBusy = false;
      fillPoll(sect);
      toast('Не получилось сохранить выбор. Попробуй ещё раз');
    }
  }
  async function voteExtra(sect, x, i) {
    if (S.pollBusy) return;
    var first = x.my_choice == null;
    var balBefore = balance();
    S.pollBusy = true; fillPoll(sect);
    try {
      var r = await sb.rpc('poll_extra_vote', { p_day: x.q_day, p_slot: x.slot, p_choice: i });
      if (r.error) throw r.error;
      await Promise.all([loadPollExtras(), loadPoints()]);
      S.pollBusy = false;
      fillPoll(sect);
      if (first) pollReveal(sect, x.slot);
      var gained = gainSince(balBefore);
      if (first && gained > 0) gainToast(gained);
    } catch (e) {
      S.pollBusy = false;
      var day = /poll_day_over|poll_extra_gone/.test(String(e && e.message));
      if (day) { await loadPollExtras(); }
      fillPoll(sect);
      toast(day ? 'Этот «Выбор» уже закончился' : 'Не получилось сохранить выбор. Попробуй ещё раз');
    }
  }

  function fillAnswer(sect) {
    var mine = myAnswer();
    sect.replaceChildren();
    if (mine && S.editing) {
      sect.setAttribute('data-dismiss', 'answer-edit');
      dismissible('answer-edit', function () {
        var m = myAnswer();
        if (!S.editing || !m || (S.draft || '').trim() !== String(m.body || '').trim()) return;   // текст поменяли — не закрываем
        S.editing = false; S.draft = '';
        fillAnswer(sect);
        if (S.kind === 'fill') updateBlank(m.body);
      }, { pass: true });
    } else {
      sect.removeAttribute('data-dismiss');
    }
    if (mine && !S.editing) {
      sect.appendChild(myAnswerCard(mine, sect));
      return;
    }
    var isFill = S.kind === 'fill';
    sect.appendChild(questionCard(S.today));
    var max = isFill ? 60 : 1000;
    var ta = isFill
      ? el('input', { type: 'text', id: 'answer', maxlength: 60, autocomplete: 'off', 'aria-label': 'Твоё слово или фраза', placeholder: 'Твоё слово или фраза' })
      : el('textarea', { id: 'answer', maxlength: 1000, rows: 4, 'aria-label': 'Твой ответ', autocapitalize: 'off', 'data-cap': '1', placeholder: 'Напиши, что думаешь' });
    ta.value = S.draft || '';
    var counter = el('span', { class: 'count', text: ta.value.length + ' / ' + max });
    var msg = el('p', { class: 'msg', role: 'status' });
    var btn = el('button', { type: 'submit', class: 'btn primary', text: mine ? 'Сохранить' : (isFill ? 'Вписать' : 'Ответить') });
    ta.addEventListener('input', function () {
      S.draft = ta.value; counter.textContent = ta.value.length + ' / ' + max;
      if (isFill) updateBlank(ta.value.trim());
    });
    var form = el('form', {
      class: 'card stack tight',
      onsubmit: async function (ev) {
        ev.preventDefault();
        var text = ta.value.trim();
        if (!text) { showMsg(msg, 'err', isFill ? 'Впиши хотя бы одно слово.' : 'Напиши хотя бы пару слов.'); return; }
        // Самый первый ответ: сначала «Кто увидит твой ответ» (один раз; потом — строка «Видят: … ▾»)
        if (!mine && S.extra && S.extra.loaded && !S.extra.visibility_chosen && window.Friends) {
          var chosen = await window.Friends.chooseFirst();
          if (!chosen) return;
          S.ansVis = chosen;
        }
        btn.disabled = true;
        showMsg(msg, '', 'Сохраняю…');
        try {
          var row = { user_id: S.userId, day: S.today.day, kind: S.kind, body: text, updated_at: new Date().toISOString() };
          if (!mine) row.visibility = S.ansVis || (S.extra && S.extra.answer_visibility) || 'all';
          var r = await sb.from('answers').upsert(
            row,
            { onConflict: 'user_id,day,kind' }
          );
          if (r.error) throw r.error;
          var firstToday = !mine;
          var before = myStats();
          var wasToday = !!(before && before.answered_today);
          var balBefore = balance();
          // Короткое подтверждение на самой кнопке, пока подгружаются ответы друзей.
          showMsg(msg, '', '');
          btn.textContent = '✓ Сохранено';
          btn.classList.add('ok');
          S.draft = ''; S.editing = false;
          await Promise.all([loadDay(), new Promise(function (res) { setTimeout(res, reduceMotion ? 0 : 550); })]);
          if (S.extra && S.extra.invite && !S.extra.invite.rewarded) {
            var wasGift = S.extra.invite.rewarded;
            await loadExtra();
            if (!wasGift && S.extra.invite && S.extra.invite.rewarded) toast('Подарок: пак «Начало» — в Коллекции');
            var oldGift = document.querySelector('.gift-card'), newGift = inviteGiftCard();
            if (oldGift) { if (newGift) oldGift.replaceWith(newGift); else oldGift.remove(); }
          }
          updateStreakChip();
          fillAnswer(sect);
          var card = sect.querySelector('.ans.mine');
          if (card && !reduceMotion) card.classList.add('glow');
          var f = document.getElementById('friends');
          if (f) { S.revealNext = firstToday; fillFriends(f); S.revealNext = false; }
          // Большой праздник — только на вехах серии.
          var st = myStats();
          if (firstToday && !wasToday && st && [3, 7, 30, 100].indexOf(st.current_streak) >= 0) showCelebration();
          var gained = gainSince(balBefore);
          if (gained > 0) setTimeout(function () { gainToast(gained); }, reduceMotion ? 0 : 600);
        } catch (e) {
          showError(msg, e);
          btn.disabled = false;
        }
      }
    }, [
      el('div', { class: 'field' }, [ta]),
      // «Видят: Все ▾» — для нового ответа; у сохранённого — на его карточке
      !mine && window.Friends && S.extra && S.extra.loaded && S.extra.visibility_chosen
        ? window.Friends.visLine(S.ansVis || S.extra.answer_visibility || 'all', function (v) { S.ansVis = v; return Promise.resolve(); })
        : null,
      el('div', { class: 'row between' }, [
        el('div', { class: 'row' }, [
          btn,
          S.editing ? el('button', { type: 'button', class: 'link quiet', text: 'Отмена', onclick: function () { S.editing = false; S.draft = ''; fillAnswer(sect); if (isFill) { var m = myAnswer(); updateBlank(m ? m.body : ''); } } }) : null
        ]),
        counter
      ]),
      msg
    ]);
    sect.appendChild(el('h2', { text: mine ? (isFill ? 'Изменить вариант' : 'Изменить ответ') : (isFill ? 'Твой вариант' : 'Твой ответ') }));
    var st = myStats();
    if (!mine && st && st.current_streak > 0) {
      var n = st.current_streak;
      sect.appendChild(el('p', { class: 'streak-hint', text: FIRE + ' Твоя серия: ' + n + ' ' + plural(n, 'день', 'дня', 'дней') + ' подряд. Ответь сегодня, чтобы она не прервалась.' }));
    }
    sect.appendChild(form);
  }

  /* ----- статистика ----- */

  // Монеты до сотых: 1 234,50
  function fmt2(n) { return Number(n || 0).toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }

  function viewStats() {
    var st = myStats();
    var n = st ? st.current_streak : 0;
    // Монеты — карточкой; серия дней — строкой в карточке уровня ниже (с 03.12.2026).
    var out = [el('div', { class: 'me-cards one' }, [
      el('section', { class: 'card me-card', 'aria-label': 'Монеты: ' + fmt2(S.points ? S.points.balance : 0) }, [
        el('span', { class: 'me-card-l', text: 'Монеты' }),
        el('span', { class: 'me-card-n coins' }, [el('span', { 'aria-hidden': 'true', text: '🪙 ' }), S.points ? fmt2(S.points.balance) : '…'])
      ])
    ])];
    // Моя витрина (коллекционные карточки) — нажал, и откроется «Коллекция»
    if (window.Collection && window.Collection.profileShelf) {
      var shelf = el('section', { class: 'card me-shelf', role: 'button', tabindex: '0', 'aria-label': 'Моя витрина — открыть коллекцию',
        onclick: function () { go('cards'); }, onkeydown: function (ev) { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); go('cards'); } } });
      window.Collection.profileShelf(shelf);
      out.push(shelf);
    }

    // Таблицы «Участники» больше нет: рейтинг — во вкладке «Друзья» (среди друзей и в компании).
    return out;
  }

  /* ----- меню своего ответа: нажимаешь на ответ — появляются действия ----- */

  // Небольшое всплывающее сообщение внизу экрана.
  function toast(text) {
    var old = document.querySelector('.toast');
    if (old) old.remove();
    var t = el('div', { class: 'toast', role: 'status', text: text });
    document.body.appendChild(t);
    setTimeout(function () { t.classList.add('out'); }, 1500);
    setTimeout(function () { t.remove(); }, 1900);
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (e) {
      // Запасной способ: выделить текст в скрытом поле и скопировать.
      var ta = el('textarea', { class: 'sr', 'aria-hidden': 'true' });
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (x) { ok = false; }
      ta.remove();
      return ok;
    }
  }

  function menuItem(icon, text, fn, cls) {
    return el('button', {
      type: 'button', role: 'menuitem', class: 'menu-item' + (cls ? ' ' + cls : ''),
      onclick: function (ev) { ev.stopPropagation(); fn(ev.currentTarget); }
    }, [el('span', { class: 'mi-ico', 'aria-hidden': 'true' }, [window.Icons ? Icons.el(icon) : '']), el('span', { text: text })]);
  }

  // Откуда берутся реакции и комментарии ответов дня (Вопрос или Слово). changed() — перерисовать карточки.
  function dayCtx() {
    var k = S.kind;
    return {
      kind: k, prompt: S.kd[k].today && S.kd[k].today.text,
      reactions: function () { return S.kd[k].reactions; },
      comments: function () { return S.kd[k].comments; },
      creacts: function () { return S.kd[k].commentReactions; },
      changed: function () {
        if (S.kind !== k) return;
        var f = document.getElementById('friends'), a = document.getElementById('answer-sect');
        if (f && !busy(f)) keepFocus(f, function () { fillFriends(f); });
        if (a && myAnswer() && !S.editing && !busy(a)) keepFocus(a, function () { fillAnswer(a); });
      }
    };
  }

  // Меню своего ответа: «Изменить», «Скопировать», «Кто видит ответ», «Удалить» (с подтверждением).
  // Правка и удаление монет и опыта второй раз не дают: награда за день записана в базе один раз.
  function ownAnswerMenu(mine, sect, card, zone, ev) {
    var edited = mine.updated_at && Math.abs(new Date(mine.updated_at) - new Date(mine.created_at)) > 5000;
    openAMenu(card, zone, 'Действия с твоим ответом', function (m) {
      function main() {
        m.set([
          menuMeta('Отправлен сегодня в ' + timeLabel(mine.created_at) + (edited ? ' · изменён' : '')),
          menuItem('edit', 'Изменить', function () {
            m.close();
            S.editing = true; S.draft = mine.body;
            fillAnswer(sect);
            if (S.kind === 'fill') updateBlank(mine.body);
            var t = sect.querySelector('#answer');
            if (t) { t.focus(); t.setSelectionRange(t.value.length, t.value.length); }
          }),
          menuItem('copy', 'Скопировать', async function () { m.close(); toast((await copyText(mine.body)) ? 'Скопировано' : 'Не получилось скопировать'); }),
          window.Friends && mine.visibility ? menuItem('eye', 'Кто видит ответ', function () { m.set(vis()); }) : null,
          menuSep(),
          menuItem('trash', 'Удалить', function () { m.set(confirm()); }, 'danger')
        ]);
      }
      function vis() {
        var F = window.Friends;
        return [menuMeta('Кто видит ответ')].concat(F.visOptions(mine.visibility).map(function (v) {
          var on = v[0] === mine.visibility;
          return el('button', {
            type: 'button', role: 'menuitemradio', 'aria-checked': String(on), class: 'menu-item vis' + (on ? ' on' : ''),
            onclick: async function (e2) {
              e2.stopPropagation();
              m.close();
              if (on) return;
              var old = mine.visibility;
              mine.visibility = v[0];
              fillAnswer(sect);
              try {
                var r = await sb.rpc('set_answer_visibility', { p_answer: mine.id, p_visibility: v[0] });
                if (r.error) throw r.error;
                toast('Видят: ' + F.VIS_NAME[v[0]]);
              } catch (e) {
                mine.visibility = old;
                fillAnswer(sect);
                toast(e && /no_company/.test(e.message || '') ? 'Ты не в компании' : 'Не получилось поменять');
              }
            }
          }, [el('span', { class: 'mi-ico', 'aria-hidden': 'true' }, [on ? ico('check') : '']), el('span', { class: 'mi-txt' }, [el('b', { text: v[1] }), el('span', { class: 'muted', text: v[2] })])]);
        }));
      }
      function confirm() {
        var msg = el('p', { class: 'msg', role: 'status' });
        return [
          el('p', { class: 'menu-q', text: 'Удалить ответ? Реакции и комментарии к нему тоже удалятся.' }),
          el('div', { class: 'row' }, [
            el('button', {
              type: 'button', class: 'btn danger', text: 'Удалить',
              onclick: async function (e2) {
                e2.stopPropagation();
                var b = e2.currentTarget;
                b.disabled = true;
                try {
                  var r = await sb.from('answers').delete().eq('id', mine.id).eq('user_id', S.userId);
                  if (r.error) throw r.error;
                  m.close();
                  S.editing = false; S.draft = '';
                  await loadDay();
                  updateStreakChip();
                  fillAnswer(sect);
                  updateBlank('');
                  var f = document.getElementById('friends');
                  if (f) fillFriends(f);
                  toast('Ответ удалён');
                } catch (e) {
                  showError(msg, e);
                  b.disabled = false;
                }
              }
            }),
            el('button', { type: 'button', class: 'btn', text: 'Отмена', onclick: function (e2) { e2.stopPropagation(); m.close(); } })
          ]),
          msg
        ];
      }
      main();
    }, { returnFocus: zone, x: ev && ev.clientX || null, y: ev && ev.clientY || null });
  }

  // Главная карточка после ответа: дата, «Предложить», вопрос, тонкая черта, «Твой ответ» и справа — кто видит,
  // текст ответа с реакциями справа, два последних комментария. Нажатие на «Твой ответ» — меню.
  function myAnswerCard(mine, sect) {
    var isFill = S.kind === 'fill';
    var ctx = dayCtx();
    var F = window.Friends;
    var rx = rxChips(rxTarget(mine.id, ctx.reactions, 'answer'), true);
    var label = el('div', { class: 'my-label' }, [
      el('span', { class: 'my-lbl', text: isFill ? 'Твой вариант' : 'Твой ответ' }),
      F && mine.visibility ? el('span', { class: 'my-vis', text: 'Видят: ' + (F.VIS_NAME[mine.visibility] || mine.visibility) }) : null
    ]);
    var zone = el('div', {
      class: 'my-zone', tabindex: '0', role: 'button', 'aria-haspopup': 'menu',
      'aria-label': (isFill ? 'Твой вариант: ' : 'Твой ответ: ') + String(mine.body).slice(0, 120) + '. Открыть действия'
    }, isFill
      ? [label, rx]
      : [label, el('div', { class: 'ans-main' }, [answerBody(mine.body, S.kind), rx])]);
    var card = el('div', { class: 'card qcard ans mine ' + (isFill ? 'fill-top' : 'q-top') }, [
      qhead(S.today.day, isFill ? 'fill' : 'question'),
      isFill ? fillSentence(S.today && S.today.text, mine.body, 'qtext ans-body my-fill') : el('p', { class: 'qtext q-accent', text: S.today.text }),
      authorLine(isFill ? 'fill' : 'question', S.today.id),
      el('hr', { class: 'divider my-div', 'aria-hidden': 'true' }),
      zone,
      mine.hidden_at ? el('p', { class: 'hidden-note', text: 'Скрыт: этот ответ видят только ты и модератор.' }) : null,
      cmtPeek(mine, ctx)
    ]);
    function open(ev) {
      if (selecting()) return;
      ev.stopPropagation();
      ownAnswerMenu(mine, sect, card, zone, ev);
    }
    card.addEventListener('click', function (ev) {
      var t = ev.target;
      if (t.closest('button, a, input, textarea, .menu, .rx, .cmt-peek')) return;
      if (!t.closest('.my-zone, .my-fill')) return;
      open(ev);
    });
    zone.addEventListener('keydown', function (ev) { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); open(ev); } });
    return card;
  }

  function chip(name, color, pending, emoji, uid) {
    var kids = [avatar(name, color, true, emoji), el('span', { text: name })];
    if (uid) return person(uid, kids, { cls: 'chip' + (pending ? ' pending' : ''), label: 'Профиль: ' + name });
    return el('span', { class: 'chip' + (pending ? ' pending' : '') }, kids);
  }

  // Меню чужого ответа: «Ответить», «Скопировать», «Реакция», под чертой — «Пожаловаться».
  function otherAnswerMenu(a, ctx, card, anchor, t, ev, focusEl) {
    var p = profileOf(a), name = p.display_name || 'Без имени';
    openAMenu(card, anchor, 'Действия с ответом: ' + name, function (m) {
      m.set([
        menuItem('reply', 'Ответить', function () { openThread(a, ctx, true); }),
        menuItem('copy', 'Скопировать', async function () { m.close(); toast((await copyText(a.body)) ? 'Скопировано' : 'Не получилось скопировать'); }),
        menuItem('smile', 'Реакция', function () { m.set([rxGrid(t)]); }),
        menuSep(),
        menuItem('flag', 'Пожаловаться', function () { m.close(); if (window.Moderation) window.Moderation.report('answer', a.id, name); }, 'report')
      ]);
    }, { returnFocus: focusEl || anchor, x: ev && ev.clientX || null, y: ev && ev.clientY || null });
  }

  // Карточка ответа в ленте (и в истории дня): аватарка, имя, время; текст и реакции справа; два последних комментария.
  // Нажатие на чужой ответ — меню; двойное — ❤️.
  function ansCard(a, ctx, tag) {
    var p = profileOf(a), isMine = a.user_id === S.userId, name = p.display_name || 'Без имени';
    var t = rxTarget(a.id, ctx.reactions, 'answer');
    var rx = rxChips(t, isMine);
    var body = answerBody(a.body, ctx.kind, ctx.prompt);
    var main = el('div', { class: 'ans-main' }, [body, rx]);
    if (!isMine) {
      body.setAttribute('tabindex', '0');
      body.setAttribute('role', 'button');
      body.setAttribute('aria-haspopup', 'menu');
      body.setAttribute('aria-label', 'Ответ: ' + name + ' — ' + String(a.body).slice(0, 120) + '. Открыть действия');
    }
    var li = el(tag || 'li', { class: (tag ? 'ans' : 'card ans') + (isMine ? ' mine' : ' atap') }, [
      el('div', { class: 'ans-head' }, [
        person(a.user_id, [
          avatar(name, p.color, false, p.avatar),
          el('span', { class: 'ans-name', text: isMine ? name + ' (ты)' : name })
        ], { cls: 'ans-who', label: 'Профиль: ' + name }),
        el('span', { class: 'ans-time', text: timeLabel(a.created_at) })
      ]),
      main,
      cmtPeek(a, ctx)
    ]);
    if (isMine) return li;
    function open(ev) {
      if (selecting()) return;
      ev.stopPropagation();
      otherAnswerMenu(a, ctx, li, main, t, ev, body);
    }
    li.addEventListener('click', function (ev) {
      if (ev.target.closest('button, a, input, textarea, .menu, .rx, .cmt-peek')) return;
      open(ev);
    });
    body.addEventListener('keydown', function (ev) { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); open(ev); } });
    onDoubleTap(li, function () { closeAMenu(); heartBurst(li); rx.quick('heart'); });
    return li;
  }

  function fillFriends(sect) {
    var mine = myAnswer();
    sect.replaceChildren();
    if (!mine) {
      sect.appendChild(el('h2', { text: S.kind === 'fill' ? 'Другие варианты' : 'Другие ответы' }));
      var kids = [el('p', { text: S.kind === 'fill' ? 'Другие варианты откроются, когда впишешь свой.' : 'Другие ответы откроются, когда ответишь сам.' })];
      if (S.who.length) {
        // только те, чей ответ тебе будет виден; «Только я» сюда не попадает
        kids.push(el('p', { class: 'lbl', text: 'Уже ответили · ' + S.who.length }));
        kids.push(el('div', { class: 'chips' }, S.who.map(function (w) { return chip(w.display_name, w.color, false, w.avatar, w.user_id); })));
      }
      sect.appendChild(el('div', { class: 'locked' }, kids));
      return;
    }
    var others = S.answers.filter(function (a) { return a.user_id !== S.userId; });
    var G = S.kd[S.kind];
    sect.appendChild(el('h2', { text: (S.kind === 'fill' ? 'Другие варианты' : 'Другие ответы') + (others.length ? ' · ' + others.length + (G.feedNext ? '+' : '') : '') }));
    if (others.length) {
      // лента уже в нужном порядке: сначала друзья, потом остальные, свежие сверху
      var reveal = S.revealNext && !reduceMotion;
      var hasF = others.some(function (a) { return a.is_friend; }), hasO = others.some(function (a) { return !a.is_friend; });
      var list = el('ul', { class: 'list' });
      var lastF = null, ctx = dayCtx();
      var hint = ansHint();
      if (hint) list.appendChild(hint);
      others.forEach(function (a, i) {
        if (hasF && hasO && lastF !== !!a.is_friend) { list.appendChild(el('li', { class: 'feed-sep', text: a.is_friend ? ((S.extra && S.extra.company) ? 'Друзья и компания' : 'Друзья') : 'Остальные' })); lastF = !!a.is_friend; }
        var li = ansCard(a, ctx);
        if (reveal) { li.classList.add('rise'); li.style.setProperty('--i', i); }
        list.appendChild(li);
      });
      sect.appendChild(list);
      if (G.feedNext) {
        var more = el('button', { type: 'button', class: 'btn feed-more', text: 'Показать ещё' });
        more.onclick = async function () {
          more.disabled = true; more.textContent = 'Загружаю…';
          try { await loadMoreFeed(); fillFriends(sect); } catch (e) { more.disabled = false; more.textContent = 'Показать ещё'; toast('Не загрузилось'); }
        };
        sect.appendChild(more);
      }
    } else {
      sect.appendChild(el('p', { class: 'empty', text: 'Пока ответил только ты. Позови друзей' }));
    }
  }

  /* ----- игра «Сектор» ----- */
  // Игра не влияет на серию дней. Рекорд хранится на телефоне и в базе (для рейтинга).

  // Номер в ключе меняем, когда рекорды сбрасывают в базе: тогда старая копия на телефоне больше не читается
  // (у остальных рекорд всё равно берётся из базы). 2 и 3 — сбросы 07.11.2026.
  function localBestKey() { return 'sector-best3:' + (S.userId || 'anon'); }
  function localBest() {
    try { return parseInt(localStorage.getItem(localBestKey()), 10) || 0; } catch (e) { return 0; }
  }
  function saveLocalBest(v) {
    try { if (v > localBest()) localStorage.setItem(localBestKey(), String(v)); } catch (e) { /* без хранилища тоже работает */ }
  }
  function serverBest() {
    var rows = S.board.all || [];
    for (var i = 0; i < rows.length; i++) if (rows[i].user_id === S.userId) return rows[i].best || 0;
    return 0;
  }
  function gameBest() { return Math.max(localBest(), serverBest()); }

  async function loadBoard() {
    var out = await Promise.all(['week', 'all'].map(function (p) { return sb.rpc('game_leaderboard', { p_period: p }); }));
    if (!out[0].error) S.board.week = out[0].data || [];
    if (!out[1].error) S.board.all = out[1].data || [];
  }

  function stopGame() {
    if (S.game) { try { S.game.destroy(); } catch (e) { /* уже остановлена */ } }
    S.game = null; S.gameBox = null; S.gameState = null; S.gameSession = null;
  }

  function startGameSession() {
    // Если база не ответит, игра всё равно идёт — просто результат останется только на телефоне.
    S.gameSession = sb.rpc('game_start').then(function (r) {
      if (r.error) return null;
      return typeof r.data === 'string' ? r.data : (firstRow(r.data) || null);
    }).catch(function () { return null; });
  }

  async function finishGameSession(res) {
    saveLocalBest(res.score);
    var pending = S.gameSession;
    S.gameSession = null;
    var id = pending ? await pending : null;
    if (!id) return { best: gameBest() };
    var r = await sb.rpc('game_finish', { p_session: id, p_score: res.score, p_hits: res.hits, p_perfects: res.perfects });
    if (r.error) return { best: gameBest() };
    var row = firstRow(r.data) || {};
    var balBefore = balance();
    await Promise.all([loadBoard(), loadPoints()]);
    if (S.view === 'game') fillBoard();
    var p = S.points || {};
    return {
      best: Math.max(gameBest(), row.best_all || 0), valid: row.valid,
      points: S.points ? Math.max(0, gainSince(balBefore)) : null,
      gameToday: p.game_today || 0
    };
  }

  // Во вкладке «Игры» разделы: «Соло» (Сектор и Зигзаг; дуэли выключены — duel.js не подключён), «Карты», «Настольные» (Домино) и «Казино».
  // «Казино» можно выключить целиком: app_settings.casino_enabled (сайт узнаёт из my_profile_extra → flags.casino).
  // «Ферма» спрятана (данные целы, farm.js не подключён). Выбор раздела запоминается на этом телефоне.
  // «Карты» открывает окошко с карточными играми: «Китайский дурак», «Покер» и «Верю — не верю».
  function casinoOn() { return !(S.extra && S.extra.flags && S.extra.flags.casino === false); }
  var CARD_GAMES = [['durak', 'Китайский дурак', '♣︎'], ['poker', 'Покер', '♠︎'], ['bluff', 'Верю — не верю', '♥︎']];
  function isCardGame(m) { return m === 'durak' || m === 'poker' || m === 'bluff'; }
  // «Соло» и «Карты» — кнопки с окошком выбора; остальные разделы открываются сразу.
  var SOLO_GAMES = [['sector', 'Сектор', '◎'], ['zigzag', 'Зигзаг', '⤳']];
  function isSoloGame(m) { return m === 'sector' || m === 'zigzag'; }
  // «Настольные» — тоже окошко выбора: Домино (значок — маленькая кость из domino.js), «Шпион», «Мафия» и «Одна карта».
  // Новые настольные игры включаются переключателями в базе (app_settings.shpion_enabled, mafia_enabled, one_card_enabled; админу видны всегда) — сайт узнаёт из board_flags.
  function boardOn(k) { return !!(S.boardFlags && S.boardFlags[k]); }
  async function loadBoardFlags() {
    try { var r = await sb.rpc('board_flags'); S.boardFlags = !r.error && r.data ? r.data : {}; } catch (e) { S.boardFlags = {}; }
  }
  var BOARD_ALL = [['domino', 'Домино', function () { return window.Domino && window.Domino.tile ? window.Domino.tile(56, { cls: 'ico-tile', label: '' }) : '▯'; }],
    ['shpion', 'Шпион', '🕵︎'], ['mafia', 'Мафия', '☾'], ['one_card', 'Одна карта', function () { return el('span', { class: 'oc-ico', 'aria-hidden': 'true', text: '1' }); }]];
  var BOARD_GAMES = [];
  function boardGames() {
    BOARD_GAMES.length = 0;
    BOARD_ALL.forEach(function (g) { if (g[0] === 'domino' || boardOn(g[0])) BOARD_GAMES.push(g); });
    return BOARD_GAMES;
  }
  function isBoardGame(m) { return m === 'domino' || m === 'shpion' || m === 'mafia' || m === 'one_card'; }
  var GAME_PICKS = {
    solo: { label: 'Соло-игры', list: SOLO_GAMES, is: isSoloGame, cls: 'cards-pick solo-pick' },
    cards: { label: 'Карточные игры', list: CARD_GAMES, is: isCardGame, cls: 'cards-pick' },
    board: { label: 'Настольные игры', list: BOARD_GAMES, is: isBoardGame, cls: 'cards-pick board-pick' }
  };
  function gameSwitch() {
    var items = [['solo', 'Соло'], ['cards', 'Карты'], ['board', 'Настольные'], ['casino', 'Казино']]
      .filter(function (x) { return x[0] !== 'casino' || casinoOn(); });
    var seg = el('div', { class: 'segment day-switch game-switch', role: 'group', 'aria-label': 'Какая игра', style: 'grid-template-columns: repeat(' + items.length + ', auto)' }, items.map(function (x) {
      var pick = GAME_PICKS[x[0]];
      return el('button', {
        type: 'button', 'aria-pressed': String(pick ? pick.is(S.gameMode) : S.gameMode === x[0]),
        'aria-expanded': pick ? String(S.gamePick === x[0]) : null, 'aria-haspopup': pick ? 'true' : null,
        'data-dismiss-trigger': pick ? 'game-pick' : null,
        onclick: function () {
          if (pick) { if (S.gameState === 'play') return; S.gamePick = S.gamePick === x[0] ? null : x[0]; render(); return; }
          S.gamePick = null; setGameMode(x[0]);
        }
      }, [x[1]]);
    }));
    var kids = [seg];
    boardGames();
    var open = S.gamePick && GAME_PICKS[S.gamePick];
    if (open) {
      // окошко закрывается нажатием мимо
      dismissible('game-pick', function () { if (S.gamePick) { S.gamePick = null; render(); } });
      kids.push(el('div', { class: open.cls, role: 'menu', 'aria-label': open.label, 'data-dismiss': 'game-pick' }, open.list.map(function (g) {
        return el('button', { type: 'button', role: 'menuitemradio', 'aria-pressed': String(S.gameMode === g[0]),
          onclick: function () { S.gamePick = null; if (S.gameMode === g[0]) render(); else setGameMode(g[0]); } },
          [typeof g[2] === 'function' ? el('span', { class: 'ico', 'aria-hidden': 'true' }, [g[2]()]) : el('span', { class: 'ico', 'aria-hidden': 'true', text: g[2] }), g[1]]);
      })));
    }
    return el('div', { class: 'game-switch-wrap' }, kids);
  }

  function setGameMode(mode) {
    if (S.gameMode === mode || S.gameState === 'play') return; // во время партии игру не переключаем
    S.gameMode = mode;
    try { localStorage.setItem('game-mode', mode); } catch (e) { /* без хранилища тоже работает */ }
    if (mode !== 'sector') stopGame();
    if (mode !== 'zigzag') stopZigzag();
    render();
    if (mode === 'domino') { if (window.Domino) window.Domino.enter(); }
    else if (mode === 'shpion') { if (window.Shpion) window.Shpion.enter(); }
    else if (mode === 'mafia') { if (window.Mafia) window.Mafia.enter(); }
    else if (mode === 'one_card') { if (window.OneCard) window.OneCard.enter(); }
    else if (mode === 'sector') { loadBoard().then(function () { if (S.view === 'game' && S.gameMode === 'sector') fillBoard(); }); if (window.Duels) window.Duels.enter(); }
    else if (mode === 'zigzag') loadZzBoard().then(zzBoardLoaded);
    else if (mode === 'durak') { if (window.Durak) window.Durak.enter(); }
    else if (mode === 'poker') { if (window.Poker) window.Poker.enter(); }
    else if (mode === 'bluff') { if (window.Bluff) window.Bluff.enter(); }
    else if (mode === 'casino') { if (window.Casino) window.Casino.enter(); }
    if (mode !== 'casino' && window.Casino) window.Casino.leave();
    if (mode !== 'sector' && window.Duels) window.Duels.leave();
    if (mode !== 'durak' && window.Durak) window.Durak.leave();
    if (mode !== 'poker' && window.Poker) window.Poker.leave();
    if (mode !== 'bluff' && window.Bluff) window.Bluff.leave();
    if (mode !== 'domino' && window.Domino) window.Domino.leave();
    if (mode !== 'shpion' && window.Shpion) window.Shpion.leave();
    if (mode !== 'mafia' && window.Mafia) window.Mafia.leave();
    if (mode !== 'one_card' && window.OneCard) window.OneCard.leave();
  }

  /* ----- «Зигзаг» ----- */
  // Партия заводится в базе при старте (zz_start), в конце база проверяет результат и зачисляет собранные монеты (zz_finish).
  function zzBestKey() { return 'zigzag-best:' + (S.userId || 'anon'); }
  function zzLocalBest() {
    try { return parseInt(localStorage.getItem(zzBestKey()), 10) || 0; } catch (e) { return 0; }
  }
  function zzServerBest() {
    var rows = S.zzBoard.all || [];
    for (var i = 0; i < rows.length; i++) if (rows[i].user_id === S.userId) return rows[i].best || 0;
    return 0;
  }
  function zzBest() { return Math.max(zzLocalBest(), zzServerBest()); }

  async function loadZzBoard() {
    var out = await Promise.all(['week', 'all'].map(function (p) { return sb.rpc('zz_leaderboard', { p_period: p }); }));
    if (!out[0].error) S.zzBoard.week = out[0].data || [];
    if (!out[1].error) S.zzBoard.all = out[1].data || [];
  }

  function zzBoardLoaded() {
    if (S.view !== 'game' || S.gameMode !== 'zigzag') return;
    fillBoard(null, 'zz');
    if (S.zz && S.zz.refreshBest) S.zz.refreshBest();
  }

  function startZzSession() {
    // Если база не ответит, игра всё равно идёт — просто результат останется только на телефоне.
    S.zzSession = sb.rpc('zz_start').then(function (r) {
      if (r.error) return null;
      return typeof r.data === 'string' ? r.data : (firstRow(r.data) || null);
    }).catch(function () { return null; });
  }

  async function finishZzSession(res) {
    try { if (res.score > zzLocalBest()) localStorage.setItem(zzBestKey(), String(res.score)); } catch (e) { /* без хранилища тоже работает */ }
    var pending = S.zzSession;
    S.zzSession = null;
    var id = pending ? await pending : null;
    if (!id) return { best: zzBest() };
    var r = await sb.rpc('zz_finish', { p_session: id, p_score: res.score, p_tiles: res.tiles, p_coins: res.coins });
    if (r.error) return { best: zzBest() };
    var row = firstRow(r.data) || {};
    await Promise.all([loadZzBoard(), loadPoints()]);
    if (S.view === 'game' && S.gameMode === 'zigzag') fillBoard(null, 'zz');
    return { best: Math.max(zzBest(), row.best_all || 0), valid: row.valid, coins: row.coins };
  }

  function stopZigzag() {
    if (!S.zz) return;
    try { S.zz.destroy(); } catch (e) { /* уже остановлена */ }
    S.zz = null; S.zzBox = null; S.gameState = null; S.zzSession = null;
  }
  function viewZigzag() {
    if (!S.zzBox && window.ZigzagGame) {
      S.zzBox = el('section', { class: 'sect game-sect', 'aria-label': 'Игра «Зигзаг»' });
      S.gameState = 'start';
      S.zz = window.ZigzagGame.mount(S.zzBox, {
        best: zzBest,
        onStart: startZzSession,
        onOver: finishZzSession,
        onStateChange: function (st) { if (st !== 'gone') S.gameState = st; }
      });
    }
    var game = S.zzBox || el('p', { class: 'empty', text: 'Игра не загрузилась. Обнови страницу.' });
    var board = el('section', { class: 'sect', id: 'zz-board' });
    fillBoard(board, 'zz');
    return [game, board];
  }

  function viewGame() {
    if (S.gameMode === 'casino' && !casinoOn()) S.gameMode = 'sector';
    if ((S.gameMode === 'shpion' || S.gameMode === 'mafia' || S.gameMode === 'one_card') && !boardOn(S.gameMode)) S.gameMode = 'domino';
    if (S.gameMode === 'one_card') {
      if (S.game) stopGame();
      stopZigzag();
      return [gameSwitch()].concat(window.OneCard ? window.OneCard.view() : [el('p', { class: 'empty', text: '«Одна карта» не загрузилась. Обнови страницу.' })]);
    }
    if (S.gameMode === 'mafia') {
      if (S.game) stopGame();
      stopZigzag();
      return [gameSwitch()].concat(window.Mafia ? window.Mafia.view() : [el('p', { class: 'empty', text: '«Мафия» не загрузилась. Обнови страницу.' })]);
    }
    if (S.gameMode === 'shpion') {
      if (S.game) stopGame();
      stopZigzag();
      return [gameSwitch()].concat(window.Shpion ? window.Shpion.view() : [el('p', { class: 'empty', text: '«Шпион» не загрузился. Обнови страницу.' })]);
    }
    if (S.gameMode === 'domino') {
      if (S.game) stopGame();
      stopZigzag();
      return [gameSwitch()].concat(window.Domino ? window.Domino.view() : [el('p', { class: 'empty', text: 'Домино не загрузилось. Обнови страницу.' })]);
    }
    if (S.gameMode === 'casino') {
      if (S.game) stopGame();
      stopZigzag();
      return [gameSwitch()].concat(window.Casino ? window.Casino.view() : [el('p', { class: 'empty', text: 'Казино не загрузилось. Обнови страницу.' })]);
    }
    if (S.gameMode === 'farm') {
      if (S.game) stopGame();
      stopZigzag();
      return [gameSwitch()].concat(window.Farm ? window.Farm.view() : [el('p', { class: 'empty', text: 'Ферма не загрузилась. Обнови страницу.' })]);
    }
    if (S.gameMode === 'zigzag') {
      if (S.game) stopGame();
      return [gameSwitch()].concat(viewZigzag());
    }
    if (S.gameMode === 'durak') {
      if (S.game) stopGame();
      stopZigzag();
      return [gameSwitch()].concat(window.Durak ? window.Durak.view() : [el('p', { class: 'empty', text: 'Дурак не загрузился. Обнови страницу.' })]);
    }
    if (S.gameMode === 'poker') {
      if (S.game) stopGame();
      stopZigzag();
      return [gameSwitch()].concat(window.Poker ? window.Poker.view() : [el('p', { class: 'empty', text: 'Покер не загрузился. Обнови страницу.' })]);
    }
    if (S.gameMode === 'bluff') {
      if (S.game) stopGame();
      stopZigzag();
      return [gameSwitch()].concat(window.Bluff ? window.Bluff.view() : [el('p', { class: 'empty', text: 'Игра не загрузилась. Обнови страницу.' })]);
    }
    stopZigzag();
    if (!S.gameBox && window.SectorGame) {
      S.gameBox = el('section', { class: 'sect game-sect', 'aria-label': 'Игра «Сектор»' });
      S.gameState = 'start';
      S.game = window.SectorGame.mount(S.gameBox, {
        best: gameBest,
        onStart: startGameSession,
        onOver: finishGameSession,
        onStateChange: function (st) { if (st !== 'gone') S.gameState = st; }
      });
    }
    if (window.Duels && window.Duels.isOpen()) return [gameSwitch(), window.Duels.screen()];
    var game = S.gameBox || el('p', { class: 'empty', text: 'Игра не загрузилась. Обнови страницу.' });
    var board = el('section', { class: 'sect', id: 'board' });
    fillBoard(board);
    return [gameSwitch(), game, window.Duels ? window.Duels.section() : null, board];
  }

  // Рейтинг: kind 'zz' — «Зигзаг», иначе «Сектор». Таблица одинаковая, отличается только последняя колонка.
  function boardOf(kind) {
    return kind === 'zz'
      ? { id: 'zz-board', data: S.zzBoard, period: S.zzBoardPeriod, set: function (p) { S.zzBoardPeriod = p; }, col: '🪙', field: 'coins' }
      : { id: 'board', data: S.board, period: S.boardPeriod, set: function (p) { S.boardPeriod = p; }, col: 'Perfect', field: 'perfects' };
  }

  function fillBoard(sect, kind) {
    var b = boardOf(kind);
    sect = sect || document.getElementById(b.id);
    if (!sect) return;
    var period = b.period;
    var seg = el('div', { class: 'segment', role: 'group', 'aria-label': 'За какое время' }, [['week', 'Неделя'], ['all', 'Всё время']].map(function (p) {
      return el('button', {
        type: 'button', text: p[1], 'aria-pressed': String(period === p[0]),
        onclick: function () { if (b.period !== p[0]) { b.set(p[0]); fillBoard(null, kind); } }
      });
    }));
    var rows = b.data[period];
    var body;
    if (!rows) body = el('p', { class: 'muted', text: 'Загружаю…' });
    else if (!rows.length) body = el('p', { class: 'empty', text: period === 'week'
      ? 'На этой неделе ещё никто не играл. Стань первым!'
      : 'Рекордов пока нет. Стань первым!' });
    else {
      var mine = null;
      body = el('div', { class: 'card table-wrap' }, [el('table', { class: 'board lb' }, [
        el('thead', null, [el('tr', null, [
          el('th', { scope: 'col', class: 'col-rank', text: '#' }),
          el('th', { scope: 'col', text: 'Кто' }),
          el('th', { scope: 'col', text: 'Очки' }),
          el('th', { scope: 'col', text: b.col })
        ])]),
        el('tbody', null, rows.map(function (r) {
          var me = r.user_id === S.userId;
          if (me) mine = r;
          // первые три места — свои медали (кружок с номером), дальше просто номер
          var medal = r.rank <= 3 ? el('span', { class: 'medal m' + r.rank, text: String(r.rank) }) : String(r.rank);
          return el('tr', { class: me ? 'me-row' : null }, [
            el('td', { class: 'col-rank' }, [medal]),
            el('th', { scope: 'row' }, [person(r.user_id, [
              avatar(r.display_name, r.color, true, r.avatar),
              el('span', { class: 'who-name' }, [el('span', { text: r.display_name })])
            ], { cls: 'who who-btn', label: 'Профиль: ' + r.display_name })]),
            el('td', { class: 'lb-score', text: String(r.best) }),
            el('td', { text: String(r[b.field]) })
          ]);
        }))
      ])]);
      var note = mine
        ? 'Твоё место: ' + mine.rank + ' из ' + rows.length
        : (period === 'week' ? 'Сыграй, чтобы попасть в рейтинг недели.' : 'Сыграй, чтобы попасть в рейтинг.');
      body = el('div', { class: 'stack tight' }, [body, el('p', { class: 'muted small', text: note })]);
    }
    sect.replaceChildren(
      el('h2', { text: 'Рейтинг' }),
      seg,
      body
    );
  }

  /* ----- архив ----- */

  // Архив открывается ссылкой внизу «Вопроса» или «Слова».
  function openArchive(kind) {
    S.archiveKind = kind;
    S.archiveFrom = kind === 'fill' ? 'fill' : 'today';
    switchTab('archive', 'left');
  }

  function viewArchive() {
    var back = S.archiveFrom || (S.archiveKind === 'fill' ? 'fill' : 'today');
    var seg = el('div', { class: 'back-row' }, [el('button', {
      type: 'button', class: 'link quiet back-link',
      text: '← ' + (back === 'fill' ? 'Слово дня' : 'Вопрос дня'),
      onclick: function () { switchTab(back, 'right'); }
    })]);
    var list = S.kd[S.archiveKind].archive;
    if (!list) return [seg, el('p', { class: 'muted', text: 'Загружаю…' })];
    if (!list.length) return [seg, el('p', { class: 'empty', text: S.archiveKind === 'fill'
      ? 'Здесь будут прошлые фразы и ваши варианты. Первая появится завтра'
      : 'Здесь будут прошлые вопросы и ответы на них. Первый появится завтра' })];
    seg.appendChild(el('button', { type: 'button', class: 'btn arch-date-btn', text: 'Выбрать дату', onclick: function () { openDayPicker(S.archiveKind); } }));
    var out = [seg];
    var picked = S.kd[S.archiveKind].picked;   // выбранный в календаре день — сверху, раскрыт; ниже список как раньше
    if (picked) {
      var it = archiveItem(picked, S.archiveKind);
      out.push(el('div', { class: 'arch-picked' }, [
        el('div', { class: 'arch-picked-h' }, [el('span', { class: 'lbl', text: 'Выбранный день' }),
          el('button', { type: 'button', class: 'link quiet', text: 'Убрать', onclick: function () { S.kd[S.archiveKind].picked = null; render(); } })]),
        it]));
      requestAnimationFrame(function () { it.open = true; });
    }
    out.push(el('div', { class: 'list' }, list.map(function (q) { return archiveItem(q, S.archiveKind); })));
    return out;
  }

  /* ----- Календарь «Выбрать дату» в истории (past_days / past_day) ----- */
  // Активны только прошедшие дни, когда был вопрос (или фраза); точкой отмечены дни с моим ответом.
  // Ответы выбранного дня — тем же запросом, что в обычной истории (видимость решает база).
  var MONTHS = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'];
  function isoDay(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  async function openDayPicker(kind) {
    var g = S.kd[kind];
    var ov = el('div', { class: 'kc-overlay pf-overlay md-overlay', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Выбрать дату' });
    var sheet = el('div', { class: 'pf md-sheet cal-sheet' });
    function close() { ov.remove(); if (!document.querySelector('.kc-overlay')) document.body.classList.remove('pf-lock'); document.removeEventListener('keydown', onKey); }
    function onKey(ev) { if (ev.key === 'Escape') close(); }
    ov.addEventListener('click', function (ev) { if (ev.target === ov) close(); });
    document.addEventListener('keydown', onKey);
    sheet.appendChild(el('p', { class: 'muted', text: 'Загружаю дни…' }));
    ov.appendChild(sheet); document.body.appendChild(ov); document.body.classList.add('pf-lock');
    try {
      if (!g.days) {
        var r = await sb.rpc('past_days', { p_kind: kind });
        if (r.error) throw r.error;
        g.days = {}; (r.data || []).forEach(function (x) { g.days[x.q_day] = { mine: !!x.mine }; });
      }
    } catch (e) { var m = el('p', { class: 'msg' }); showError(m, e); sheet.replaceChildren(m); return; }
    var keys = Object.keys(g.days).sort();
    if (!keys.length) { sheet.replaceChildren(el('p', { class: 'empty', text: 'Прошедших дней пока нет.' })); return; }
    var first = parseDay(keys[0]), last = parseDay(keys[keys.length - 1]);
    var cur = g.calMonth ? new Date(g.calMonth) : new Date(last.getFullYear(), last.getMonth(), 1);
    function paint() {
      var y = cur.getFullYear(), mo = cur.getMonth();
      var prevOk = new Date(y, mo, 1) > new Date(first.getFullYear(), first.getMonth(), 1);
      var nextOk = new Date(y, mo, 1) < new Date(last.getFullYear(), last.getMonth(), 1);
      var grid = el('div', { class: 'cal-grid', role: 'grid' }, ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'].map(function (w) { return el('span', { class: 'cal-wd', text: w }); }));
      var lead = (new Date(y, mo, 1).getDay() + 6) % 7, n = new Date(y, mo + 1, 0).getDate();
      for (var i = 0; i < lead; i++) grid.appendChild(el('span', { class: 'cal-empty' }));
      for (var d = 1; d <= n; d++) {
        var key = isoDay(new Date(y, mo, d)), info = g.days[key];
        grid.appendChild(el('button', { type: 'button', class: 'cal-day' + (info ? ' on' : '') + (info && info.mine ? ' mine' : ''), disabled: !info, text: String(d),
          'aria-label': d + ' ' + MONTHS[mo].toLowerCase() + (info ? (info.mine ? ', есть мой ответ' : '') : ', нет данных'),
          onclick: (function (k) { return function () { pick(k); }; })(key) }));
      }
      sheet.replaceChildren(
        el('button', { type: 'button', class: 'pf-close kc-close', 'aria-label': 'Закрыть', text: '×', onclick: close }),
        el('h2', { class: 'md-title', text: 'Выбрать дату' }),
        el('div', { class: 'cal-head' }, [
          el('button', { type: 'button', class: 'btn cal-nav', text: '‹', 'aria-label': 'Предыдущий месяц', disabled: !prevOk, onclick: function () { cur = new Date(y, mo - 1, 1); g.calMonth = cur.getTime(); paint(); } }),
          el('b', { text: MONTHS[mo] + ' ' + y }),
          el('button', { type: 'button', class: 'btn cal-nav', text: '›', 'aria-label': 'Следующий месяц', disabled: !nextOk, onclick: function () { cur = new Date(y, mo + 1, 1); g.calMonth = cur.getTime(); paint(); } })
        ]),
        grid,
        el('p', { class: 'muted small cal-note' }, [el('span', { class: 'cal-dot', 'aria-hidden': 'true' }), ' — есть мой ответ. Серые дни — без ' + (kind === 'fill' ? 'фразы.' : 'вопроса.')])
      );
    }
    async function pick(day) {
      try {
        var r = await sb.rpc('past_day', { p_kind: kind, p_day: day });
        if (r.error) throw r.error;
        var q = (r.data || [])[0];
        if (!q) throw new Error('Этот день недоступен.');
        g.picked = q;
        close();
        render();
        window.scrollTo({ top: 0, behavior: reduceMotion ? 'auto' : 'smooth' });
      } catch (e) { toast(describeError(e).text || 'Не получилось открыть день'); }
    }
    paint();
  }

  function archiveItem(q, kind) {
    var body = el('div', { class: 'day-body' });
    var d = el('details', { class: 'day' }, [
      el('summary', null, [
        el('div', { class: 'qhead' }, [
          el('span', { class: 'date', text: dayLabel(q.q_day) })
        ]),
        kind === 'fill' ? fillSentence(q.q_text, '', 'day-q') : el('span', { class: 'day-q', text: q.q_text })
      ]),
      body
    ]);
    d.addEventListener('toggle', async function () {
      if (!d.open || d.dataset.loaded) return;
      d.dataset.loaded = '1';
      body.replaceChildren(el('p', { class: 'muted', text: 'Загружаю…' }));
      try {
        var r = await sb.from('answers').select('id, user_id, body, created_at, profiles!answers_user_id_fkey(display_name, color, avatar)').eq('day', q.q_day).eq('kind', kind).order('created_at', { ascending: true });
        if (r.error) throw r.error;
        var more = await Promise.all([loadReactions(r.data), loadComments(r.data)]);
        var dayReactions = more[0], dayComments = more[1];
        var dayCR = await loadCommentReactions(dayComments);
        // имена людей не из моего списка — из базы (только тех, чей текст мне виден)
        await loadPeople([r.data, dayComments, dayReactions, dayCR]);
        r.data.forEach(function (a) { if ((!a.profiles || !a.profiles.display_name) && S.people && S.people[a.user_id]) a.profiles = S.people[a.user_id]; });
        var ctx = {
          kind: kind, prompt: q.q_text,
          reactions: function () { return dayReactions; }, comments: function () { return dayComments; }, creacts: function () { return dayCR; },
          changed: function () { if (!busy(body)) draw(); }
        };
        function draw() {
          body.replaceChildren();
          if (!r.data.length) body.appendChild(el('p', { class: 'muted', text: 'В этот день никто не ответил.' }));
          r.data.forEach(function (a) { body.appendChild(ansCard(a, ctx, 'div')); });
        }
        draw();
      } catch (e) {
        d.dataset.loaded = '';
        body.replaceChildren();
        var m = el('p', { class: 'msg' });
        showError(m, e);
        body.appendChild(m);
      }
    });
    return d;
  }

  /* ----- «Свой вопрос»: предложить вопрос, фразу для «Слова» или «Выбор» — бесплатно, на проверке не больше 5 сразу ----- */
  // Предложение уходит на проверку админу. Одобрил — выйдет одним из следующих (раньше обычных).
  // Автора не видно никому, если не включить «Показывать автора»: тогда у вышедшего вопроса — имя и аватарка.
  // Не подошло — монеты вернутся. Списывает и возвращает монеты только база, сайт лишь показывает.
  var SUG_LIMIT = 5;     // как в базе (suggest_question): столько предложений одного человека может ждать проверки
  function sugMinePending() { return (S.sug.mine || []).filter(function (x) { return x.s_status === 'pending'; }).length; }
  var SUG_KINDS = [['question', 'Вопрос'], ['fill', 'Слово'], ['poll', 'Выбор']];
  var SUG_STATUS = { pending: 'На проверке', approved: 'Одобрено', rejected: 'Не подошло' };
  function sugKindName(k) { return k === 'fill' ? 'Слово' : k === 'poll' ? 'Выбор' : 'Вопрос'; }

  // Кнопка в шапке карточки «Вопроса», «Слова» и «Выбора». У админа на ней — сколько предложений ждёт проверки.
  // Сколько предложений этого вида ждёт проверки (только для админа)
  function suggestBtn(kind) {
    return el('button', {
      type: 'button', class: 'sug-btn', 'aria-label': kind === 'fill' ? 'Предложить свою фразу' : 'Предложить свой вопрос',
      onclick: function (ev) { ev.stopPropagation(); openSuggest(kind); }
    }, [ico('plus'), 'Предложить']);
  }
  function openSuggest(kind) {
    S.sug.kind = kind;
    S.sug.from = S.view;
    switchTab('suggest', 'left');
  }

  async function loadSuggest() {
    var res = await Promise.all([sb.rpc('my_suggestions'), sb.rpc('is_admin'), sb.rpc('my_points')]);
    if (res[0].error) throw res[0].error;
    S.sug.mine = res[0].data || [];
    S.sug.admin = !res[1].error && res[1].data === true;
    applyPoints(res[2]);
    if (S.sug.admin) {
      var p = await sb.rpc('admin_suggestions');
      S.sug.pending = p.error ? [] : (p.data || []);
    }
  }
  // При запуске: админ ли я и сколько ждёт проверки. Если что-то не так — просто без значка.
  async function refreshSugBadge() {
    try {
      var a = await sb.rpc('is_admin');
      S.sug.admin = !a.error && a.data === true;
      if (!S.sug.admin) return;
      var p = await sb.rpc('admin_suggestions');
      if (!p.error) S.sug.pending = p.data || [];
      updateSugBadge();
    } catch (e) { /* не страшно */ }
  }
  // Сколько ждёт проверки — на кнопке «Админ» в Профиле и на переключателе страницы «Админ»
  function updateSugBadge() {
    var n = S.sug.admin ? (S.sug.pending || []).length : 0;
    var b = document.getElementById('adm-badge');
    if (b) { b.textContent = String(n); b.hidden = !n; }
    var a = document.getElementById('adm-sug');
    if (a) fillAdmSug(a);
  }
  // Поле для текста предложения: не растягивается рукой, а само подстраивает высоту под текст
  function autoGrow(ta) {
    function fit() { ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 2 + 'px'; }
    ta.classList.add('ta-auto');
    ta.addEventListener('input', fit);
    requestAnimationFrame(fit);
    return ta;
  }

  // Та же чистка, что в базе: лишние пробелы убираем (и пробел перед точкой или запятой), «____» превращаем в ___.
  function sugClean(t) { return String(t || '').trim().replace(/\s+/g, ' ').replace(/ ([.,!?…:;»)])/g, '$1'); }
  function sugCheck(k, d) {
    var t = sugClean(k === 'poll' ? d.poll.text : d[k]);
    if (k === 'fill') {
      t = t.replace(/_{2,}/g, '___');
      var blanks = t.split('___').length - 1;
      if (blanks !== 1) return { err: blanks ? 'Пропуск нужен ровно один.' : 'Поставь пропуск ___ — туда друзья впишут слово.' };
    }
    if (t.length < 5) return { err: 'Слишком коротко: нужно хотя бы 5 символов.' };
    if (t.length > 200) return { err: 'Слишком длинно: не больше 200 символов.' };
    var opts = null;
    if (k === 'poll') {
      opts = d.poll.opts.map(sugClean);
      if (opts.some(function (o) { return !o; })) return { err: 'Заполни все 4 варианта.' };
      var low = opts.map(function (o) { return o.toLowerCase(); });
      if (low.some(function (o, i) { return low.indexOf(o) !== i; })) return { err: 'Варианты не должны повторяться.' };
    }
    return { text: t, options: opts };
  }

  function viewSuggest() {
    var from = S.sug.from || 'today';
    var back = el('div', { class: 'back-row' }, [el('button', {
      type: 'button', class: 'link quiet back-link',
      text: '← ' + (TITLES[from] || 'Вопрос дня'),
      onclick: function () { switchTab(from, 'right'); }
    })]);
    var form = el('section', { class: 'sect', id: 'sug-form' });
    fillSugForm(form);
    var out = [back, form];
    var mine = el('section', { class: 'sect', id: 'sug-mine' });
    fillSugMine(mine);
    out.push(mine);
    return out;
  }

  function fillSugForm(sect) {
    var k = S.sug.kind, d = S.sug.drafts;
    sect.replaceChildren();
    // Вид (Вопрос / Слово / Выбор) переключает и форму, и списки ниже: видно только предложения этого вида
    var seg = el('div', { class: 'segment three', role: 'group', 'aria-label': 'Что предложить' }, SUG_KINDS.map(function (x) {
      var n = 0;   // счётчики «ждут проверки» — на странице «Админ»
      return el('button', {
        type: 'button', 'aria-pressed': String(k === x[0]), 'aria-label': n ? x[1] + ', ждут проверки: ' + n : null,
        onclick: function () {
          if (S.sug.kind === x[0]) return;
          S.sug.kind = x[0];
          fillSugForm(sect);
          var m = document.getElementById('sug-mine'); if (m) fillSugMine(m);
          var adm = document.getElementById('sug-admin'); if (adm) fillSugAdmin(adm);
        }
      }, [x[1], n ? el('span', { class: 'seg-badge', 'aria-hidden': 'true', text: String(n) }) : null]);
    }));
    var msg = el('p', { class: 'msg', role: 'status' });
    var btn = el('button', { type: 'submit', class: 'btn primary', text: 'Предложить' });
    var full = sugMinePending() >= SUG_LIMIT;
    var fields = [];
    var main, preview = null, counter = el('span', { class: 'count' });

    if (k === 'poll') {
      main = el('input', { type: 'text', maxlength: 200, autocomplete: 'off', autocapitalize: 'off', 'data-cap': '1', 'aria-label': 'Вопрос' });
      main.value = d.poll.text;
      main.addEventListener('input', function () { d.poll.text = main.value; sync(); });
      var box = el('div', { class: 'sug-opts' });
      d.poll.opts.forEach(function (v, i) {
        var o = el('input', { type: 'text', maxlength: 60, autocomplete: 'off', autocapitalize: 'off', 'data-cap': '1', 'aria-label': 'Вариант ' + (i + 1), placeholder: 'Вариант ' + (i + 1) });
        o.value = v;
        o.addEventListener('input', function () { d.poll.opts[i] = o.value; });
        box.appendChild(o);
      });
      fields.push(el('div', { class: 'field' }, [el('span', { class: 'lbl', text: 'Вопрос' }), main]));
      fields.push(el('div', { class: 'field' }, [el('span', { class: 'lbl', text: '4 варианта' }), box]));
    } else {
      var isFill = k === 'fill';
      main = autoGrow(el('textarea', { rows: 3, maxlength: 200, autocapitalize: 'off', 'data-cap': '1',
        'aria-label': isFill ? 'Фраза с пропуском' : 'Твой вопрос' }));
      main.value = d[k];
      main.addEventListener('input', function () { d[k] = main.value; sync(); });
      fields.push(el('div', { class: 'field' }, [el('span', { class: 'lbl', text: isFill ? 'Фраза с пропуском' : 'Твой вопрос' }), main]));
      if (isFill) {
        preview = el('div', { class: 'sug-preview', 'aria-live': 'polite' });
        fields.push(el('div', { class: 'row' }, [el('button', { type: 'button', class: 'btn', text: 'Вставить пропуск ___', onclick: insertBlank })]));
        fields.push(preview);
      }
    }

    // Пропуск ставим туда, где курсор, и сами добавляем пробелы вокруг.
    function insertBlank() {
      var v = main.value;
      var a = typeof main.selectionStart === 'number' ? main.selectionStart : v.length;
      var b = typeof main.selectionEnd === 'number' ? main.selectionEnd : v.length;
      var before = v.slice(0, a), after = v.slice(b);
      var ins = (before && !/\s$/.test(before) ? ' ' : '') + '___' + (!/^[\s.,!?…:;)»]/.test(after) ? ' ' : '');
      main.value = before + ins + after;
      var pos = (before + ins).length;
      main.focus();
      try { main.setSelectionRange(pos, pos); } catch (e) { /* ничего */ }
      d.fill = main.value;
      sync();
    }

    function sync() {
      var len = sugClean(main.value).length;
      counter.textContent = len + ' / 200';
      if (preview) {
        var t = sugClean(main.value).replace(/_{2,}/g, '___');
        preview.replaceChildren(t.indexOf('___') >= 0
          ? fillSentence(t, '', 'sug-ptext')
          : el('p', { class: 'muted small', text: 'Здесь будет видно, как фраза выглядит для друзей.' }));
      }
    }
    sync();

    var form = el('form', {
      class: 'card stack tight',
      onsubmit: async function (ev) {
        ev.preventDefault();
        var c = sugCheck(k, d);
        if (c.err) { showMsg(msg, 'err', c.err); return; }
        btn.disabled = true;
        showMsg(msg, '', 'Отправляю…');
        try {
          var r = await sb.rpc('suggest_question', { p_kind: k, p_text: c.text, p_options: c.options, p_show_author: !!S.sug.showAuthor });
          if (r.error) throw r.error;
          var row = firstRow(r.data);
          if (row) setBalance(Number(row.s_balance));
          if (k === 'poll') d.poll = { text: '', opts: ['', '', '', ''] }; else d[k] = '';
          try { await loadSuggest(); } catch (e) { /* список обновится в следующий раз */ }
          if (S.view !== 'suggest') return;
          fillSugForm(sect);
          var m = document.getElementById('sug-mine'); if (m) fillSugMine(m);
          var adm = document.getElementById('sug-admin'); if (adm) fillSugAdmin(adm);
          toast('Отправлено на проверку');
        } catch (e) {
          showError(msg, e);
          btn.disabled = false;
        }
      }
    }, fields.concat([
      authorSwitch(),
      el('div', { class: 'row between' }, [btn, counter]),
      full ? el('p', { class: 'hint-line', text: 'На проверке уже ' + SUG_LIMIT + ' твоих предложений — новое можно после проверки.' }) : null,
      msg
    ]));
    if (full) btn.disabled = true;

    sect.appendChild(seg);
    sect.appendChild(form);
    sect.appendChild(el('ul', { class: 'sug-rules' }, [
      el('li', { text: 'Одобренное выйдет одним из следующих. Автора видно, только если включить «Показывать автора».' }),
      el('li', { text: 'Бесплатно, а за одобренное — +20 🪙. Ждать проверки могут до ' + SUG_LIMIT + ' твоих предложений сразу.' })
    ]));
  }

  // Переключатель «Показывать автора» (запоминается на телефоне). Включён — под вышедшим вопросом будет имя и аватарка.
  function authorSwitch() {
    var hint = el('span', { class: 'sug-author-h' });
    var b = el('button', { type: 'button', class: 'sug-author', role: 'switch' }, [
      el('span', { class: 'sw-track', 'aria-hidden': 'true' }, [el('span', { class: 'sw-knob' })]),
      el('span', { class: 'sug-author-t' }, [el('span', { class: 'sug-author-l', text: 'Показывать автора' }), hint])
    ]);
    function sync() {
      b.setAttribute('aria-checked', String(!!S.sug.showAuthor));
      hint.textContent = S.sug.showAuthor ? 'Под вопросом будет твоё имя и аватарка' : 'Никто не узнает, что это ты';
    }
    b.addEventListener('click', function () {
      S.sug.showAuthor = !S.sug.showAuthor;
      try { localStorage.setItem('sug-author', S.sug.showAuthor ? '1' : '0'); } catch (e) { /* не страшно */ }
      sync();
    });
    sync();
    return b;
  }

  function fillSugMine(sect) {
    sect.replaceChildren(el('h2', { text: 'Мои предложения' }));
    if (S.sug.err) {
      var m = el('p', { class: 'msg' });
      showError(m, S.sug.err);
      sect.appendChild(m);
      return;
    }
    if (!S.sug.mine) { sect.appendChild(el('p', { class: 'muted', text: 'Загружаю…' })); return; }
    var list = S.sug.mine.filter(function (x) { return x.s_kind === S.sug.kind; });
    if (!list.length) { sect.appendChild(el('p', { class: 'empty', text: S.sug.kind === 'fill' ? 'Здесь будут твои фразы для «Слова» и их статус.'
      : S.sug.kind === 'poll' ? 'Здесь будут твои «Выборы» и их статус.' : 'Здесь будут твои вопросы и их статус.' })); return; }
    sect.appendChild(el('ul', { class: 'list' }, list.map(function (s) {
      return el('li', { class: 'card sug-item' }, [
        el('div', { class: 'sug-head' }, [
          el('span', { class: 'sug-kind', text: sugKindName(s.s_kind) }),
          el('span', { class: 'sug-st st-' + s.s_status, text: SUG_STATUS[s.s_status] || s.s_status })
        ]),
        s.s_kind === 'fill' ? fillSentence(s.s_text, '', 'sug-text') : el('p', { class: 'sug-text', text: s.s_text }),
        s.s_kind === 'poll' && Array.isArray(s.s_options) ? el('p', { class: 'sug-optline', text: s.s_options.join(' · ') }) : null,
        s.s_show_author ? el('p', { class: 'sug-note sug-with', text: 'С автором: будет видно твоё имя' }) : null,
        s.s_status === 'rejected' ? el('p', { class: 'sug-note', text: 'Монеты вернулись на баланс' }) : null
      ]);
    })));
  }

  // Очередь на проверку (видит только админ). Текст и варианты можно поправить перед «Одобрить».
  // Видно только предложения выбранного вида (Вопрос / Слово / Выбор); сколько ждёт у других видов — на переключателе.
  /* ----- Страница «Админ» (только админу; права проверяет база: is_admin внутри каждой функции) ----- */
  // Сюда собраны входы, которые раньше были разбросаны: проверка «Своих вопросов» (была на странице «Свой вопрос»
  // и значком во вкладке «Вопрос»), «Проверить паки» (низ Коллекции), тестовые комнаты с ботами (чип в форме комнаты).
  function adminButton() {
    var n = (S.sug.pending || []).length;
    var badge = el('span', { class: 'seg-badge adm-badge', id: 'adm-badge', text: String(n), title: 'Ждут проверки' });
    badge.hidden = !n;
    return el('button', { type: 'button', class: 'btn mod-link adm-link', onclick: function () { go('admin'); } }, ['Админ', badge]);
  }
  // Разделы страницы «Админ» (с 02.12.2026 сюда же перенесена «Модерация»). Деления по ролям на экране нет —
  // права проверяет база: is_admin (вопросы, паки, тестовые комнаты), is_moderator (жалобы, журнал, приглашения).
  var ADM_TABS = [['sug', 'Свои вопросы'], ['news', 'Что нового'], ['packs', 'Паки'], ['test', 'Тестовые комнаты'], ['reports', 'Жалобы'], ['log', 'Журнал решений'], ['invites', 'Приглашения']];
  function admTab() {
    var t = S.admTab;
    if (!t) { try { t = localStorage.getItem('adm-tab'); } catch (e) { t = null; } }
    return ADM_TABS.some(function (x) { return x[0] === t; }) ? t : 'sug';
  }
  function viewAdmin() {
    var back = el('div', { class: 'back-row' }, [el('button', {
      type: 'button', class: 'link quiet back-link', text: '← Профиль', onclick: function () { switchTab('profile', 'right'); }
    })]);
    if (S.sug.err) { var em = el('p', { class: 'msg' }); showError(em, S.sug.err); return [back, em]; }
    if (!S.sug.mine) return [back, el('p', { class: 'muted', text: 'Загружаю…' })];
    if (!S.sug.admin && !(S.mod && S.mod.moderator)) return [back, el('p', { class: 'empty', text: 'Эта страница — только для админа.' })];
    var tab = admTab();
    var n = (S.sug.pending || []).length;
    var tabs = el('div', { class: 'adm-tabs', role: 'tablist', 'aria-label': 'Разделы админа' }, ADM_TABS.map(function (x) {
      return el('button', { type: 'button', role: 'tab', class: 'adm-tab', 'aria-selected': String(tab === x[0]), onclick: function () {
        S.admTab = x[0]; try { localStorage.setItem('adm-tab', x[0]); } catch (e) { /* ничего */ }   // нажал на открытый раздел — он обновится
        render();
      } }, [x[1], x[0] === 'sug' && n ? el('span', { class: 'seg-badge', 'aria-hidden': 'true', text: String(n) }) : null]);
    }));
    var body;
    if (tab === 'sug') {
      body = el('section', { class: 'sect', id: 'adm-sug' });
      fillAdmSug(body);
    } else if (tab === 'news') {
      body = !S.sug.admin ? el('p', { class: 'empty', text: 'Записи «Что нового» ведёт админ.' })
        : window.WhatsNew && window.WhatsNew.adminSection ? window.WhatsNew.adminSection() : el('p', { class: 'empty', text: 'Раздел не загрузился. Обнови страницу.' });
    } else if (tab === 'packs') {
      body = el('section', { class: 'card stack adm-card' }, [
        el('h3', { class: 'md-sub', text: 'Проверить паки' }),
        el('p', { class: 'muted', text: 'Коллекция в режиме проверки: подарок, покупка и открытие паков понарошку — монеты и карточки не меняются.' }),
        el('div', { class: 'row' }, [el('button', { type: 'button', class: 'btn', text: 'Открыть проверку паков', onclick: function () {
          if (window.Collection && window.Collection.preview) window.Collection.preview();
          go('cards');
        } })])
      ]);
    } else if (tab === 'test') {
      var gameBtn = function (text, mode, mod) {
        return el('button', { type: 'button', class: 'btn', text: text, onclick: function () {
          if (window[mod] && window[mod].testRoom) window[mod].testRoom();
          if (window.AppAPI && window.AppAPI.openGame) window.AppAPI.openGame(mode);
        } });
      };
      body = el('section', { class: 'card stack adm-card' }, [
        el('h3', { class: 'md-sub', text: 'Тестовые комнаты с ботами' }),
        el('p', { class: 'muted', text: 'Видны только тебе, без ставки и уведомлений. Откроется форма новой комнаты в тестовом режиме.' }),
        el('div', { class: 'row co-play-acts' }, [gameBtn('Дурак', 'durak', 'Durak'), gameBtn('Покер', 'poker', 'Poker'), gameBtn('Верю — не верю', 'bluff', 'Bluff'), gameBtn('Домино', 'domino', 'Domino'), gameBtn('Шпион', 'shpion', 'Shpion'), gameBtn('Мафия', 'mafia', 'Mafia'), gameBtn('Одна карта', 'one_card', 'OneCard')])
      ]);
    } else {
      body = window.Moderation && window.Moderation.section ? window.Moderation.section(tab) : el('p', { class: 'empty', text: 'Раздел не загрузился. Обнови страницу.' });
    }
    return [back, el('h2', { class: 'sect-title', text: 'Админ' }), tabs, body];
  }
  // «Свои вопросы» на проверке: переключатель Вопрос / Слово / Выбор со счётчиками и список
  function fillAdmSug(sect) {
    var k = S.sug.admKind || 'question';
    var seg = el('div', { class: 'segment three', role: 'group', 'aria-label': 'Что проверить' }, SUG_KINDS.map(function (x) {
      var n = (S.sug.pending || []).filter(function (p) { return p.s_kind === x[0]; }).length;
      return el('button', {
        type: 'button', 'aria-pressed': String(k === x[0]), 'aria-label': n ? x[1] + ', ждут проверки: ' + n : null,
        onclick: function () { if (S.sug.admKind === x[0]) return; S.sug.admKind = x[0]; fillAdmSug(sect); }
      }, [x[1], n ? el('span', { class: 'seg-badge', 'aria-hidden': 'true', text: String(n) }) : null]);
    }));
    var list = el('div', { id: 'sug-admin' });
    fillSugAdmin(list);
    sect.replaceChildren(el('h2', { text: '«Свои вопросы» на проверке' }), seg, list);
  }

  function fillSugAdmin(sect) {
    var k = S.sug.admKind || 'question';
    var list = (S.sug.pending || []).filter(function (x) { return x.s_kind === k; });
    sect.replaceChildren(el('h2', { text: 'Ждут проверки' + (list.length ? ' · ' + list.length : '') }));
    if (!list.length) { sect.appendChild(el('p', { class: 'muted small', text: k === 'fill' ? 'Новых фраз нет.' : k === 'poll' ? 'Новых «Выборов» нет.' : 'Новых вопросов нет.' })); return; }
    sect.appendChild(el('ul', { class: 'list' }, list.map(function (s) { return sugReviewCard(s, sect); })));
  }

  function sugReviewCard(s, sect) {
    var k = s.s_kind, isPoll = k === 'poll';
    var ta = autoGrow(el('textarea', { rows: 1, maxlength: 200, 'aria-label': 'Текст' }));
    ta.value = s.s_text;
    var opts = (isPoll && Array.isArray(s.s_options) ? s.s_options : []).map(function (v, i) {
      var o = el('input', { type: 'text', maxlength: 60, autocomplete: 'off', 'aria-label': 'Вариант ' + (i + 1) });
      o.value = v;
      return o;
    });
    var msg = el('p', { class: 'msg', role: 'status' });
    var ok = el('button', { type: 'button', class: 'btn primary', text: 'Одобрить', onclick: function () { act(true); } });
    var no = el('button', { type: 'button', class: 'btn', text: 'Отклонить' });
    // Отклонить — в два нажатия, чтобы не промахнуться.
    var armed = false, timer = null;
    no.addEventListener('click', function () {
      if (!armed) {
        armed = true; no.textContent = 'Точно отклонить?'; no.classList.add('danger');
        timer = setTimeout(function () { armed = false; no.textContent = 'Отклонить'; no.classList.remove('danger'); }, 3000);
        return;
      }
      clearTimeout(timer);
      act(false);
    });
    async function act(approve) {
      ok.disabled = true; no.disabled = true;
      showMsg(msg, '', approve ? 'Одобряю…' : 'Отклоняю…');
      try {
        var r = await sb.rpc('admin_review_suggestion', {
          p_id: s.s_id, p_approve: approve,
          p_text: approve ? ta.value : null,
          p_options: approve && isPoll ? opts.map(function (o) { return o.value; }) : null
        });
        if (r.error) throw r.error;
        S.sug.pending = (S.sug.pending || []).filter(function (x) { return x.s_id !== s.s_id; });
        toast(approve ? (isPoll ? 'Одобрено — с завтра будет дополнительным «Выбором»' : 'Одобрено — встало в очередь') : 'Отклонено, монеты вернулись');
        fillSugAdmin(sect);
        updateSugBadge();
        var f = document.getElementById('sug-form'); if (f) fillSugForm(f);   // цифры на переключателе
        // своё предложение тоже могло поменять статус
        var mr = await sb.rpc('my_suggestions');
        if (!mr.error) { S.sug.mine = mr.data || []; var m = document.getElementById('sug-mine'); if (m) fillSugMine(m); }
        loadPoints();
      } catch (e) {
        showError(msg, e);
        ok.disabled = false; no.disabled = false;
        armed = false; no.textContent = 'Отклонить'; no.classList.remove('danger');
      }
    }
    return el('li', { class: 'card sug-item' }, [
      el('div', { class: 'sug-head' }, [
        el('span', { class: 'sug-kind', text: sugKindName(k) }),
        el('span', { class: 'sug-date', text: fmtLong.format(new Date(s.s_created)) })
      ]),
      ta,
      isPoll ? el('div', { class: 'sug-opts' }, opts) : null,
      s.s_show_author ? el('p', { class: 'sug-note sug-with', text: 'Автор попросил показать имя — будет видно у вопроса' }) : null,
      el('div', { class: 'row' }, [ok, no]),
      msg
    ]);
  }

  /* ----- профиль ----- */

  /* ----- Своя картинка: загрузить / вернуть стандартную (сохраняется сразу, без «Сохранить») ----- */
  // Картинку (JPEG, PNG, WebP; исходник до 10 МБ) телефон обрезает до квадрата по центру, уменьшает до 256×256 и перекодирует —
  // так стираются данные съёмки (где и чем снято). Принимает файл Edge Function avatar: ещё раз проверяет тип и размер.
  // AV_MAX — исходное фото на телефоне (до 10 МБ); на сервер уходит уменьшенный файл, сервер принимает до 2 МБ
  var AV_TYPES = ['image/jpeg', 'image/png', 'image/webp'], AV_MAX = 10 * 1024 * 1024, AV_SIDE = 256;
  async function avLoadStatus() {
    var r = await sb.rpc('avatar_status');
    if (r.error) throw r.error;
    S.avStatus = r.data || {};
    return S.avStatus;
  }
  function avSquare(file) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file), img = new Image();
      img.onload = function () {
        try {
          var w = img.naturalWidth, h = img.naturalHeight, side = Math.min(w, h);
          if (!side) throw new Error('avatar_bad_type');
          var c = document.createElement('canvas'); c.width = AV_SIDE; c.height = AV_SIDE;
          var g = c.getContext('2d'); g.imageSmoothingQuality = 'high';
          g.drawImage(img, (w - side) / 2, (h - side) / 2, side, side, 0, 0, AV_SIDE, AV_SIDE);
          URL.revokeObjectURL(url);
          c.toBlob(function (b) {
            if (b && b.type === 'image/webp') return resolve(b);
            c.toBlob(function (j) { j ? resolve(j) : reject(new Error('avatar_bad_type')); }, 'image/jpeg', 0.9);   // старые Safari не умеют WebP
          }, 'image/webp', 0.88);
        } catch (e) { URL.revokeObjectURL(url); reject(e); }
      };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('avatar_bad_type')); };
      img.src = url;
    });
  }
  async function avUpload(file) {
    if (!file || AV_TYPES.indexOf(file.type) < 0) throw new Error('avatar_bad_type');
    if (file.size > AV_MAX) throw new Error('avatar_too_big');
    var blob = await avSquare(file);
    var ss = await sb.auth.getSession();
    var tok = ss && ss.data && ss.data.session && ss.data.session.access_token;
    if (!tok) throw new Error('not_signed_in');
    var res = await fetch(CFG.SUPABASE_URL + '/functions/v1/avatar', {
      method: 'POST', body: blob, cache: 'no-store',
      headers: { Authorization: 'Bearer ' + tok, apikey: CFG.SUPABASE_KEY, 'Content-Type': blob.type }
    });
    var j = await res.json().catch(function () { return {}; });
    if (!res.ok || !j.path) throw new Error(j.error || 'avatar_store_failed');
    return j;
  }
  function avCustomBox(onChange) {
    var box = el('div', { class: 'av-own' });
    var msg = el('p', { class: 'msg', role: 'status' });
    var input = el('input', { type: 'file', accept: AV_TYPES.join(','), hidden: true });
    function fill() {
      var st = S.avStatus;
      if (!st) { box.replaceChildren(el('p', { class: 'muted small', text: 'Своя картинка: загружаю…' })); return; }
      var restricted = S.mod && S.mod.restricted;
      var up = el('button', { type: 'button', class: 'btn' + (st.path ? '' : ' primary'), text: st.path ? 'Заменить картинку' : 'Загрузить свою картинку',
        disabled: !st.can_upload, onclick: function () { input.click(); } });
      var reset = st.path ? el('button', { type: 'button', class: 'btn quiet-btn', text: 'Вернуть стандартную', onclick: async function (ev) {
        ev.currentTarget.disabled = true; showMsg(msg, '', 'Убираю…');
        try {
          var r = await sb.rpc('avatar_reset'); if (r.error) throw r.error;
          avForget(S.userId); await avLoadStatus(); toast('Стандартная аватарка'); onChange();
        } catch (e) { showError(msg, e); ev.currentTarget.disabled = false; }
      } }) : null;
      var why = st.why === 'restricted' || restricted ? 'Аккаунт ограничен модератором: свою картинку загрузить нельзя.'
        : st.why === 'avatar_banned' ? 'Модератор убрал картинку: новую можно загрузить ' + (st.ban_until ? 'после ' + fmtWhen(st.ban_until) : 'позже') + '.'
        : st.why === 'avatar_limit' ? 'Сегодня уже ' + st.per_day + ' смены картинки. Следующая — ' + (st.next_at ? fmtWhen(st.next_at) : 'завтра') + '.'
        : 'JPEG, PNG или WebP до 10 МБ. Обрежем до квадрата и уменьшим, данные съёмки сотрём. Смен сегодня осталось: ' + st.left + ' из ' + st.per_day + '.';
      var cur = st.path ? avTag(avatar(S.profile.display_name, S.profile.color, false, S.profile.avatar), S.userId) : null;
      if (cur) cur.classList.add('av-own-pic');
      box.replaceChildren.apply(box, [
        el('div', { class: 'av-own-row' }, [cur, el('div', { class: 'av-own-acts' }, [up, reset].filter(Boolean))].filter(Boolean)),
        el('p', { class: 'muted small av-own-note', text: why }),
        st.path ? el('p', { class: 'muted small', text: 'Сейчас стоит своя картинка — смайлик ниже будет виден после «Вернуть стандартную».' }) : null,
        input, msg].filter(Boolean));
    }
    input.addEventListener('change', async function () {
      var f = input.files && input.files[0]; input.value = '';
      if (!f) return;
      Array.prototype.forEach.call(box.querySelectorAll('button'), function (b) { b.disabled = true; });
      showMsg(msg, '', 'Загружаю…');
      try { await avUpload(f); avForget(S.userId); await avLoadStatus(); toast('Аватарка обновлена'); onChange(); }
      catch (e) { try { await avLoadStatus(); } catch (e2) { /* ничего */ } fill(); showError(msg, e); }
    });
    fill();
    if (!S.avStatus) avLoadStatus().then(fill, function (e) { box.replaceChildren(msg); showError(msg, e); });
    return box;
  }
  function fmtWhen(iso) {
    try { return new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }).format(new Date(iso)); } catch (e) { return ''; }
  }

  function emojiPicker(current, initial, onPick) {
    var box = el('div', { class: 'emojis', role: 'radiogroup', 'aria-label': 'Аватарка' });
    // если у человека смайлик, которого нет в списке, он всё равно виден и отмечен — первым
    var list = current && EMOJIS.indexOf(current) < 0 ? [current].concat(EMOJIS) : EMOJIS;
    [null].concat(list).forEach(function (e, i) {
      box.appendChild(el('button', {
        type: 'button', class: 'emoji-opt' + (e ? '' : ' letter'), role: 'radio',
        'aria-checked': String((current || null) === e),
        'aria-label': e ? 'эмодзи ' + e : 'без эмодзи, первая буква имени',
        text: e || initial,
        onclick: function () {
          onPick(e);
          Array.prototype.forEach.call(box.children, function (x, j) { x.setAttribute('aria-checked', String(j === i)); });
        }
      }));
    });
    return box;
  }

  // Окошко выбора в профиле. Открывая, добавляем шаг в историю браузера —
  // тогда кнопка «Назад» на телефоне закрывает окошко, а не уводит со страницы.
  var setPopHist = false;
  // Своя палитра закрыта без «Готово» — вернуть цвет, который был до неё.
  function cancelMix() {
    if (S.profileOpen === 'mix' && S.profileCancelMix) S.profileCancelMix();
    S.profileCancelMix = null;
  }
  function openSetPop(key) {
    cancelMix();
    S.profileOpen = key;
    if (!setPopHist) { try { history.pushState({ setPop: 1 }, ''); setPopHist = true; } catch (e) { /* без истории тоже работает */ } }
    if (S.profilePaint) S.profilePaint();
  }
  function closeSetPop() {
    cancelMix();
    S.profileOpen = null;
    if (S.profilePaint) S.profilePaint();
    if (setPopHist) { setPopHist = false; try { history.back(); } catch (e) { /* ничего */ } }
  }
  window.addEventListener('popstate', function () {
    if (!setPopHist) return;
    setPopHist = false;
    cancelMix();
    S.profileOpen = null;
    if (S.profilePaint) S.profilePaint();
  });

  function viewProfile() {
    var color = safeColor(S.profile.color);
    var emoji = S.profile.avatar || null;
    var zodiac = S.profile.zodiac || null;
    var initial = (Array.from(String(S.profile.display_name || '?'))[0] || '?').toUpperCase();
    var name = el('input', { type: 'text', id: 'pname', maxlength: 40, autocapitalize: 'words', autocomplete: 'nickname', required: true });

    // Аватарка, цвет и знак зодиака — три кнопки в ряд. По нажатию под ними раскрывается выбор
    // (открыт только один); после выбора он закрывается сам. Изменения сохраняются кнопкой «Сохранить».
    // Какой выбор открыт, хранится в S.profileOpen: так он не закрывается, когда профиль перерисовывается
    // (например, догрузились данные). Из «Гороскопа» можно прийти сразу к выбору знака.
    // Выбор открывается в маленьком окошке поверх профиля — ничего ниже не сдвигается.
    var panel = el('div', { class: 'set-pop', id: 'set-panel', role: 'dialog' });
    var back = el('div', { class: 'set-back', onclick: function () { closeSetPop(); } }); // нажатие мимо окошка закрывает его
    function setBtn(key, id) {
      return el('button', { type: 'button', class: 'set-btn', id: id || null, 'aria-controls': 'set-panel', 'aria-haspopup': 'dialog',
        onclick: function () { if (S.profileOpen === key || (key === 'color' && S.profileOpen === 'mix')) closeSetPop(); else openSetPop(key); } });
    }
    var bAvatar = setBtn('avatar'), bColor = setBtn('color'), bZodiac = setBtn('zodiac', 'zodiac-field');
    var setRow = el('div', { class: 'set-row' }, [bAvatar, bColor, bZodiac]);
    var setWrap = el('div', { class: 'set-wrap' }, [setRow, back, panel]);
    function picked() { closeSetPop(); }
    S.profilePaint = function () { paint(); };
    function paint() {
      var z = zodiacOf(zodiac);
      var dot = el('i'); dot.style.setProperty('--c', color);
      bAvatar.replaceChildren(el('span', { class: 'set-vis' }, [avTag(avatar(S.profile.display_name, color, false, emoji), S.userId)]), el('span', { class: 'set-l', text: 'Аватарка' }));
      bColor.replaceChildren(el('span', { class: 'set-vis' }, [el('span', { class: 'set-rainbow', 'aria-hidden': 'true' }, [dot])]), el('span', { class: 'set-l', text: 'Цвет' }));
      bZodiac.replaceChildren(el('span', { class: 'set-vis zod-g', 'aria-hidden': 'true', text: z ? null : '?' }, z ? [ico(z[0])] : []), el('span', { class: 'set-l', text: z ? z[2] : 'Знак' }));
      var opened = S.profileOpen;
      [['avatar', bAvatar], ['color', bColor], ['zodiac', bZodiac]].forEach(function (x) { x[1].setAttribute('aria-expanded', String(opened === x[0] || (opened === 'mix' && x[0] === 'color'))); });
      setWrap.classList.toggle('open', !!opened);   // кнопки поверх затемнения — только пока окошко открыто
      if (!opened) { panel.hidden = true; back.hidden = true; panel.replaceChildren(); return; }
      panel.hidden = false; back.hidden = false;
      var title = opened === 'avatar' ? 'Аватарка' : opened === 'color' ? 'Цвет' : opened === 'mix' ? 'Свой цвет' : 'Знак зодиака';
      var body;
      if (opened === 'avatar') body = el('div', { class: 'stack tight' }, [avCustomBox(function () { paint(); }), emojiPicker(emoji, initial, function (e) { emoji = e; picked(); })]);
      else if (opened === 'color') body = swatchPicker(color, function (c) { color = c; picked(); }, function () { S.profileOpen = 'mix'; paint(); });
      else if (opened === 'mix') {
        // Своя палитра. Сохраняет оттенок только «Готово»; закрыл иначе (крестик, мимо, «Назад») — оттенок отменяется.
        var before = color;
        S.profileCancelMix = function () { color = before; };
        body = colorMixer(color, function (c) {
          color = c;
          var dot = bColor.querySelector('.set-rainbow i'); if (dot) dot.style.setProperty('--c', c); // видно сразу, пока двигаешь
        }, function (c) { S.profileCancelMix = null; color = c; picked(); });
      }
      else body = zodiacPicker(zodiac, function (zz) { zodiac = zz; picked(); });
      panel.replaceChildren(
        el('div', { class: 'set-pop-h' }, [el('span', { text: title }), el('button', { type: 'button', class: 'set-x', 'aria-label': 'Закрыть', text: '×', onclick: function () { closeSetPop(); } })]),
        body
      );
      // окошко целиком на экране: если уходит под нижнее меню — чуть прокручиваем страницу
      requestAnimationFrame(function () {
        var r = panel.getBoundingClientRect(), nav = document.querySelector('.bottom-nav');
        var limit = (nav ? nav.getBoundingClientRect().top : window.innerHeight) - 8;
        if (r.bottom > limit) window.scrollBy({ top: r.bottom - limit, behavior: 'smooth' });
      });
    }
    paint();
    // пришли из «Гороскопа» сразу к выбору знака — «Назад» на телефоне тоже должна закрыть окошко
    if (S.profileOpen && !setPopHist) { try { history.pushState({ setPop: 1 }, ''); setPopHist = true; } catch (e) { /* ничего */ } }
    name.value = S.profile.display_name;
    var msg = el('p', { class: 'msg', role: 'status' });
    var btn = el('button', { type: 'submit', class: 'btn primary', text: 'Сохранить' });
    var form = el('form', {
      class: 'card stack',
      onsubmit: async function (ev) {
        ev.preventDefault();
        var n = name.value.trim();
        if (!n) { showMsg(msg, 'err', 'Имя не может быть пустым.'); return; }
        if (S.mod && S.mod.restricted) { showMsg(msg, 'err', 'Аккаунт ограничен модератором: менять имя и аватар пока нельзя.'); return; }
        btn.disabled = true;
        showMsg(msg, '', 'Сохраняю…');
        try {
          var r = await sb.from('profiles').update({ display_name: n, color: color, avatar: emoji, zodiac: zodiac }).eq('id', S.userId);
          if (r.error) throw r.error;
          S.profile.display_name = n; S.profile.color = color; S.profile.avatar = emoji; S.profile.zodiac = zodiac;
          render();
        } catch (e) {
          showError(msg, e);
          btn.disabled = false;
        }
      }
    }, [
      el('div', { class: 'name-row' }, [el('label', { class: 'lbl', for: 'pname', text: 'Имя' }), name]),
      setWrap,
      el('div', { class: 'row actions' }, [btn]),
      msg
    ]);
    var account = el('div', { class: 'card stack' }, [
      el('div', { class: 'row between' }, [
        el('span', { class: 'muted', text: (S.session && S.session.user && S.session.user.email) || '' }),
        el('button', { type: 'button', class: 'btn', text: 'Выйти', onclick: signOut })
      ]),
      deleteAccountBox(),
      legalLinks()
    ]);
    var inst = installCard();
    var stats = viewStats(); // [серия и монеты, моя витрина]
    var shelf = stats.filter(function (n) { return n.classList && n.classList.contains('me-shelf'); });
    var rest = stats.slice(1).filter(function (n) { return shelf.indexOf(n) < 0; });
    // Порядок: серия и монеты → моя витрина → настройки профиля → уведомления → остальное
    var mod = S.mod || {};
    var modBits = [];
    if (mod.restricted) modBits.push(el('div', { class: 'card restricted-note' }, [
      el('b', { text: 'Аккаунт ограничен модератором' }),
      el('p', { text: 'Пока можно смотреть и играть. Твои ответы видишь только ты и модератор; комментарии, «Свой вопрос», смена имени и создание комнат — недоступны.' })
    ]));
    if (S.sug.admin || mod.moderator) modBits.push(adminButton());   // «Модерация» — раздел внутри «Админ»
    var ex = S.extra || {};
    var visCard = ex.loaded && window.Friends ? el('div', { class: 'card stack vis-card' }, [
      el('h3', { class: 'md-sub', text: 'Мои ответы' }),
      el('p', { class: 'muted', text: 'Кто видит мои новые ответы по умолчанию. У каждого ответа можно поменять отдельно.' }),
      window.Friends.visLine(ex.answer_visibility || 'all', async function (v) {
        var r = await sb.rpc('set_default_visibility', { p_visibility: v });
        if (r.error) throw r.error;
        S.extra.answer_visibility = v; S.extra.visibility_chosen = true; S.ansVis = null;
        toast('По умолчанию видят: ' + window.Friends.VIS_NAME[v]);
      }, 'По умолчанию видят'),
      ex.tag ? el('p', { class: 'muted', text: 'Мой ID: ' + (S.profile.display_name || '') + '#' + ex.tag }) : null
    ]) : null;
    return [stats[0], xpCard()].concat(modBits).concat(shelf)
      .concat([el('h2', { class: 'sect-title', text: 'Настройки профиля' }), form, visCard, pushCard()].filter(Boolean))
      .concat(window.Moderation ? [window.Moderation.blocksCard()] : [])
      .concat(inst ? [inst] : [])
      .concat(rest)
      .concat([account]);
  }

  // «Удалить аккаунт»: личное стирается, игровое остаётся у «Удалённого участника» (supabase/security/02_delete_account.sql).
  function deleteAccountBox() {
    var box = el('div', { class: 'del-acc' });
    function closed() {
      box.replaceChildren(el('button', { type: 'button', class: 'link quiet del-acc-open', text: 'Удалить аккаунт', onclick: opened }));
    }
    function opened() {
      var word = el('input', { type: 'text', id: 'del-word', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', placeholder: 'УДАЛИТЬ' });
      var msg = el('p', { class: 'msg', role: 'status' });
      var go = el('button', { type: 'button', class: 'btn danger', text: 'Удалить навсегда', disabled: true });
      word.addEventListener('input', function () { go.disabled = word.value.trim().toLowerCase() !== 'удалить'; });
      go.onclick = async function () {
        go.disabled = true;
        showMsg(msg, '', 'Удаляю…');
        try {
          var r = await sb.rpc('delete_my_account');
          if (r.error) throw r.error;
          S.authNotice = 'Аккаунт удалён. Спасибо, что играл с нами.';
          await signOut();
        } catch (e) {
          showError(msg, e);
          go.disabled = false;
        }
      };
      box.replaceChildren(
        el('p', { class: 'del-acc-title', text: 'Удалить аккаунт навсегда?' }),
        el('p', { class: 'muted', text: 'Сотрём почту, пароль, имя и аватар — войти больше будет нельзя. Ответы, монеты, карточки, лоты и сделки останутся у «Удалённого участника», у других ничего не сломается. Отменить нельзя.' }),
        el('div', { class: 'field' }, [el('label', { for: 'del-word', text: 'Чтобы подтвердить, напиши УДАЛИТЬ' }), word]),
        el('div', { class: 'row' }, [go, el('button', { type: 'button', class: 'link quiet', text: 'Отмена', onclick: closed })]),
        msg
      );
      word.focus();
    }
    closed();
    return box;
  }

  /* ---------- выход и запуск ---------- */

  function resetToAuth() {
    stopPolling();
    S.loadSeq++;
    S.session = null; S.userId = null; S.profile = null;
    stopGame(); S.board = { week: null, all: null };
    S.kd = { question: blankGame(), fill: blankGame(), poll: blankGame() }; S.pollX = null; S.kind = 'question'; S.archiveKind = 'question'; S.sug = blankSug();
    S.members = []; S.stats = []; S.group = null; S.coins = {};
    S.view = 'today'; S.stage = 'auth'; S.authMode = 'login'; S.recovery = false; S.mod = {}; S.extra = {}; S.people = {}; S.ansVis = null; S.joinInfo = null; S.xp = null; LV.shown = 0; S.avStatus = null; AV.path = {}; AV.at = {}; AV.url = {}; AV.after = [];
    render();
  }

  async function signOut() {
    try { await sb.auth.signOut(); } catch (e) { /* всё равно выходим */ }
    resetToAuth();
  }

  function render() {
    var node;
    if (S.stage === 'auth') node = screenAuth();
    else if (S.stage === 'join') node = screenJoin();
    else if (S.stage === 'app') node = screenApp();
    else if (S.stage === 'fatal') node = screenFatal();
    else node = screenLoading();
    root.replaceChildren(node);
  }

  async function boot() {
    S.stage = 'loading'; render();
    try {
      var r = await sb.auth.getSession();
      if (r.error) throw r.error;
      S.session = r.data.session;
      S.userId = S.session ? S.session.user.id : null;
      // Ссылка из письма устарела или уже использована.
      if (AUTH_URL.error) {
        var kind = AUTH_URL.kind;
        cleanAuthUrl(); AUTH_URL = {};
        if (!S.session) { S.linkKind = kind; S.stage = 'auth'; S.authMode = 'link-error'; render(); return; }
      }
      // Ссылка «новый пароль»: сначала придумать пароль, потом в игру.
      if (S.session && (AUTH_URL.type === 'recovery' || AUTH_URL.kind === 'reset')) S.recovery = true;
      cleanAuthUrl(); AUTH_URL = {};
      await loadUserData();
    } catch (e) {
      if (AUTH_URL.error) { S.linkKind = AUTH_URL.kind; cleanAuthUrl(); AUTH_URL = {}; S.stage = 'auth'; S.authMode = 'link-error'; render(); return; }
      S.stage = 'fatal'; S.fatal = e; render();
    }
  }

  /* ----- приложение на экране телефона ----- */
  var installEvt = null; // Android/Chrome даёт событие, по которому можно показать окно установки
  function isStandalone() {
    return (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || window.navigator.standalone === true;
  }
  function isIOS() { return /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1); }
  function setupInstall() {
    if ('serviceWorker' in navigator && window.isSecureContext) {
      navigator.serviceWorker.register('sw.js').catch(function () { /* сайт работает и без него */ });
    }
    window.addEventListener('beforeinstallprompt', function (ev) {
      ev.preventDefault();
      installEvt = ev;
      if (S.stage === 'app' && S.view === 'profile') render();
    });
    window.addEventListener('appinstalled', function () {
      installEvt = null;
      markHintSeen();
      var h = document.querySelector('.install-hint'); if (h) h.remove();
      toast('Приложение установлено');
      if (S.stage === 'app' && S.view === 'profile') render();
    });
  }
  // Текст-инструкция, если браузер сам не умеет показывать окно установки.
  function installHowTo() {
    return isIOS()
      ? 'Открой сайт именно в Safari (не внутри Telegram или Instagram). Нажми «⋯» справа от адреса → «Поделиться» (на старых iOS — сразу квадрат со стрелкой внизу экрана) → пролистай вниз → «На экран «Домой»» → если есть переключатель «Открыть как веб-приложение», оставь его включённым → «Добавить».'
      : 'В Chrome открой меню ⋮ и выбери «Установить приложение». Если появится выбор — нажми «Установить», а не «Создать ярлык».';
  }
  function runInstall(done) {
    var e = installEvt; if (!e) return false;
    installEvt = null;
    e.prompt();
    e.userChoice.then(done, done);
    return true;
  }

  /* Всплывающая подсказка при входе: «теперь можно установить». Показывается один раз;
     если отложить — остаётся карточка в профиле. */
  var HINT_KEY = 'install-hint-seen';
  function hintSeen() { try { return localStorage.getItem(HINT_KEY) === '1'; } catch (e) { return true; } }
  function markHintSeen() { try { localStorage.setItem(HINT_KEY, '1'); } catch (e) { /* ничего */ } }
  function maybeShowInstallHint() {
    if (maybeShowInstallHint.done || isStandalone() || hintSeen()) return;
    var phone = (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) || window.innerWidth <= 640;
    if (!phone) return;
    maybeShowInstallHint.done = true;
    setTimeout(function tryShow() {
      if (S.stage !== 'app' || isStandalone()) return;
      if (document.querySelector('.celebrate') || S.gameState === 'play') { setTimeout(tryShow, 4000); return; }
      showInstallHint();
    }, 1500);
  }
  function showInstallHint() {
    var box = el('div', { class: 'install-hint', role: 'dialog', 'aria-label': 'Установить приложение' });
    function close(later) {
      markHintSeen();
      box.classList.add('out');
      setTimeout(function () { box.remove(); }, reduceMotion ? 0 : 220);
      if (later) toast('Установить можно позже в Профиле');
    }
    function main() {
      box.replaceChildren(
        el('div', { class: 'ih-row' }, [
          el('img', { class: 'ih-icon', src: 'icon-192.png?v=4', alt: '', width: 48, height: 48 }),
          el('div', { class: 'ih-text' }, [
            el('p', { class: 'ih-title', text: 'Теперь можно установить как приложение' }),
            el('p', { class: 'ih-sub', text: 'Иконка на экране телефона, открывается без браузера. Если не сейчас — это можно сделать позже в Профиле.' })
          ])
        ]),
        el('div', { class: 'ih-actions' }, [
          el('button', { type: 'button', class: 'btn', text: 'Позже', onclick: function () { close(true); } }),
          el('button', {
            type: 'button', class: 'btn primary', text: 'Установить',
            onclick: function () {
              if (runInstall(function () { if (S.view === 'profile') render(); })) { close(false); return; }
              howTo();
            }
          })
        ])
      );
    }
    function howTo() {
      box.replaceChildren(
        el('p', { class: 'ih-title', text: 'Как установить' }),
        el('p', { class: 'ih-sub', text: installHowTo() }),
        el('div', { class: 'ih-actions' }, [el('button', { type: 'button', class: 'btn primary', text: 'Понятно', onclick: function () { close(false); } })])
      );
    }
    main();
    document.body.appendChild(box);
  }

  /* ----- уведомления ----- */
  // Напоминание раз в 3 дня (если не ответил на вопрос) и уведомление о комментарии к твоему ответу.
  // Отправляет их база (функция push), здесь только подписка на этом устройстве.
  S.push = 'loading'; // loading | unsupported | ios-install | denied | on | off
  function pushSupported() {
    return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window && window.isSecureContext && location.protocol !== 'file:';
  }
  function swReady() {
    // если помощник приложения не запустился (например, страница открыта как файл), не ждём вечно
    return Promise.race([navigator.serviceWorker.ready, new Promise(function (res) { setTimeout(function () { res(null); }, 4000); })]);
  }
  function keyBytes(b64) {
    var s = b64.replace(/-/g, '+').replace(/_/g, '/'); s += '==='.slice((s.length + 3) % 4);
    var bin = atob(s), out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function sameKey(buf, b64) {
    if (!buf) return false;
    var a = new Uint8Array(buf), b = keyBytes(b64);
    if (a.length !== b.length) return false;
    for (var i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }
  async function saveSub(sub) {
    var j = sub.toJSON();
    var r = await sb.rpc('push_subscribe', { p_endpoint: j.endpoint, p_p256dh: j.keys.p256dh, p_auth: j.keys.auth });
    if (r.error) throw r.error;
  }
  // sync=true — при входе тихо обновить подписку на сервере (адрес подписки иногда меняется).
  async function refreshPushState(sync) {
    var st;
    if (isIOS() && !isStandalone()) st = 'ios-install';
    else if (!pushSupported()) st = 'unsupported';
    else if (Notification.permission === 'denied') st = 'denied';
    else {
      st = 'off';
      try {
        var reg = await swReady();
        var sub = reg ? await reg.pushManager.getSubscription() : null;
        if (sub && Notification.permission === 'granted') {
          st = 'on';
          if (sync) await saveSub(sub);
        }
      } catch (e) { /* оставим «выключены» */ }
    }
    S.push = st;
    if (S.stage === 'app' && S.view === 'profile') fillPushCard();
    return st;
  }
  async function enablePush() {
    var perm = await Notification.requestPermission();
    if (perm !== 'granted') { await refreshPushState(); return false; }
    var k = await sb.rpc('push_vapid_public');
    if (k.error || !k.data) throw new Error('Не удалось получить ключ уведомлений. Попробуй позже.');
    var reg = await swReady();
    if (!reg) throw new Error('Помощник приложения не запустился. Обнови страницу и попробуй ещё раз.');
    var sub = await reg.pushManager.getSubscription();
    if (sub && !sameKey(sub.options && sub.options.applicationServerKey, k.data)) { await sub.unsubscribe(); sub = null; }
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(k.data) });
    await saveSub(sub);
    await refreshPushState();
    return true;
  }
  async function disablePush() {
    var reg = await swReady();
    var sub = reg ? await reg.pushManager.getSubscription() : null;
    if (sub) {
      await sb.rpc('push_unsubscribe', { p_endpoint: sub.endpoint });
      try { await sub.unsubscribe(); } catch (e) { /* уже отписан */ }
    }
    await refreshPushState();
  }

  function pushCard() {
    var card = el('div', { class: 'card push-card', id: 'push-card' });
    fillPushCard(card);
    return card;
  }
  function fillPushCard(card) {
    card = card || document.getElementById('push-card');
    if (!card) return;
    var st = S.push;
    var msg = el('p', { class: 'msg', role: 'status' });
    function act(label, primary, fn) {
      return el('button', {
        type: 'button', class: 'btn' + (primary ? ' primary' : ''), text: label,
        onclick: async function (ev) {
          var b = ev.currentTarget; b.disabled = true;
          try { await fn(); } catch (e) { showError(msg, e); } finally { b.disabled = false; }
        }
      });
    }
    var info, buttons = [];
    if (st === 'loading') info = 'Проверяю…';
    else if (st === 'unsupported') info = 'Этот браузер не умеет показывать уведомления. Открой сайт в Chrome или установи приложение.';
    else if (st === 'ios-install') info = 'На iPhone уведомления работают только в установленном приложении. Открой сайт в Safari → «⋯» → «Поделиться» → «На экран «Домой»» → «Добавить». Потом открой приложение с экрана «Домой» и включи уведомления здесь.';
    else if (st === 'denied') info = 'Уведомления запрещены в настройках браузера. Разреши их для этого сайта (значок слева от адреса → «Уведомления»), потом обнови страницу.';
    else if (st === 'on') {
      info = 'Включены ✓';
      buttons = [
        act('Проверить', false, async function () {
          var r = await sb.rpc('push_test');
          if (r.error) throw r.error;
          toast(r.data ? 'Отправил — сейчас придёт' : 'Подожди несколько секунд и попробуй ещё раз');
        }),
        act('Выключить', false, async function () { await disablePush(); toast('Уведомления выключены'); })
      ];
    } else {
      info = 'Выключены';
      buttons = [act('Включить', true, async function () {
        var ok = await enablePush();
        toast(ok ? 'Уведомления включены' : 'Без разрешения браузера уведомления не придут');
      })];
    }
    // Короткое состояние («Включены ✓», «Выключены») стоит в одной строке с заголовком,
    // длинное объяснение (iPhone, запрет в браузере) — отдельной строкой под ним.
    var short = st === 'on' || st === 'off' || st === 'loading';
    var state = el('p', { class: 'push-state' + (st === 'on' ? ' on' : '') + (short ? '' : ' long'), text: info });
    card.classList.toggle('short', short);
    // replaceChildren вывел бы null как текст «null», поэтому пустые места убираем
    card.replaceChildren.apply(card, [
      el('div', { class: 'push-head' }, [el('p', { class: 'install-title', text: 'Уведомления' }), short ? state : null].filter(Boolean)),
      short ? null : state,
      buttons.length ? el('div', { class: 'push-btns' }, buttons) : null,
      msg
    ].filter(Boolean));
  }

  // Один раз предложить включить уведомления (если не показывали подсказку об установке в этот раз).
  var PUSH_HINT_KEY = 'push-hint-seen';
  function maybeShowPushHint() {
    if (S.push !== 'off' || !pushSupported() || Notification.permission !== 'default') return;
    try { if (localStorage.getItem(PUSH_HINT_KEY) === '1') return; } catch (e) { return; }
    if (maybeShowInstallHint.done) return; // в этот раз уже показали подсказку об установке
    setTimeout(function tryShow() {
      if (S.stage !== 'app' || S.push !== 'off') return;
      if (document.querySelector('.celebrate, .install-hint') || S.gameState === 'play') { setTimeout(tryShow, 4000); return; }
      showPushHint();
    }, 2500);
  }
  function showPushHint() {
    var box = el('div', { class: 'install-hint', role: 'dialog', 'aria-label': 'Включить уведомления' });
    function close(later) {
      try { localStorage.setItem(PUSH_HINT_KEY, '1'); } catch (e) { /* ничего */ }
      box.classList.add('out');
      setTimeout(function () { box.remove(); }, reduceMotion ? 0 : 220);
      if (later) toast('Включить можно позже в Профиле');
    }
    box.replaceChildren(
      el('div', { class: 'ih-row' }, [
        el('div', { class: 'ih-text' }, [
          el('p', { class: 'ih-title', text: 'Включить уведомления?' }),
          el('p', { class: 'ih-sub', text: 'Напомним раз в 3 дня про вопрос дня и сообщим, когда кто-то прокомментирует твой ответ. Можно выключить в Профиле.' })
        ])
      ]),
      el('div', { class: 'ih-actions' }, [
        el('button', { type: 'button', class: 'btn', text: 'Не сейчас', onclick: function () { close(true); } }),
        el('button', {
          type: 'button', class: 'btn primary', text: 'Включить',
          onclick: async function () {
            close(false);
            try { var ok = await enablePush(); toast(ok ? 'Уведомления включены' : 'Без разрешения браузера уведомления не придут'); }
            catch (e) { toast('Не получилось включить. Попробуй в Профиле.'); }
          }
        })
      ])
    );
    document.body.appendChild(box);
  }

  // Ссылка из уведомления: ?tab=fill / today / profile / market (лавка) / suggest (предложения) …
  function openTabFromLink() {
    var tab = null;
    var room = null;
    try { tab = new URLSearchParams(location.search).get('tab'); room = new URLSearchParams(location.search).get('room'); } catch (e) { return; }
    if (!tab) return;
    try { history.replaceState(null, '', location.pathname); } catch (e) { /* ничего */ }
    if (tab === 'market') { if (window.Collection && window.Collection.setMode) window.Collection.setMode('market'); tab = 'cards'; }
    if (tab === 'suggest') { S.sug.pickPending = true; if (S.view !== 'admin') go('admin'); return; }   // уведомление админу «Новое предложение»
    if (tab === 'duel') {   // старые ссылки из уведомлений о дуэлях — просто открыть Сектор
      S.gameMode = 'sector'; try { localStorage.setItem('game-mode', 'sector'); } catch (e) { /* ничего */ }
      if (S.view === 'game') { render(); if (window.Duels) window.Duels.enter(); return; }
      tab = 'game';
    }
    if (tab === 'shpion') {   // приглашение в комнату «Шпиона»: ?tab=shpion&room=КОД
      if (!boardOn('shpion')) { toast('«Шпион» пока недоступен'); return; }
      if (room && window.Shpion) window.Shpion.joinCode(room);
    }
    if (tab === 'mafia') {   // приглашение в комнату «Мафии»: ?tab=mafia&room=КОД
      if (!boardOn('mafia')) { toast('«Мафия» пока недоступна'); return; }
      if (room && window.Mafia) window.Mafia.joinCode(room);
    }
    if (tab === 'one_card') {   // приглашение в комнату «Одной карты»: ?tab=one_card&room=КОД
      if (!boardOn('one_card')) { toast('«Одна карта» пока недоступна'); return; }
      if (room && window.OneCard) window.OneCard.joinCode(room);
    }
    if (tab === 'durak' || tab === 'poker' || tab === 'bluff' || tab === 'domino' || tab === 'shpion' || tab === 'mafia' || tab === 'one_card') {
      var mod = tab === 'durak' ? window.Durak : tab === 'poker' ? window.Poker : tab === 'bluff' ? window.Bluff : tab === 'shpion' ? window.Shpion : tab === 'mafia' ? window.Mafia : tab === 'one_card' ? window.OneCard : window.Domino;
      if (S.view === 'game' && S.gameMode !== tab) { setGameMode(tab); return; }
      S.gameMode = tab; try { localStorage.setItem('game-mode', tab); } catch (e) { /* ничего */ }
      if (S.view === 'game') { render(); if (mod) mod.enter(); return; }
      tab = 'game';
    }
    var ok = tab === 'fill' || TABS.some(function (t) { return t[0] === tab; });
    if (ok && tab !== S.view) go(tab);
  }

  function installCard() {
    if (isStandalone()) return null; // уже открыто как приложение
    var body;
    if (installEvt) {
      body = [
        el('p', { class: 'muted', text: 'Иконка появится на экране телефона, и сайт будет открываться как отдельное приложение.' }),
        el('div', { class: 'row actions' }, [el('button', {
          type: 'button', class: 'btn primary', text: 'Установить',
          onclick: function () { runInstall(function () { render(); }); }
        })])
      ];
    } else {
      body = [el('p', { class: 'muted', text: installHowTo() })];
    }
    return el('div', { class: 'card stack tight install-card' }, [el('p', { class: 'install-title', text: 'Приложение на телефоне' })].concat(body));
  }

  function init() {
    document.title = APP;
    setupInstall();
    if (!window.supabase || typeof window.supabase.createClient !== 'function') {
      S.stage = 'fatal';
      S.fatal = new Error('Не загрузилась библиотека Supabase. Проверь интернет и обнови страницу.');
      render();
      return;
    }
    if (!CFG.SUPABASE_URL || !CFG.SUPABASE_KEY) {
      S.stage = 'fatal';
      S.fatal = new Error('В файле config.js не заполнены SUPABASE_URL и SUPABASE_KEY.');
      render();
      return;
    }
    // cache: 'no-store' — браузер не должен показывать старые ответы сервера, всегда спрашиваем базу заново.
    sb = window.supabase.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_KEY, {
      global: {
        fetch: function (url, opts) { return fetch(url, Object.assign({}, withSessionToken(url, opts), { cache: 'no-store' })); }
      }
    });

    // Помощники для казино (casino.js).
    window.AppAPI = {
      sb: function () { return sb; }, el: el, toast: toast, plural: plural, fmt: fmt,
      balance: balance, setBalance: setBalance, loadPoints: loadPoints, avatar: avatar,
      // для дуэлей (выключены) и карточных игр
      me: function () { return S.userId; }, members: function () { return S.members || []; },
      setGameState: function (st) { S.gameState = st; }, rerender: function () { render(); },
      dismissible: dismissible,  // временное окошко закрывается нажатием мимо (см. onOutsideClick)
      popRegister: popRegister,  // меню со своим узлом: нажатие мимо, «Назад», смена вкладки
      // модерация (moderation.js)
      showMsg: showMsg, showError: showError, mod: function () { return S.mod || {}; },
      extra: function () { return S.extra || {}; }, extraSet: function (o) { S.extra = Object.assign(S.extra || {}, o); },
      refreshExtra: async function () { await loadExtra(); },
      siteUrl: siteUrl,
      // своя картинка на аватарке
      avTag: avTag, avHas: avHas, avUrl: avUrl, avAfter: avAfter,
      boardOn: boardOn,   // включена ли новая настольная игра (shpion, mafia, one_card)
      // «Позвать в игру» из компании: открыть игру с комнатами (durak/poker/bluff/domino/shpion/mafia/one_card)
      openGame: function (mode) {
        if (S.view === 'game') { if (S.gameMode !== mode) setGameMode(mode); else render(); }
        else { S.gameMode = mode; try { localStorage.setItem('game-mode', mode); } catch (e) { /* ничего */ } go('game'); }
      },
      profileName: function () { return (S.profile && S.profile.display_name) || ''; },
      reloadDay: async function () { try { if (S.stage === 'app') await loadDay(); } catch (e) { /* тихо */ } render(); },
      // мини-профиль (people.js)
      person: person, memberInfo: memberInfo, go: go,
      zodiac: function (code) { var z = zodiacOf(code); return z ? { name: z[2], icon: constellation(z[0], 20) } : null; }
    };
    if (window.Duels) window.Duels.init();
    if (window.Durak) window.Durak.init();
    if (window.Poker) window.Poker.init();
    if (window.Bluff) window.Bluff.init();
    if (window.Domino) window.Domino.init();
    if (window.Shpion) window.Shpion.init();
    if (window.Mafia) window.Mafia.init();
    if (window.OneCard) window.OneCard.init();

    // Реакция на вход или выход в другой вкладке. Внутри обработчика нельзя ждать запросы к Supabase, поэтому setTimeout.
    sb.auth.onAuthStateChange(function (event, session) {
      if (event === 'SIGNED_OUT') {
        setTimeout(resetToAuth, 0);
      } else if (event === 'PASSWORD_RECOVERY' && session) {
        S.recovery = true; S.session = session; S.userId = session.user.id;
        setTimeout(function () { S.stage = 'auth'; S.authMode = 'newpass'; render(); }, 0);
      } else if (event === 'SIGNED_IN' && session && session.user.id !== S.userId) {
        S.session = session; S.userId = session.user.id;
        setTimeout(loadUserData, 0);
      } else if (session) {
        S.session = session;
      }
    });

    document.addEventListener('visibilitychange', function () { if (!document.hidden) refreshQuietly(); });
    // Долгое нажатие на надпись, смайлик или картинку не открывает меню телефона («Копировать», «Скачать картинку», поиск);
    // в полях ввода меню остаётся (вставить, выделить). Картинку не утащить пальцем.
    document.addEventListener('contextmenu', function (ev) {
      var t = ev.target;
      if (!(t && t.closest && t.closest('input, textarea, select, [contenteditable]'))) ev.preventDefault();
    });
    document.addEventListener('dragstart', function (ev) { if (ev.target && ev.target.tagName === 'IMG') ev.preventDefault(); });
    setupSwipe();
    // Заглавная буква: работает до обработчиков самих полей (capture), чтобы черновик сохранялся уже исправленным.
    function capField(t) { return t && t.dataset && t.dataset.cap; }
    document.addEventListener('input', function (ev) {
      var t = ev.target;
      if (capField(t)) { autoCap(t, ev); t._pv = t.value; }
    }, true);
    document.addEventListener('focusin', function (ev) {
      var t = ev.target;
      if (capField(t)) { t._pv = t.value; t._noCap = false; }
    });
    document.addEventListener('compositionend', function (ev) {
      var t = ev.target;
      if (!capField(t)) return;
      var data = ev.data || '';
      if (t._noCap) t._noCap = false;
      else if (data && capAt(t, t.selectionStart - data.length)) t.dispatchEvent(new Event('input', { bubbles: true }));
      t._pv = t.value;
    });
    // Если обновление пропустили, пока человек печатал, догоняем, когда он вышел из поля.
    document.addEventListener('focusout', flushStale);
    // Окно реакций закрывается кликом мимо него или клавишей Esc.
    document.addEventListener('click', function () { closePicker(); });
    // Остальные временные окошки — тоже нажатием мимо (до обработчиков кнопок, которые останавливают всплытие).
    window.addEventListener('click', onOutsideClick, true);
    window.addEventListener('pointerdown', onTapDown, true);
    window.addEventListener('pointerup', onTapUp, true);
    window.addEventListener('pointercancel', function () { TAP.start = null; }, true);
    // «Назад» на телефоне: следим, открыто ли окошко (меню, выбор, окно поверх экрана)
    if (window.MutationObserver) new MutationObserver(popSyncSoon).observe(document.body, { childList: true, subtree: true });
    document.addEventListener('keydown', function (ev) { if (ev.key === 'Escape') { closePicker(); if (S.profileOpen) closeSetPop(); } });
    boot();
  }

  init();
})();
