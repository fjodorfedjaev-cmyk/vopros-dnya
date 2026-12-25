/* «Одна карта» («Настольные игры»): комнаты на 2–6 человек (потолок — настройка в базе), без монет и опыта, чата нет.
   Всё решает база (таблицы one_card_rooms / one_card_players, функции one_card_*): колода, руки, очередь, вызов на «Джокер +4»,
   «Одна карта!» и «Поймать» (кто первым нажал — тот и успел). Телефон получает только свой вид (one_card_view): свои карты,
   сколько карт у других, верх сброса, цвет, направление и очередь; руки соперников — только после конца раунда.
   Вход: общий список открытых комнат или код из 6 знаков / ссылка «?tab=one_card&room=КОД». Связь с сайтом — window.AppAPI. */
(function () {
  'use strict';
  var A = null;
  var K = {
    list: null, listErr: null, form: false, mode: 'one', code: '', listPoll: null,
    open: null, st: null, offset: 0, rtt: 1e9, poll: null, timer: null,
    rootEl: null, sig: '', busy: false, msg: '', msgErr: false,
    admin: false, test: false, quitAsk: false,
    sel: null,           // выбранная карта (до «Сыграть»)
    pickColor: false     // выбранный джокер ждёт выбора цвета
  };

  var COL_F = ['красная', 'жёлтая', 'зелёная', 'синяя'];
  var COL_M = ['красный', 'жёлтый', 'зелёный', 'синий'];
  var COL_SH = ['круг', 'треугольник', 'квадрат', 'ромб'];   // значок цвета в углу карты (не только цветом)
  var COL_CLS = ['r', 'y', 'g', 'b'];

  function el() { return A.el.apply(null, arguments); }
  function plural(n, a, b, c) { return A.plural ? A.plural(n, a, b, c) : c; }
  async function rpc(name, args) {
    var r = await A.sb().rpc(name, args || {});
    if (r.error) throw r.error;
    return r.data;
  }
  function errText(e) {
    var m = String((e && (e.message || e.error)) || e || '');
    if (/one_card_off/.test(m)) return 'Игра пока выключена.';
    if (/one_card_busy/.test(m)) return 'Ты уже в другой комнате «Одной карты» — сначала выйди из неё.';
    if (/one_card_limit/.test(m)) return 'За час открыто слишком много комнат — попробуй позже.';
    if (/one_card_full/.test(m)) return 'Свободных мест нет.';
    if (/one_card_few/.test(m)) return 'Нужно хотя бы двое.';
    if (/one_card_not_host/.test(m)) return 'Это может только хозяин комнаты.';
    if (/one_card_no_code/.test(m)) return 'Комнаты с таким кодом нет.';
    if (/one_card_bad_settings/.test(m)) return 'Такой настройки нет.';
    if (/one_card_not_turn/.test(m)) return 'Сейчас не твой ход.';
    if (/one_card_bad_card/.test(m)) return 'Эту карту сейчас положить нельзя.';
    if (/one_card_need_color/.test(m)) return 'Сначала выбери цвет.';
    if (/one_card_color_first/.test(m)) return 'Сначала выбери цвет для первой карты.';
    if (/one_card_w4_first/.test(m)) return 'Сначала ответь на «Джокер +4».';
    if (/one_card_only_drawn/.test(m)) return 'Сейчас можно сыграть только взятую карту.';
    if (/one_card_late/.test(m)) return 'Не успел(а): уже поздно.';
    if (/one_card_phase/.test(m)) return 'Сейчас это сделать нельзя.';
    if (/one_card_out/.test(m)) return 'Ты вне игры — дальше только смотришь.';
    if (/one_card_gone/.test(m)) return 'Эта комната уже неактуальна.';
    if (/room_unavailable/.test(m)) return 'Эта комната недоступна.';
    if (/restricted/.test(m)) return 'Аккаунт ограничен: открывать комнаты нельзя.';
    if (/not_admin/.test(m)) return 'Это может только админ.';
    if (/failed to fetch|network|load failed/i.test(m)) return 'Нет связи. Попробуй ещё раз.';
    return 'Что-то пошло не так.';
  }

  var RULES = [
    'Играют от 2 до 6 человек. Чата нет — общайтесь голосом, если хотите. Монет и опыта за игру нет.',
    'Колода — 108 карт четырёх цветов; у каждого цвета свой значок в углу: красный — круг, жёлтый — треугольник, зелёный — квадрат, синий — ромб. В каждом цвете один «0», по две карты от 1 до 9, по два «Пропуска», «Реверса» и «+2». Ещё 4 «Джокера» и 4 «Джокера +4». Каждому раздают по 7 карт.',
    'Твой ход: положи карту того же цвета, с тем же числом или тем же знаком. «Джокер» можно положить всегда. Вместо этого можно взять одну карту из колоды; если она подходит — её можно сразу сыграть, иначе ход переходит дальше.',
    '«Пропуск» — следующий пропускает ход. «Реверс» — очередь идёт в обратную сторону (вдвоём — как «Пропуск»). «+2» — следующий берёт 2 карты и пропускает ход. «Джокер» — ты выбираешь цвет.',
    '«Джокер +4» — ты выбираешь цвет, следующий берёт 4 карты и пропускает ход. Класть его можно, только если у тебя нет карт текущего цвета. Следующий может проверить: сыграли нечестно — 4 карты берёт тот, кто сыграл; честно — проверявший берёт 6 и пропускает ход. Сайт скажет только итог проверки, руку не покажет.',
    '«+2» на «+2» и «+4» на «+4» не складываются: кому выпало — тот и берёт.',
    'Осталась одна карта — нажми «Одна карта!». Можно заранее, когда у тебя две карты и твой ход, или сразу после хода. Не успел(а) — пока следующий не сходил, любой соперник может нажать «Поймать», и ты возьмёшь 2 карты. Кто нажал первым — тот и успел.',
    'Первая карта сброса: «Джокер +4» первым не бывает; «Джокер» — первый игрок выбирает цвет; «Пропуск» — первый пропускает ход; «Реверс» — очередь идёт в обратную сторону; «+2» — первый берёт 2 карты и пропускает ход.',
    'На ход — 60 секунд. Не успел(а) — сайт сам возьмёт тебе карту и передаст ход. Три раза подряд — ты выбываешь из партии, твои карты уходят в колоду. Колода кончилась — сброс (кроме верхней карты) перемешивается.',
    'Раунд выигрывает тот, кто первым избавился от всех карт. Если последней была «+2» или «Джокер +4», следующий всё равно берёт карты. Победитель получает очки за карты соперников: числа — по номиналу, «Пропуск», «Реверс», «+2» — по 20, джокеры — по 50.',
    '«Одна партия» — один раунд. «До 500 очков» — раунды идут, пока кто-нибудь не наберёт 500; следующий раунд начинает хозяин или он начнётся сам через 30 секунд. Остался в партии один — он и победил (без очков).'
  ];
  function rulesList() { return el('ul', { class: 'dk-rules-list' }, RULES.map(function (t) { return el('li', { text: t }); })); }

  /* ---------- карты ---------- */
  function col(c) { return c < 100 ? Math.floor(c / 25) : null; }
  function face(c) {
    if (c >= 104) return 'F';
    if (c >= 100) return 'W';
    var k = c % 25;
    if (k === 0) return '0';
    if (k <= 18) return String(Math.floor((k - 1) / 2) + 1);
    return k <= 20 ? 'S' : k <= 22 ? 'R' : 'D';
  }
  var FACE_WORD = { S: '«Пропуск»', R: '«Реверс»', D: '«+2»', W: '«Джокер»', F: '«Джокер +4»' };
  var FACE_SIGN = { S: '⊘', R: '⇄', D: '+2', W: '★', F: '+4' };
  function cardName(c) {
    var f = face(c);
    if (c >= 100) return FACE_WORD[f];
    return COL_F[col(c)] + ' ' + (FACE_WORD[f] || f);
  }
  // Карта: цвет — и фоном, и буквой в углу (К/Ж/З/С); у джокеров — четыре цвета и звезда / «+4»
  function cardEl(c, opts) {
    opts = opts || {};
    var f = face(c), k = col(c);
    var cls = 'oc-c ' + (c >= 100 ? 'oc-w' : 'oc-' + COL_CLS[k]) + (opts.cls ? ' ' + opts.cls : '');
    var kids = [
      c >= 100 ? null : el('span', { class: 'oc-corner oc-sh-' + COL_CLS[k], 'aria-hidden': 'true' }),
      el('span', { class: 'oc-face' + (FACE_SIGN[f] && f.length === 1 && f !== 'D' && f !== 'F' ? ' sym' : ''), 'aria-hidden': 'true', text: FACE_SIGN[f] || f })
    ];
    if (c >= 100) kids.unshift(el('span', { class: 'oc-quad', 'aria-hidden': 'true' }));
    if (opts.button) {
      return el('button', { type: 'button', class: cls, 'data-card': String(c), 'aria-label': cardName(c) + (opts.label ? ' — ' + opts.label : ''),
        'aria-pressed': opts.pressed == null ? null : String(!!opts.pressed), disabled: opts.disabled || null, onclick: opts.onclick }, kids);
    }
    return el('span', { class: cls, role: 'img', 'aria-label': cardName(c) }, kids);
  }
  function backEl(label) {
    return el('span', { class: 'oc-c oc-back', role: 'img', 'aria-label': label || 'Колода' }, [el('span', { class: 'oc-face', 'aria-hidden': 'true', text: '1' })]);
  }

  /* ---------- список комнат ---------- */
  async function loadList() {
    var before = JSON.stringify(K.list || null);
    try { K.list = (await rpc('one_card_list')) || []; K.listErr = null; } catch (e) { K.listErr = e; }
    if (JSON.stringify(K.list || null) === before && K.rootEl && K.rootEl.childNodes.length) return;
    if (!K.open && K.rootEl && !K.rootEl.contains(document.activeElement && document.activeElement.tagName === 'INPUT' ? document.activeElement : null)) paint(true);
  }
  function fold(key, title, body, cls) {
    var sum = el('summary', { text: title });
    var d = el('details', { class: 'day dk-fold ' + (cls || '') }, [sum].concat(body));
    d.open = !!K[key];
    sum.addEventListener('click', function () { K[key] = !d.open; });
    d.addEventListener('toggle', function () { K[key] = d.open; });
    return d;
  }
  function avatars(players) {
    return el('span', { class: 'dk-avs' }, (players || []).slice(0, 4).map(function (p) { var a = A.avatar(p.name, p.color, true, p.avatar); return p.id && !p.bot && A.avTag ? A.avTag(a, p.id) : a; }));
  }
  function modeWord(m) { return m === '500' ? 'до 500 очков' : 'одна партия'; }

  function lobby() {
    var out = [];
    out.push(el('div', { class: 'duel-head' }, [
      el('h2', { text: 'Одна карта' }),
      el('button', { type: 'button', class: 'btn' + (K.form ? '' : ' primary'), text: K.form ? 'Закрыть' : 'Новая комната',
        'data-dismiss-trigger': 'oc-form', onclick: function () { K.form = !K.form; paint(true); } })
    ]));
    if (K.form) out.push(createForm());
    out.push(codeForm());
    if (!K.list) out.push(el('p', { class: 'muted', text: K.listErr ? errText(K.listErr) : 'Загружаю…' }));
    else if (!K.list.length) out.push(el('p', { class: 'empty', text: 'Открытых комнат пока нет' }));
    else out.push(el('div', { class: 'duel-list' }, K.list.map(roomRow)));
    out.push(fold('rulesOpen', 'Правила', [rulesList()], 'dk-rules'));
    return out;
  }

  function roomRow(r) {
    var players = r.players || [];
    var n = players.length, max = r.max || 6;
    var msg = el('p', { class: 'msg', role: 'status' });
    var acts = [], title, line, cls = '';
    if (r.mine) {
      title = r.status === 'play' ? 'Идёт игра' : r.test ? 'Тестовая комната' : 'Твоя комната';
      line = n + ' из ' + max + ' · ' + modeWord(r.mode) + (r.test ? ' · с ботами' : '');
      cls = ' incoming';
      acts.push(el('button', { type: 'button', class: 'btn primary', text: r.status === 'play' ? 'Вернуться' : 'Открыть', onclick: function () { openRoom(r.id); } }));
    } else {
      title = r.host_name || 'Комната';
      line = n + ' из ' + max + ' · ' + modeWord(r.mode);
      if (n < max) {
        var jb = el('button', { type: 'button', class: 'btn primary', text: 'Войти' });
        jb.addEventListener('click', async function () {
          jb.disabled = true;
          try { await rpc('one_card_join', { p_room: r.id }); openRoom(r.id); }
          catch (e) { msg.className = 'msg err'; msg.textContent = errText(e); jb.disabled = false; loadList(); }
        });
        acts.push(jb);
      }
    }
    return el('div', { class: 'duel-row' + cls }, [
      avatars(players),
      el('div', { class: 'duel-info' }, [el('span', { class: 'duel-name', text: title }), el('span', { class: 'duel-line', text: line })]),
      acts.length ? el('div', { class: 'duel-acts' }, acts) : null,
      msg
    ]);
  }

  // Выбор режима: «Одна партия» / «До 500 очков»
  function modePick(value, onSet, disabled) {
    function chip(m, text) {
      return el('button', { type: 'button', class: 'chip duel-chip', 'aria-pressed': String(value === m), disabled: disabled || null,
        onclick: function () { if (value !== m) onSet(m); } }, [el('span', { text: text })]);
    }
    return el('div', { class: 'oc-modes', role: 'group', 'aria-label': 'Сколько играть' }, [chip('one', 'Одна партия'), chip('500', 'До 500 очков')]);
  }

  function createForm() {
    var msg = el('p', { class: 'msg', role: 'status' });
    var go = el('button', { type: 'button', class: 'btn primary duel-go', text: K.test ? 'Открыть тестовую комнату' : 'Открыть комнату' });
    go.addEventListener('click', async function () {
      go.disabled = true;
      try {
        var id = await rpc('one_card_create', { p_mode: K.mode, p_test: !!K.test });
        K.form = false;
        openRoom(Number(id));
      } catch (e) { msg.className = 'msg err'; msg.textContent = errText(e); go.disabled = false; }
    });
    var testRow = null;
    if (K.admin && K.test) {
      var tb = el('button', { type: 'button', class: 'chip duel-chip dk-test-chip', 'aria-pressed': 'true' }, [el('span', { text: 'Тестовая, с ботами' })]);
      tb.addEventListener('click', function () { K.test = false; paint(true); });
      testRow = el('div', { class: 'dk-test-row' }, [tb]);
    }
    if (A.dismissible) A.dismissible('oc-form', function () { if (K.form) { K.form = false; paint(true); } }, { blankOnly: true });
    return el('div', { class: 'card duel-form sp-form', 'data-dismiss': 'oc-form' }, [testRow,
      modePick(K.mode, function (m) { K.mode = m; paint(true); }),
      el('p', { class: 'muted small', text: 'Играют от 2 до 6 человек. На ход — минута.' }), go, msg]);
  }

  function codeForm() {
    var msg = el('p', { class: 'msg', role: 'status' });
    var input = el('input', { type: 'text', class: 'sp-code-in', id: 'oc-code', maxlength: '6', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false',
      placeholder: 'КОД', 'aria-label': 'Код комнаты' });
    input.value = K.code;
    var btn = el('button', { type: 'button', class: 'btn', text: 'Войти по коду', disabled: K.code.length !== 6 || null });
    input.addEventListener('input', function () {
      var v = input.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
      if (v !== input.value) input.value = v;
      K.code = v; btn.disabled = v.length !== 6;
    });
    async function goCode() {
      if (K.code.length !== 6) return;
      btn.disabled = true;
      try { var id = await rpc('one_card_join_code', { p_code: K.code }); K.code = ''; openRoom(Number(id)); }
      catch (e) { msg.className = 'msg err'; msg.textContent = errText(e); btn.disabled = false; }
    }
    input.addEventListener('keydown', function (ev) { if (ev.key === 'Enter') goCode(); });
    btn.addEventListener('click', goCode);
    return el('div', { class: 'card sp-code' }, [el('div', { class: 'sp-code-row' }, [input, btn]), msg]);
  }

  // Ссылка «?tab=one_card&room=КОД»: войти и открыть
  async function joinCode(code) {
    if (!A) A = window.AppAPI;
    code = String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
    if (code.length !== 6) return;
    try { var id = await rpc('one_card_join_code', { p_code: code }); openRoom(Number(id)); }
    catch (e) { A.toast(errText(e)); }
  }

  /* ---------- комната ---------- */
  function isOpen() { return !!K.open; }
  function openRoom(id) {
    K.open = id; K.st = null; K.sig = ''; K.msg = ''; K.rtt = 1e9; K.quitAsk = false; K.sel = null; K.pickColor = false;
    stopListPoll();
    paint(true);
    window.scrollTo(0, 0);
    startPoll();
  }
  function closeRoom() {
    stopPoll();
    K.open = null; K.st = null; K.sig = ''; K.quitAsk = false; K.sel = null; K.pickColor = false;
    paint(true);
    loadList();
    startListPoll();
  }
  function startPoll() {
    stopPoll(); tick();
    K.poll = setInterval(function () { if (!document.hidden) tick(); }, 1000);
    K.timer = setInterval(updateTimers, 250);
  }
  function stopPoll() {
    if (K.poll) { clearInterval(K.poll); K.poll = null; }
    if (K.timer) { clearInterval(K.timer); K.timer = null; }
  }
  var ticking = false;
  async function tick() {
    if (ticking || !K.open) return;
    ticking = true;
    var id = K.open;
    try {
      var t0 = Date.now();
      var st = await rpc('one_card_view', { p_room: id });
      var t1 = Date.now();
      if (!st || K.open !== id) return;
      if (t1 - t0 <= K.rtt) { K.rtt = t1 - t0; K.offset = st.server_ms - (t0 + t1) / 2; }
      K.st = st;
      var my = st.my || {};
      if (K.sel != null && (!my.turn || (my.playable || []).indexOf(K.sel) < 0)) { K.sel = null; K.pickColor = false; }
      paint();
    } catch (e) {
      if (/one_card_gone|room_unavailable/.test(String(e && e.message))) { A.toast('Комнаты больше нет'); closeRoom(); }
    } finally { ticking = false; }
  }

  function msLeft() { var st = K.st; return st && st.deadline_ms ? Math.max(0, st.deadline_ms - (Date.now() + K.offset)) : null; }
  function updateTimers() {
    if (!K.st || !K.rootEl) return;
    var left = msLeft();
    K.rootEl.querySelectorAll('[data-left]').forEach(function (n) {
      var s = left == null ? null : Math.ceil(left / 1000);
      var t = s == null ? '' : n.getAttribute('data-left') === 'pause' ? 'Сам начнётся через ' + s + ' с' : s + ' с';
      if (n.textContent !== t) n.textContent = t;
      n.classList.toggle('low', left != null && left < 10000);
    });
  }

  async function act(name, args, okToast) {
    if (K.busy) return;
    K.busy = true; K.msg = '';
    paint(true);
    try {
      await rpc(name, Object.assign({ p_room: K.open }, args || {}));
      if (okToast) A.toast(okToast);
      K.sel = null; K.pickColor = false;
      if (name === 'one_card_leave') { K.busy = false; closeRoom(); return; }
      await tick();
    } catch (e) {
      K.msg = errText(e); K.msgErr = true;
      await tick();
    } finally {
      K.busy = false;
      paint(true);
    }
  }

  function players() { return (K.st && K.st.players) || []; }
  function playerAt(seat) { var p = players(); for (var i = 0; i < p.length; i++) if (p[i].seat === seat) return p[i]; return null; }
  function nameOf(seat) { var p = playerAt(seat); return p ? p.name + (p.me ? ' (ты)' : '') : 'Игрок'; }
  function me() { return (K.st && K.st.my) || {}; }
  function cardsWord(n) { return n + ' ' + plural(n, 'карта', 'карты', 'карт'); }

  function who(p, kids, cls) {
    if (p.bot || !p.id || !A.person) return el('span', { class: cls || null }, kids);
    return A.person(p.id, kids, { cls: cls, label: 'Профиль: ' + p.name });
  }
  function msgLine() {
    var m = el('p', { class: 'msg' + (K.msgErr && K.msg ? ' err' : ''), role: 'status' });
    m.textContent = K.msg || '';
    return m;
  }

  // Окно «Правила» поверх экрана: закрывается крестиком, нажатием мимо, Esc и «Назад»
  function showRules() {
    var ov = el('div', { class: 'kc-overlay pf-overlay md-overlay', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Правила «Одной карты»' });
    var sheet = el('div', { class: 'pf md-sheet sp-rules-sheet' });
    function onKey(ev) { if (ev.key === 'Escape') { ev.stopPropagation(); close(); } }
    function close() { document.removeEventListener('keydown', onKey, true); ov.remove(); if (!document.querySelector('.kc-overlay')) document.body.classList.remove('pf-lock'); }
    document.addEventListener('keydown', onKey, true);
    ov.addEventListener('click', function (ev) { if (ev.target === ov) close(); });
    sheet.append(
      el('button', { type: 'button', class: 'pf-close kc-close', 'aria-label': 'Закрыть', text: '×', onclick: close }),
      el('h3', { class: 'md-sub', text: 'Правила «Одной карты»' }),
      rulesList(),
      el('div', { class: 'kc-actions' }, [el('button', { type: 'button', class: 'btn', text: 'Понятно', onclick: close })]));
    ov.appendChild(sheet); document.body.appendChild(ov); document.body.classList.add('pf-lock');
  }

  // Над игрой: раунд, «Правила», «Выйти» (с вопросом)
  function gameBar(st) {
    var playing = st.status === 'play';
    var label = st.status === 'finished' ? 'игра окончена' : (st.mode === '500' ? 'раунд ' + st.round + ' · до 500' : 'одна партия');
    var b = el('span', { class: 'dk-bank', text: (st.test ? 'тестовая · ' : '') + label });
    var rules = el('button', { type: 'button', class: 'dk-quit sp-rules-btn', text: 'Правила', onclick: showRules });
    var quit = el('button', { type: 'button', class: 'dk-quit', text: 'Выйти', 'aria-expanded': String(!!K.quitAsk), 'data-dismiss-trigger': 'oc-quit',
      onclick: function () { K.quitAsk = !K.quitAsk; paint(true); } });
    var kids = [b, el('span', { class: 'sp-bar-acts' }, [rules, quit])];
    if (K.quitAsk) {
      if (A.dismissible) A.dismissible('oc-quit', function () { if (K.quitAsk) { K.quitAsk = false; paint(true); } });
      var text = playing && !me().out ? 'Выйти из игры? Твои карты уйдут в колоду. Вернуться в эту партию будет нельзя.'
        : playing ? 'Выйти из комнаты? Вернуться в эту партию будет нельзя.' : 'Выйти из комнаты? В следующую партию тебя не позовут.';
      kids.push(el('div', { class: 'dk-quit-pop', role: 'dialog', 'aria-label': 'Выйти из игры?', 'data-dismiss': 'oc-quit' }, [
        el('p', { text: text }),
        el('div', { class: 'dk-quit-acts' }, [
          el('button', { type: 'button', class: 'btn small', text: 'Остаться', onclick: function () { K.quitAsk = false; paint(true); } }),
          el('button', { type: 'button', class: 'btn small danger', text: 'Выйти', disabled: K.busy,
            onclick: function () { K.quitAsk = false; act('one_card_leave', null, playing ? 'Ты вне игры' : null); } })
        ])
      ]));
    }
    return el('div', { class: 'dk-gamebar' }, kids);
  }

  /* ---------- до начала ---------- */
  function link(st) { return (A.siteUrl ? A.siteUrl() : location.origin + '/') + '?tab=one_card&room=' + st.code; }
  async function share(st) {
    var url = link(st), text = 'Заходи в «Одну карту»: код ' + st.code;
    try { if (navigator.share) { await navigator.share({ title: 'Одна карта', text: text, url: url }); return; } } catch (e) { if (e && e.name === 'AbortError') return; }
    try { await navigator.clipboard.writeText(url); A.toast('Ссылка скопирована'); } catch (e) { A.toast(url); }
  }
  function waitBox(st) {
    var box = el('div', { class: 'card duel-lobby sp-lobby' });
    var n = players().length, max = st.max || 6;
    if (!st.test) {
      box.appendChild(el('p', { class: 'muted small sp-code-cap', text: 'Код комнаты' }));
      box.appendChild(el('p', { class: 'sp-code-big', text: st.code, 'aria-label': 'Код комнаты: ' + st.code.split('').join(' ') }));
      box.appendChild(el('div', { class: 'duel-acts' }, [el('button', { type: 'button', class: 'btn', text: 'Позвать по ссылке', onclick: function () { share(st); } })]));
    } else box.appendChild(el('p', { class: 'duel-big', text: 'Тестовая комната' }));
    box.appendChild(el('p', { class: 'duel-big', text: n < 2 ? 'Ждём игроков · ' + n + ' из ' + max : 'В комнате ' + n + ' из ' + max }));
    box.appendChild(el('div', { class: 'dk-seats' }, players().map(function (p) {
      var tag = p.bot ? 'бот' : p.creator ? 'хозяин' : '';
      return el('div', { class: 'dk-seat' }, [
        who(p, [A.avatar(p.name, p.color, true, p.avatar), el('span', { class: 'dk-seat-name', text: p.me ? p.name + ' (ты)' : p.name })], 'dk-who'),
        tag ? el('span', { class: 'dk-seat-tag', text: tag }) : null,
        st.test && p.bot && st.host ? el('button', { type: 'button', class: 'x dk-seat-x', 'aria-label': 'Убрать ' + p.name, text: '×', disabled: K.busy,
          onclick: function () { act('one_card_remove_bot', { p_bot: p.id }); } }) : null
      ]);
    })));
    if (st.host) box.appendChild(el('div', { class: 'sp-settings' }, [modePick(st.mode, function (m) { act('one_card_settings', { p_mode: m }); }, K.busy)]));
    else box.appendChild(el('p', { class: 'muted', text: st.mode === '500' ? 'Играем до 500 очков.' : 'Играем одну партию.' }));
    box.appendChild(el('p', { class: 'muted small', text: n < 2 ? 'Играют от 2 человек.' : st.host ? 'Можно начинать.' : 'Начнёт хозяин комнаты.' }));
    var acts = [];
    if (st.host) acts.push(el('button', { type: 'button', class: 'btn primary', text: 'Начать', disabled: n < 2 || K.busy || null, onclick: function () { act('one_card_start'); } }));
    if (st.test && st.host && n < max) acts.push(el('button', { type: 'button', class: 'btn', text: 'Добавить бота', disabled: K.busy || null, onclick: function () { act('one_card_add_bot'); } }));
    acts.push(el('button', { type: 'button', class: 'btn', text: 'Выйти', disabled: K.busy || null, onclick: function () { act('one_card_leave'); } }));
    box.appendChild(el('div', { class: 'duel-acts' }, acts));
    box.appendChild(msgLine());
    box.appendChild(fold('rulesOpen', 'Правила', [rulesList()], 'dk-rules'));
    return box;
  }

  /* ---------- партия ---------- */
  // Игроки по местам: сколько карт, чей ход, «Одна карта!», связь, очки
  function seatsBox(st) {
    var list = players().filter(function (p) { return !p.left || st.status !== 'open'; });
    return el('div', { class: 'oc-seats' }, list.map(function (p) {
      var out = p.out || p.left;
      var tags = [];
      if (st.turn === p.seat && st.phase === 'turn') tags.push(el('span', { class: 'oc-tag turn', text: 'ходит' }));
      if (p.said && !out) tags.push(el('span', { class: 'oc-tag say', text: '«Одна карта!»' }));
      if (st.catch === p.seat) tags.push(el('span', { class: 'oc-tag catch', text: 'не сказал(а)!' }));
      if (out) tags.push(el('span', { class: 'oc-tag', text: p.left ? 'вышел(а)' : 'вне игры' }));
      else if (!p.online) tags.push(el('span', { class: 'oc-tag', text: 'нет связи' }));
      if (p.creator && !p.bot) tags.push(el('span', { class: 'oc-tag', text: 'хозяин' }));
      return el('div', { class: 'oc-seat' + (st.turn === p.seat && st.phase === 'turn' ? ' now' : '') + (p.me ? ' me' : '') + (out ? ' out' : '') }, [
        who(p, [A.avatar(p.name, p.color, true, p.avatar), el('span', { class: 'oc-seat-name', text: p.me ? p.name + ' (ты)' : p.name })], 'dk-who'),
        el('span', { class: 'oc-seat-tags' }, tags),
        el('span', { class: 'oc-count', 'aria-label': out ? 'нет карт' : cardsWord(p.n) }, out ? [] : [el('span', { class: 'oc-mini', 'aria-hidden': 'true' }), el('b', { text: String(p.n) })]),
        st.mode === '500' ? el('span', { class: 'oc-score', text: p.score + ' оч.' }) : null
      ]);
    }));
  }

  // Центр стола: колода, верх сброса, цвет, направление
  function tableBox(st) {
    var cw = st.color == null ? 'ещё не выбран' : COL_M[st.color];
    return el('div', { class: 'card oc-table' }, [
      el('div', { class: 'oc-pile' }, [backEl('Колода: ' + cardsWord(st.deck_n)), el('span', { class: 'muted small', text: 'колода · ' + st.deck_n })]),
      el('div', { class: 'oc-pile' }, [st.top != null ? cardEl(st.top, { cls: 'big' }) : null, el('span', { class: 'muted small', text: 'сброс' })]),
      el('div', { class: 'oc-info' }, [
        el('span', { class: 'oc-colorline' }, [el('span', { class: 'oc-dot' + (st.color == null ? '' : ' oc-' + COL_CLS[st.color] + ' oc-sh-' + COL_CLS[st.color]), 'aria-hidden': 'true' }), 'Цвет: ', el('b', { text: cw })]),
        el('span', { class: 'oc-dir', text: st.dir === 1 ? 'Очередь: вниз по списку ↓' : 'Очередь: вверх по списку ↑' })
      ])
    ]);
  }

  function logLine(e) {
    var n = function (s) { return nameOf(s); };
    switch (e.kind) {
      case 'deal': return 'Раунд ' + e.round + ': первая карта — ' + cardName(e.card) + '.';
      case 'play': return n(e.seat) + ': ' + cardName(e.card) + (e.color != null ? ', цвет — ' + COL_M[e.color] : '') + (e.left === 1 ? ' · осталась одна карта' : '') + '.';
      case 'take':
        if (e.why === 'unfair') return 'Проверка «+4»: нечестно — ' + n(e.seat) + ' берёт 4.';
        if (e.why === 'fair') return 'Проверка «+4»: честно — ' + n(e.seat) + ' берёт 6 и пропускает ход.';
        if (e.why === 'catch') return n(e.seat) + ' берёт 2 карты.';
        return n(e.seat) + ' берёт ' + e.n + ' и пропускает ход.';
      case 'skip': return n(e.seat) + ' пропускает ход.';
      case 'draw': return n(e.seat) + (e.n ? ' берёт карту.' : ': карт в колоде нет.');
      case 'keep': return n(e.seat) + ' оставляет карту себе.';
      case 'color': return n(e.seat) + ' выбирает цвет — ' + COL_M[e.color] + '.';
      case 'challenge': return null;   // итог проверки — в строке «take» (unfair / fair)
      case 'say': return n(e.seat) + ': «Одна карта!»';
      case 'catch': return 'Поймали! ' + n(e.seat) + ' не сказал(а) «Одна карта!» — поймал(а) ' + n(e.by) + '.';
      case 'timeout': return n(e.seat) + ': время хода вышло.';
      case 'out': return e.how === 'afk' ? n(e.seat) + ' трижды не успел(а) — вне игры, карты ушли в колоду.' : n(e.seat) + ' вышел(а) из игры.';
      case 'reshuffle': return 'Колода кончилась — сброс перемешан.';
      case 'round': return 'Раунд ' + e.round + ': ' + n(e.winner) + ' избавился(ась) от всех карт, +' + e.pts + ' ' + plural(e.pts, 'очко', 'очка', 'очков') + '.';
      case 'end': return e.winner == null ? 'Игра окончена.' : 'Победа: ' + n(e.winner) + '.';
    }
    return null;
  }
  function logLines(st) {
    return (st.log || []).slice().sort(function (a, b) { return a.i - b.i; }).map(logLine).filter(Boolean);
  }
  // Последние события — крупно (итог проверки «+4», кого поймали)
  function newsBox(st) {
    var lines = logLines(st).slice(-3);
    if (!lines.length) return null;
    return el('ul', { class: 'oc-news', 'aria-live': 'polite' }, lines.map(function (t, i) { return el('li', { class: i === lines.length - 1 ? 'last' : null, text: t }); }));
  }
  function historyFold(st) {
    var lines = logLines(st);
    if (lines.length < 4) return null;
    return fold('histOpen', 'Что было', [el('ul', { class: 'mf-hist' }, lines.reverse().map(function (t) { return el('li', { text: t }); }))], 'mf-hist-fold');
  }

  function colorButtons(onPick) {
    return el('div', { class: 'oc-colors', role: 'group', 'aria-label': 'Выбери цвет' }, [0, 1, 2, 3].map(function (k) {
      return el('button', { type: 'button', class: 'btn oc-colbtn oc-' + COL_CLS[k], disabled: K.busy || null, onclick: function () { onPick(k); } },
        [el('span', { class: 'oc-dot oc-' + COL_CLS[k] + ' oc-sh-' + COL_CLS[k], 'aria-hidden': 'true' }), COL_M[k]]);
    }));
  }

  // Строка хода: чей ход и сколько осталось
  function turnLine(st) {
    var my = me();
    var text = my.turn ? 'Твой ход' : 'Ходит ' + nameOf(st.turn);
    return el('div', { class: 'oc-turn' + (my.turn ? ' mine' : '') }, [
      el('span', { class: 'oc-turn-who', text: text }),
      el('span', { class: 'oc-clock', 'data-left': '1', role: 'timer', 'aria-label': 'Осталось времени на ход' })
    ]);
  }

  // Кнопки «Одна карта!» и «Поймать» — у всех, кто может их нажать
  function shoutBox(st) {
    var my = me(), kids = [];
    if (my.can_say) kids.push(el('button', { type: 'button', class: 'btn primary oc-say', text: 'Одна карта!', disabled: K.busy || null, onclick: function () { act('one_card_say'); } }));
    if (my.can_catch) kids.push(el('button', { type: 'button', class: 'btn danger oc-catch', text: 'Поймать: ' + nameOf(st.catch), disabled: K.busy || null,
      onclick: function () { act('one_card_catch', null); } }));
    return kids.length ? el('div', { class: 'oc-shout' }, kids) : null;
  }

  function actionBox(st) {
    var my = me();
    if (my.out) return el('div', { class: 'card oc-act' }, [el('p', { class: 'muted', text: 'Ты вне игры — дальше только смотришь.' })]);
    if (!my.turn) return null;
    var box = el('div', { class: 'card oc-act' });
    if (my.need_color) {
      box.appendChild(el('p', { text: 'Первая карта — «Джокер». Выбери цвет:' }));
      box.appendChild(colorButtons(function (k) { act('one_card_color', { p_color: k }); }));
      return box;
    }
    if (my.w4) {
      box.appendChild(el('p', { text: nameOf(st.w4_by) + ' сыграл(а) «Джокер +4». Берёшь 4 карты — или проверишь, честно ли?' }));
      box.appendChild(el('p', { class: 'muted small', text: 'Нечестно (у игрока была карта прежнего цвета) — 4 берёт он(а). Честно — ты берёшь 6.' }));
      box.appendChild(el('div', { class: 'duel-acts' }, [
        el('button', { type: 'button', class: 'btn', text: 'Взять 4', disabled: K.busy || null, onclick: function () { act('one_card_accept'); } }),
        el('button', { type: 'button', class: 'btn primary', text: 'Проверить «+4»', disabled: K.busy || null, onclick: function () { act('one_card_challenge'); } })
      ]));
      return box;
    }
    var sel = K.sel;
    if (my.drawn != null) {
      box.appendChild(el('div', { class: 'oc-drawn' }, [cardEl(my.drawn), el('p', { text: 'Взятая карта подходит. Сыграть её?' })]));
      if (K.pickColor && my.drawn >= 100) {
        box.appendChild(el('p', { text: 'Выбери цвет:' }));
        box.appendChild(colorButtons(function (k) { act('one_card_play', { p_card: my.drawn, p_color: k }); }));
      }
      box.appendChild(el('div', { class: 'duel-acts' }, [
        el('button', { type: 'button', class: 'btn primary', text: 'Сыграть её', disabled: K.busy || null,
          onclick: function () { if (my.drawn >= 100) { K.pickColor = true; paint(true); } else act('one_card_play', { p_card: my.drawn }); } }),
        el('button', { type: 'button', class: 'btn', text: 'Оставить', disabled: K.busy || null, onclick: function () { act('one_card_keep'); } })
      ]));
      return box;
    }
    if (sel != null && K.pickColor) {
      box.appendChild(el('p', { text: cardName(sel) + ' — выбери цвет:' }));
      box.appendChild(colorButtons(function (k) { act('one_card_play', { p_card: sel, p_color: k }); }));
      box.appendChild(el('div', { class: 'duel-acts' }, [el('button', { type: 'button', class: 'btn', text: 'Отмена', onclick: function () { K.sel = null; K.pickColor = false; paint(true); } })]));
      return box;
    }
    var acts = [];
    if (sel != null) acts.push(el('button', { type: 'button', class: 'btn primary', text: 'Сыграть: ' + cardName(sel), disabled: K.busy || null,
      onclick: function () { if (sel >= 100) { K.pickColor = true; paint(true); } else act('one_card_play', { p_card: sel }); } }));
    acts.push(el('button', { type: 'button', class: 'btn', text: 'Взять карту', disabled: K.busy || null, onclick: function () { act('one_card_draw'); } }));
    box.appendChild(el('p', { class: 'muted small', text: (my.playable || []).length ? (sel == null ? 'Выбери карту (подходящие подсвечены) или возьми из колоды.' : '') : 'Подходящих карт нет — возьми карту из колоды.' }));
    box.appendChild(el('div', { class: 'duel-acts' }, acts));
    return box;
  }

  // Своя рука: подходящие карты можно выбрать (только в свой ход)
  function handBox(st) {
    var my = me();
    var hand = my.hand || [];
    if (my.out || !hand.length) return null;
    var play = my.turn && my.drawn == null && !my.w4 && !my.need_color ? (my.playable || []) : [];
    return el('div', { class: 'oc-hand-wrap' }, [
      el('p', { class: 'muted small oc-hand-cap', text: 'Твои карты · ' + hand.length + (my.said && hand.length === 1 ? ' · сказано «Одна карта!»' : '') }),
      el('div', { class: 'oc-hand', role: 'group', 'aria-label': 'Твои карты' }, hand.map(function (c) {
        var ok = play.indexOf(c) >= 0;
        return cardEl(c, { button: true, cls: (ok ? 'ok' : play.length ? 'no' : '') + (K.sel === c ? ' sel' : ''), pressed: ok ? K.sel === c : null,
          label: ok ? 'можно сыграть' : null, disabled: !ok || K.busy,
          onclick: function () { K.sel = K.sel === c ? null : c; K.pickColor = false; paint(true); } });
      }))
    ]);
  }

  // Между раундами и в конце: руки, очки за раунд, счёт
  function scoreTable(st, final) {
    var list = players().slice().sort(function (a, b) { return (b.score - a.score) || (a.seat - b.seat); });
    return el('div', { class: 'dk-places sp-res-list oc-res' }, list.map(function (p) {
      var line = [];
      if (st.winner === p.seat) line.push(final && st.end_reason === 'alone' ? 'остался(ась) в игре' : 'без карт · +' + (p.round_pts || 0));
      else if (p.left) line.push('вышел(а)');
      else if (p.out) line.push('вне игры');
      else if (p.round_pts != null) line.push('в руке ' + p.round_pts + ' оч.');
      return el('div', { class: 'dk-pl' + (p.me ? ' me' : '') }, [
        el('div', { class: 'oc-res-head' }, [
          who(p, [A.avatar(p.name, p.color, true, p.avatar), el('span', { class: 'dk-pl-name' }, [p.name + (p.me ? ' (ты)' : ''), el('small', { class: 'muted', text: line.length ? ' · ' + line.join(', ') : '' })])], 'dk-who'),
          st.mode === '500' ? el('b', { class: 'oc-score', text: p.score + ' / 500' }) : null
        ]),
        p.hand && p.hand.length ? el('div', { class: 'oc-hand small' }, p.hand.map(function (c) { return cardEl(c); })) : null
      ]);
    }));
  }

  function pauseBox(st) {
    var box = el('div', { class: 'card dk-result sp-result' });
    box.appendChild(el('p', { class: 'duel-title' + (playerAt(st.winner) && playerAt(st.winner).me ? ' win' : ''), text: 'Раунд ' + st.round + ': выиграл(а) ' + nameOf(st.winner) }));
    box.appendChild(scoreTable(st, false));
    box.appendChild(el('p', { class: 'muted', 'data-left': 'pause' }));
    if (st.host) box.appendChild(el('div', { class: 'duel-acts' }, [el('button', { type: 'button', class: 'btn primary', text: 'Следующий раунд', disabled: K.busy || null, onclick: function () { act('one_card_next'); } })]));
    else box.appendChild(el('p', { class: 'muted small', text: 'Следующий раунд начнёт хозяин комнаты.' }));
    box.appendChild(msgLine());
    return box;
  }

  function playBox(st) {
    if (st.phase === 'pause') return el('div', { class: 'oc-play' }, [pauseBox(st), historyFold(st)].filter(Boolean));
    return el('div', { class: 'oc-play' }, [turnLine(st), seatsBox(st), tableBox(st), newsBox(st), shoutBox(st), handBox(st), actionBox(st), msgLine(), historyFold(st)].filter(Boolean));
  }

  function finishedBox(st) {
    var kids = [];
    var w = playerAt(st.winner);
    var title = st.end_reason === 'idle' ? 'Игра закончилась: долго никого не было на месте'
      : st.end_reason === 'left' || !w ? 'Игра окончена'
      : w.me ? 'Ты победил(а)!' : 'Победил(а) ' + w.name;
    var box = el('div', { class: 'card dk-result sp-result' });
    box.appendChild(el('p', { class: 'duel-title' + (w && w.me ? ' win' : w ? ' lose' : ''), text: title }));
    if (st.end_reason === 'alone') box.appendChild(el('p', { class: 'muted', text: 'Остальные выбыли — победа без очков.' }));
    box.appendChild(scoreTable(st, true));
    kids.push(box);
    var h = historyFold(st);
    if (h) kids.push(h);
    var acts = [];
    if (st.host) {
      kids.push(el('div', { class: 'sp-settings' }, [modePick(st.mode, function (m) { act('one_card_settings', { p_mode: m }); }, K.busy)]));
      acts.push(el('button', { type: 'button', class: 'btn primary', text: 'Сыграть ещё', disabled: K.busy || null, onclick: function () { act('one_card_again'); } }));
    }
    acts.push(el('button', { type: 'button', class: 'btn', text: 'Выйти из комнаты', disabled: K.busy || null, onclick: function () { act('one_card_leave'); } }));
    kids.push(el('div', { class: 'duel-acts' }, acts));
    kids.push(el('p', { class: 'muted small', text: st.host ? '«Сыграть ещё» — новая раздача для тех, кто на месте (нужно хотя бы двое).' : 'Новую партию может начать хозяин комнаты.' }));
    kids.push(msgLine());
    return el('div', { class: 'sp-res' }, kids);
  }

  function roomScreen() {
    var st = K.st;
    if (!st) return [el('p', { class: 'muted', text: 'Загружаю комнату…' })];
    if (st.status === 'open') return [waitBox(st)];
    if (st.status === 'play') return [gameBar(st), playBox(st)];
    if (st.status === 'finished') return [gameBar(st), finishedBox(st)];
    return [el('div', { class: 'card duel-lobby' }, [
      el('p', { class: 'duel-big', text: 'Комната закрыта' }),
      el('p', { class: 'muted', text: st.end_reason === 'idle' ? 'Игра так и не началась.' : 'Все вышли.' }),
      el('div', { class: 'duel-acts' }, [el('button', { type: 'button', class: 'btn', text: 'К комнатам', onclick: closeRoom })])])];
  }

  function paint(force) {
    if (!K.rootEl) return;
    var st = K.st;
    var sig = K.open ? 'room:' + K.open + ':' + (st ? st.version + ':' + st.status + ':' + st.phase + ':' + JSON.stringify(st.my) + ':' + players().map(function (p) { return p.online ? 1 : 0; }).join('') : '-') : 'list';
    if (!force && sig === K.sig && K.rootEl.childNodes.length) return;
    K.sig = sig;
    K.rootEl.replaceChildren.apply(K.rootEl, K.open ? roomScreen() : lobby());
    updateTimers();
  }

  function view() {
    if (!K.rootEl) K.rootEl = el('section', { class: 'sect dk sp oc', 'aria-label': 'Одна карта' });
    paint(true);
    return [K.rootEl];
  }

  /* ---------- вход и выход ---------- */
  function startListPoll() { stopListPoll(); K.listPoll = setInterval(function () { if (!document.hidden && !K.open) loadList(); }, 5000); }
  function stopListPoll() { if (K.listPoll) { clearInterval(K.listPoll); K.listPoll = null; } }
  var adminAsked = false;
  function askAdmin() {
    if (adminAsked) return;
    adminAsked = true;
    A.sb().rpc('is_admin').then(function (r) { K.admin = !r.error && r.data === true; if (K.admin && K.form && !K.open) paint(true); }, function () {});
  }
  function enter() {
    A = window.AppAPI;
    askAdmin();
    if (K.open) { if (!K.poll) startPoll(); return; }
    loadList();
    startListPoll();
  }
  function leave() { stopListPoll(); stopPoll(); }
  function withApi(f) { return function () { if (!A) A = window.AppAPI; return f.apply(null, arguments); }; }
  function testRoom() { K.test = true; K.form = true; if (K.rootEl && K.rootEl.isConnected && !K.open) paint(true); }
  window.OneCard = { view: withApi(view), enter: enter, leave: leave, isOpen: isOpen, open: withApi(openRoom), testRoom: testRoom,
    joinCode: joinCode, init: function () { A = window.AppAPI; } };
})();
