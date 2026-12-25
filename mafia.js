/* «Мафия» («Настольные игры»): комнаты на 5–12 человек, ведущий — сайт, игра голосом (рядом или на звонке), без монет и опыта.
   Всё решает база (таблицы mafia_rooms / mafia_players, функции mafia_*): роли, ночь (одинаковой длины у всех), выбор мафии,
   проверка комиссара, лечение доктора, день, открытое голосование, переголосование, победа. Телефон получает только свой вид
   (mafia_view): своя роль; живая мафия — свою команду и её ночные отметки; живой комиссар — свои проверки; роли выбывших
   видят все; в конце — все роли. Связь с сайтом — window.AppAPI.
   Вход: общий список открытых комнат или код из 6 знаков / ссылка «?tab=mafia&room=КОД». */
(function () {
  'use strict';
  var A = null;
  var K = {
    list: null, listErr: null, form: false, dayMin: 3, code: '', listPoll: null,
    open: null, st: null, offset: 0, rtt: 1e9, poll: null, timer: null,
    rootEl: null, sig: '', busy: false, msg: '', msgErr: false,
    admin: false, test: false, quitAsk: false,
    sel: null,           // выбранный игрок в голосовании до подтверждения
    reveal: false, revealKey: ''
  };

  var ROLE = { citizen: 'Мирный житель', mafia: 'Мафия', commissar: 'Комиссар', doctor: 'Доктор' };
  var ROLE_SHORT = { citizen: 'мирный', mafia: 'мафия', commissar: 'комиссар', doctor: 'доктор' };
  var ROLE_HINT = {
    citizen: 'Днём слушай и вычисляй мафию. Ночью — такой же выбор, как у всех, но он ни на что не влияет.',
    mafia: 'Ночью вместе с командой тайно выбирай, кто покинет город. Днём не выдавай себя.',
    commissar: 'Ночью проверяй одного игрока: узнаешь, мафия он или нет. Результат видишь только ты.',
    doctor: 'Ночью лечи одного игрока (можно себя, но не одного и того же две ночи подряд).'
  };

  function el() { return A.el.apply(null, arguments); }
  function plural(n, a, b, c) { return A.plural ? A.plural(n, a, b, c) : c; }
  async function rpc(name, args) {
    var r = await A.sb().rpc(name, args || {});
    if (r.error) throw r.error;
    return r.data;
  }
  function errText(e) {
    var m = String((e && (e.message || e.error)) || e || '');
    if (/mafia_off/.test(m)) return 'Игра пока выключена.';
    if (/mafia_busy/.test(m)) return 'Ты уже в другой комнате «Мафии» — сначала выйди из неё.';
    if (/mafia_limit/.test(m)) return 'За час открыто слишком много комнат — попробуй позже.';
    if (/mafia_full/.test(m)) return 'В комнате уже 12 человек.';
    if (/mafia_few/.test(m)) return 'Начать можно, когда на месте хотя бы пятеро.';
    if (/mafia_not_host/.test(m)) return 'Это может только хозяин комнаты.';
    if (/mafia_no_code/.test(m)) return 'Комнаты с таким кодом нет.';
    if (/mafia_bad_settings/.test(m)) return 'Обсуждение — от 1 до 10 минут.';
    if (/mafia_phase/.test(m)) return 'Сейчас это сделать нельзя.';
    if (/mafia_out/.test(m)) return 'Ты выбыл(а) — дальше только смотришь.';
    if (/mafia_same_heal/.test(m)) return 'Одного и того же нельзя лечить две ночи подряд.';
    if (/mafia_bad_target/.test(m)) return 'Этого игрока выбрать нельзя.';
    if (/mafia_voted/.test(m)) return 'Голос уже отдан.';
    if (/mafia_gone/.test(m)) return 'Эта комната уже неактуальна.';
    if (/room_unavailable/.test(m)) return 'Эта комната недоступна.';
    if (/restricted/.test(m)) return 'Аккаунт ограничен: открывать комнаты нельзя.';
    if (/not_admin/.test(m)) return 'Это может только админ.';
    if (/failed to fetch|network|load failed/i.test(m)) return 'Нет связи. Попробуй ещё раз.';
    return 'Что-то пошло не так.';
  }

  var RULES = [
    'Играют 5–12 человек — голосом: рядом или на звонке. Чата в игре нет. Ведущий — сайт.',
    'Роли: мирные жители, мафия, комиссар и доктор. Мафии — треть игроков с округлением вниз (5 → 1, 6–8 → 2, 9–11 → 3, 12 → 4). Свою роль видишь только ты.',
    'Вводная ночь: мафия узнаёт друг друга, остальные спят.',
    'Ночь длится у всех одинаково (40 секунд). Мафия тайно выбирает, кто покинет город; комиссар проверяет одного игрока; доктор лечит одного (можно себя, но не одного и того же две ночи подряд). У остальных такой же выбор — он ни на что не влияет.',
    'Утро: сайт объявляет, кто покинул город, и открывает его роль. Если доктор успел вылечить — «этой ночью никто не выбыл».',
    'День: обсуждаете голосом (обычно 3 минуты). Если все нажали «Готов к голосованию» — голосование начнётся раньше.',
    'Голосование открытое, 60 секунд: выбери игрока или воздержись. У кого больше всех голосов — выбывает, роль открывается. Ничья — переголосование между лидерами; снова ничья — никто не выбывает.',
    'Мирные побеждают, когда выбыла вся мафия. Мафия — когда её стало не меньше, чем остальных.',
    'Выбывшие остаются смотреть, но до конца партии не видят чужих ролей — не подсказывайте живым. «Выйти» — значит выбыть, роль откроется.',
    'Монет и опыта за «Мафию» нет — играем ради удовольствия.'
  ];
  function rulesList() { return el('ul', { class: 'dk-rules-list' }, RULES.map(function (t) { return el('li', { text: t }); })); }

  /* ---------- список комнат ---------- */
  async function loadList() {
    var before = JSON.stringify(K.list || null);
    try { K.list = (await rpc('mafia_list')) || []; K.listErr = null; } catch (e) { K.listErr = e; }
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
  function minWord(n) { return n + ' ' + plural(n, 'минута', 'минуты', 'минут'); }

  function lobby() {
    var out = [];
    out.push(el('div', { class: 'duel-head' }, [
      el('h2', { text: 'Мафия' }),
      el('button', { type: 'button', class: 'btn' + (K.form ? '' : ' primary'), text: K.form ? 'Закрыть' : 'Новая комната',
        'data-dismiss-trigger': 'mf-form', onclick: function () { K.form = !K.form; paint(true); } })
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
    var n = players.length;
    var msg = el('p', { class: 'msg', role: 'status' });
    var acts = [], title, line, cls = '';
    if (r.mine) {
      title = r.status === 'play' ? 'Идёт игра' : r.test ? 'Тестовая комната' : 'Твоя комната';
      line = n + ' из 12 · день ' + minWord(r.day_min) + (r.test ? ' · с ботами' : '');
      cls = ' incoming';
      acts.push(el('button', { type: 'button', class: 'btn primary', text: r.status === 'play' ? 'Вернуться' : 'Открыть', onclick: function () { openRoom(r.id); } }));
    } else {
      title = r.host_name || 'Комната';
      line = n + ' из 12 · день ' + minWord(r.day_min);
      if (n < 12) {
        var jb = el('button', { type: 'button', class: 'btn primary', text: 'Войти' });
        jb.addEventListener('click', async function () {
          jb.disabled = true;
          try { await rpc('mafia_join', { p_room: r.id }); openRoom(r.id); }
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

  // Плюс-минус: длина обсуждения днём
  function stepper(label, value, min, max, fmt, onSet, disabled) {
    function set(v) { if (v < min || v > max) return; onSet(v); }
    return el('div', { class: 'sp-step' }, [
      el('span', { class: 'sp-step-label', text: label }),
      el('div', { class: 'sp-step-ctl' }, [
        el('button', { type: 'button', class: 'btn sp-step-btn', 'aria-label': label + ': меньше', text: '−', disabled: disabled || value <= min || null, onclick: function () { set(value - 1); } }),
        el('b', { class: 'sp-step-val', text: fmt(value), 'aria-live': 'polite' }),
        el('button', { type: 'button', class: 'btn sp-step-btn', 'aria-label': label + ': больше', text: '+', disabled: disabled || value >= max || null, onclick: function () { set(value + 1); } })
      ])
    ]);
  }
  function minText(v) { return v + ' мин'; }

  function createForm() {
    var msg = el('p', { class: 'msg', role: 'status' });
    var go = el('button', { type: 'button', class: 'btn primary duel-go', text: K.test ? 'Открыть тестовую комнату' : 'Открыть комнату' });
    go.addEventListener('click', async function () {
      go.disabled = true;
      try {
        var id = await rpc('mafia_create', { p_day_min: K.dayMin, p_test: !!K.test });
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
    if (A.dismissible) A.dismissible('mf-form', function () { if (K.form) { K.form = false; paint(true); } }, { blankOnly: true });
    return el('div', { class: 'card duel-form sp-form', 'data-dismiss': 'mf-form' }, [testRow,
      stepper('Обсуждение днём', K.dayMin, 1, 10, minText, function (v) { K.dayMin = v; paint(true); }),
      el('p', { class: 'muted small', text: 'Играют от 5 до 12 человек. Ночь — 40 секунд, голосование — минута.' }), go, msg]);
  }

  function codeForm() {
    var msg = el('p', { class: 'msg', role: 'status' });
    var input = el('input', { type: 'text', class: 'sp-code-in', id: 'mf-code', maxlength: '6', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false',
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
      try { var id = await rpc('mafia_join_code', { p_code: K.code }); K.code = ''; openRoom(Number(id)); }
      catch (e) { msg.className = 'msg err'; msg.textContent = errText(e); btn.disabled = false; }
    }
    input.addEventListener('keydown', function (ev) { if (ev.key === 'Enter') goCode(); });
    btn.addEventListener('click', goCode);
    return el('div', { class: 'card sp-code' }, [el('div', { class: 'sp-code-row' }, [input, btn]), msg]);
  }

  // Ссылка «?tab=mafia&room=КОД»: войти и открыть
  async function joinCode(code) {
    if (!A) A = window.AppAPI;
    code = String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
    if (code.length !== 6) return;
    try { var id = await rpc('mafia_join_code', { p_code: code }); openRoom(Number(id)); }
    catch (e) { A.toast(errText(e)); }
  }

  /* ---------- комната ---------- */
  function isOpen() { return !!K.open; }
  function openRoom(id) {
    K.open = id; K.st = null; K.sig = ''; K.msg = ''; K.rtt = 1e9; K.quitAsk = false; K.sel = null; K.reveal = false; K.revealKey = '';
    stopListPoll();
    paint(true);
    window.scrollTo(0, 0);
    startPoll();
  }
  function closeRoom() {
    stopPoll();
    K.open = null; K.st = null; K.sig = ''; K.quitAsk = false; K.sel = null;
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
      var st = await rpc('mafia_view', { p_room: id });
      var t1 = Date.now();
      if (!st || K.open !== id) return;
      if (t1 - t0 <= K.rtt) { K.rtt = t1 - t0; K.offset = st.server_ms - (t0 + t1) / 2; }
      var was = K.st;
      K.st = st;
      if (!was || was.day !== st.day || was.phase !== st.phase || was.game !== st.game) K.sel = null;
      var rk = st.game + ':' + st.status;
      if (rk !== K.revealKey) { K.reveal = false; K.revealKey = rk; }
      paint();
    } catch (e) {
      if (/mafia_gone|room_unavailable/.test(String(e && e.message))) { A.toast('Комнаты больше нет'); closeRoom(); }
    } finally { ticking = false; }
  }

  function msLeft() { var st = K.st; return st && st.deadline_ms ? Math.max(0, st.deadline_ms - (Date.now() + K.offset)) : null; }
  function clock(ms) { var s = Math.ceil(ms / 1000); return Math.floor(s / 60) + ':' + (s % 60 < 10 ? '0' : '') + s % 60; }
  function updateTimers() {
    if (!K.st || !K.rootEl) return;
    var left = msLeft();
    K.rootEl.querySelectorAll('[data-left]').forEach(function (n) {
      var t = left == null ? '' : clock(left);
      if (n.getAttribute('data-left') === 'night') t = left == null ? '' : 'Ночь начнётся через ' + Math.ceil(left / 1000) + ' с';
      if (n.textContent !== t) n.textContent = t;
      if (n.classList.contains('sp-clock')) n.classList.toggle('low', left != null && left < 10000);
    });
  }

  async function act(name, args, okToast) {
    if (K.busy) return;
    K.busy = true; K.msg = '';
    paint(true);
    try {
      await rpc(name, Object.assign({ p_room: K.open }, args || {}));
      if (okToast) A.toast(okToast);
      K.sel = null;
      if (name === 'mafia_leave') { K.busy = false; closeRoom(); return; }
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
  function alive() { return players().filter(function (p) { return p.alive && !p.left; }); }
  function nameOf(seat) { var p = playerAt(seat); return p ? p.name + (p.me ? ' (ты)' : '') : 'Игрок'; }
  function me() { return (K.st && K.st.my) || {}; }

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
    var ov = el('div', { class: 'kc-overlay pf-overlay md-overlay', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Правила «Мафии»' });
    var sheet = el('div', { class: 'pf md-sheet sp-rules-sheet' });
    function onKey(ev) { if (ev.key === 'Escape') { ev.stopPropagation(); close(); } }
    function close() { document.removeEventListener('keydown', onKey, true); ov.remove(); if (!document.querySelector('.kc-overlay')) document.body.classList.remove('pf-lock'); }
    document.addEventListener('keydown', onKey, true);
    ov.addEventListener('click', function (ev) { if (ev.target === ov) close(); });
    sheet.append(
      el('button', { type: 'button', class: 'pf-close kc-close', 'aria-label': 'Закрыть', text: '×', onclick: close }),
      el('h3', { class: 'md-sub', text: 'Правила «Мафии»' }),
      rulesList(),
      el('div', { class: 'kc-actions' }, [el('button', { type: 'button', class: 'btn', text: 'Понятно', onclick: close })]));
    ov.appendChild(sheet); document.body.appendChild(ov); document.body.classList.add('pf-lock');
  }

  function phaseName(st) {
    if (st.status === 'finished') return 'игра окончена';
    if (st.phase === 'intro') return 'вводная ночь';
    if (st.phase === 'night') return 'ночь ' + st.day;
    if (st.phase === 'vote' || st.phase === 'revote') return 'день ' + st.day + ' · голосование';
    return 'день ' + st.day;
  }

  // Над игрой: этап, «Правила», «Выйти» (с вопросом)
  function gameBar(st) {
    var playing = st.status === 'play';
    var b = el('span', { class: 'dk-bank', text: (st.test ? 'тестовая · ' : '') + phaseName(st) });
    var rules = el('button', { type: 'button', class: 'dk-quit sp-rules-btn', text: 'Правила', onclick: showRules });
    var quit = el('button', { type: 'button', class: 'dk-quit', text: 'Выйти', 'aria-expanded': String(!!K.quitAsk), 'data-dismiss-trigger': 'mf-quit',
      onclick: function () { K.quitAsk = !K.quitAsk; paint(true); } });
    var kids = [b, el('span', { class: 'sp-bar-acts' }, [rules, quit])];
    if (K.quitAsk) {
      if (A.dismissible) A.dismissible('mf-quit', function () { if (K.quitAsk) { K.quitAsk = false; paint(true); } });
      var text = playing && me().alive ? 'Выйти из игры? Ты выбудешь, и все увидят твою роль. Вернуться в эту партию будет нельзя.'
        : playing ? 'Выйти из комнаты? Вернуться в эту партию будет нельзя.' : 'Выйти из комнаты? В следующую партию тебя не позовут.';
      kids.push(el('div', { class: 'dk-quit-pop', role: 'dialog', 'aria-label': 'Выйти из игры?', 'data-dismiss': 'mf-quit' }, [
        el('p', { text: text }),
        el('div', { class: 'dk-quit-acts' }, [
          el('button', { type: 'button', class: 'btn small', text: 'Остаться', onclick: function () { K.quitAsk = false; paint(true); } }),
          el('button', { type: 'button', class: 'btn small danger', text: 'Выйти', disabled: K.busy,
            onclick: function () { K.quitAsk = false; act('mafia_leave', null, playing ? 'Ты вне игры' : null); } })
        ])
      ]));
    }
    return el('div', { class: 'dk-gamebar' }, kids);
  }

  /* ---------- до начала ---------- */
  function link(st) { return (A.siteUrl ? A.siteUrl() : location.origin + '/') + '?tab=mafia&room=' + st.code; }
  async function share(st) {
    var url = link(st), text = 'Заходи в «Мафию»: код ' + st.code;
    try { if (navigator.share) { await navigator.share({ title: 'Мафия', text: text, url: url }); return; } } catch (e) { if (e && e.name === 'AbortError') return; }
    try { await navigator.clipboard.writeText(url); A.toast('Ссылка скопирована'); } catch (e) { A.toast(url); }
  }
  function mafiaCount(n) { return Math.floor(n / 3); }
  function waitBox(st) {
    var box = el('div', { class: 'card duel-lobby sp-lobby' });
    var n = players().length;
    if (!st.test) {
      box.appendChild(el('p', { class: 'muted small sp-code-cap', text: 'Код комнаты' }));
      box.appendChild(el('p', { class: 'sp-code-big', text: st.code, 'aria-label': 'Код комнаты: ' + st.code.split('').join(' ') }));
      box.appendChild(el('div', { class: 'duel-acts' }, [el('button', { type: 'button', class: 'btn', text: 'Позвать по ссылке', onclick: function () { share(st); } })]));
    } else box.appendChild(el('p', { class: 'duel-big', text: 'Тестовая комната' }));
    box.appendChild(el('p', { class: 'duel-big', text: n < 5 ? 'Ждём игроков · ' + n + ' из 12' : 'В комнате ' + n + ' из 12' }));
    box.appendChild(el('div', { class: 'dk-seats' }, players().map(function (p) {
      var tag = p.bot ? 'бот' : p.creator ? 'хозяин' : '';
      return el('div', { class: 'dk-seat' }, [
        who(p, [A.avatar(p.name, p.color, true, p.avatar), el('span', { class: 'dk-seat-name', text: p.me ? p.name + ' (ты)' : p.name })], 'dk-who'),
        tag ? el('span', { class: 'dk-seat-tag', text: tag }) : null,
        st.test && p.bot && st.host ? el('button', { type: 'button', class: 'x dk-seat-x', 'aria-label': 'Убрать ' + p.name, text: '×', disabled: K.busy,
          onclick: function () { act('mafia_remove_bot', { p_bot: p.id }); } }) : null
      ]);
    })));
    if (st.host) box.appendChild(el('div', { class: 'sp-settings' }, [
      stepper('Обсуждение днём', st.day_min, 1, 10, minText, function (v) { act('mafia_settings', { p_day_min: v }); }, K.busy)]));
    else box.appendChild(el('p', { class: 'muted', text: 'Обсуждение днём — ' + minWord(st.day_min) }));
    box.appendChild(el('p', { class: 'muted small', text: n < 5 ? 'Играют от 5 человек.'
      : 'Мафии будет: ' + mafiaCount(n) + ', ещё комиссар и доктор.' + (st.host ? '' : ' Начнёт хозяин комнаты.') }));
    var acts = [];
    if (st.host) acts.push(el('button', { type: 'button', class: 'btn primary', text: 'Начать', disabled: n < 5 || K.busy || null, onclick: function () { act('mafia_start'); } }));
    if (st.test && st.host && n < 12) acts.push(el('button', { type: 'button', class: 'btn', text: 'Добавить бота', disabled: K.busy || null, onclick: function () { act('mafia_add_bot'); } }));
    acts.push(el('button', { type: 'button', class: 'btn', text: 'Выйти', disabled: K.busy || null, onclick: function () { act('mafia_leave'); } }));
    box.appendChild(el('div', { class: 'duel-acts' }, acts));
    box.appendChild(msgLine());
    box.appendChild(fold('rulesOpen', 'Правила', [rulesList()], 'dk-rules'));
    return box;
  }

  /* ---------- партия ---------- */
  // Своя карточка: закрыта, пока не нажмёшь (чтобы соседи не подсмотрели). У мафии — команда, у комиссара — проверки.
  function roleCard(st) {
    var my = me();
    var face;
    if (!K.reveal) face = [el('span', { class: 'sp-card-hint', text: 'Нажми, чтобы посмотреть свою роль' })];
    else {
      face = [el('span', { class: 'sp-card-cap', text: 'Твоя роль' }), el('b', { class: 'sp-card-title', text: ROLE[my.role] || '—' })];
      if (!my.alive) face.push(el('span', { class: 'sp-card-sub', text: 'Ты выбыл(а). Смотри молча — не подсказывай живым.' }));
      else face.push(el('span', { class: 'sp-card-sub', text: ROLE_HINT[my.role] || '' }));
      if (my.team) {
        var mates = my.team.filter(function (t) { return t.seat !== my.seat; });
        face.push(el('span', { class: 'sp-card-cap', text: 'Твоя команда' }));
        face.push(el('span', { class: 'sp-card-role', text: mates.length ? mates.map(function (t) { return nameOf(t.seat) + (t.alive ? '' : ' (выбыл(а))'); }).join(', ') : 'только ты' }));
      }
      if (my.checks) {
        var ks = Object.keys(my.checks);
        face.push(el('span', { class: 'sp-card-cap', text: 'Твои проверки' }));
        face.push(el('span', { class: 'sp-card-role', text: ks.length ? ks.map(function (s) { return nameOf(Number(s)) + ' — ' + (my.checks[s] ? 'мафия' : 'не мафия'); }).join('; ') : 'пока никого' }));
      }
    }
    return el('button', { type: 'button', class: 'sp-card mf-card' + (K.reveal ? ' open' : ''), 'aria-pressed': String(K.reveal),
      'aria-label': K.reveal ? 'Скрыть роль' : 'Показать свою роль', onclick: function () { K.reveal = !K.reveal; paint(true); } },
      face.concat([el('span', { class: 'sp-card-foot muted small', text: K.reveal ? 'Нажми ещё раз, чтобы скрыть' : '' })]));
  }

  function timerLine(label) {
    return el('div', { class: 'sp-clock-wrap' }, [el('span', { class: 'sp-clock', 'data-left': '1', role: 'timer', 'aria-label': 'Осталось времени' }), el('span', { class: 'muted small', text: label })]);
  }

  // Кнопки выбора игрока
  function seatButtons(list, onPick, selSeat, note) {
    return el('div', { class: 'sp-seatbtns' }, list.map(function (p) {
      var dis = note ? note(p) : null;
      return el('button', { type: 'button', class: 'btn sp-seatbtn', 'aria-pressed': selSeat != null ? String(selSeat === p.seat) : null, disabled: K.busy || !!dis || null,
        onclick: function () { onPick(p); } }, [A.avatar(p.name, p.color, true, p.avatar), el('span', { text: p.name + (p.me ? ' (ты)' : '') }), dis ? el('small', { class: 'muted', text: dis }) : null]);
    }));
  }

  // Ночь: одинаковый экран у всех живых — заголовок, таймер, выбор игрока. Подпись — по роли.
  function nightBox(st) {
    var my = me();
    var box = el('div', { class: 'card mf-night', role: 'status' });
    var intro = st.phase === 'intro';
    box.appendChild(el('p', { class: 'mf-phase-title', text: intro ? 'Город засыпает' : 'Ночь · город спит' }));
    box.appendChild(timerLine(intro ? 'до утра' : 'до утра — у всех одинаково'));
    if (intro) {
      box.appendChild(el('p', { class: 'muted', text: 'Вводная ночь: мафия знакомится, остальные спят. Посмотри свою роль на карточке ниже.' }));
      return box;
    }
    if (!my.alive) { box.appendChild(el('p', { class: 'muted', text: 'Ты выбыл(а) и ждёшь утра вместе со всеми.' })); return box; }
    var ask = { mafia: 'Кто покинет город? Выбор общий — договаривайтесь отметками.', commissar: 'Кого проверить этой ночью?',
      doctor: 'Кого вылечить этой ночью?', citizen: 'Кого ты подозреваешь? (ни на что не влияет)' }[my.role] || 'Сделай выбор';
    box.appendChild(el('p', { class: 'muted', text: ask }));
    var team = {};
    (my.team || []).forEach(function (t) { if (t.seat !== my.seat && t.pick != null) (team[t.pick] = team[t.pick] || []).push(nameOf(t.seat)); });
    var mateSeats = (my.team || []).map(function (t) { return t.seat; });
    box.appendChild(seatButtons(alive(), function (p) { act('mafia_pick', { p_seat: p.seat }); }, my.pick == null ? -1 : my.pick, function (p) {
      if (my.role === 'mafia' && mateSeats.indexOf(p.seat) >= 0) return p.me ? 'это ты' : 'команда';
      if ((my.role === 'citizen' || my.role === 'commissar') && p.me) return 'это ты';
      if (my.role === 'doctor' && p.seat === my.last_heal) return 'лечил(а) прошлой ночью';
      return null;
    }));
    var marks = Object.keys(team);
    if (marks.length) box.appendChild(el('p', { class: 'muted small mf-team-marks', text: 'Отметки команды: ' + marks.map(function (s) { return team[s].join(', ') + ' → ' + nameOf(Number(s)); }).join('; ') }));
    box.appendChild(el('p', { class: 'muted small', text: my.pick == null ? 'Выбор можно поменять до утра.' : 'Твой выбор: ' + nameOf(my.pick) + '. Можно поменять до утра.' }));
    return box;
  }

  function roleWord(r) { return ROLE_SHORT[r] || '—'; }
  function morningLine(st) {
    var n = st.night;
    if (!n) return el('p', { class: 'mf-news', text: 'Город проснулся. Знакомьтесь и ищите мафию.' });
    if (n.victim == null) return el('p', { class: 'mf-news', text: 'Утро: этой ночью никто не выбыл.' });
    return el('p', { class: 'mf-news' }, ['Утро: город покинул(а) ', el('b', { text: nameOf(n.victim) }), ' — ' + roleWord(n.role) + '.']);
  }

  function dayBox(st) {
    var my = me();
    var box = el('div', { class: 'card mf-day', role: 'status' });
    box.appendChild(morningLine(st));
    box.appendChild(timerLine('до голосования'));
    var all = alive(), ready = all.filter(function (p) { return p.ready; }).length;
    if (my.alive) {
      box.appendChild(el('p', { class: 'muted', text: 'Обсуждайте голосом, кто может быть мафией.' }));
      box.appendChild(el('div', { class: 'duel-acts' }, [el('button', { type: 'button', class: 'btn' + (my.ready ? '' : ' primary'), disabled: my.ready || K.busy || null,
        text: my.ready ? 'Ты готов(а) ✓' : 'Готов(а) к голосованию', onclick: function () { act('mafia_ready'); } })]));
    } else box.appendChild(el('p', { class: 'muted', text: 'Ты выбыл(а) — слушай молча.' }));
    box.appendChild(el('p', { class: 'muted small', text: 'Готовы ' + ready + ' из ' + all.length + '. Когда готовы все, голосование начнётся сразу.' }));
    return box;
  }

  function votesList(votes, title) {
    var keys = Object.keys(votes || {});
    if (!keys.length) return null;
    return el('div', { class: 'mf-votes' }, [el('p', { class: 'muted small', text: title }),
      el('ul', { class: 'mf-votes-list' }, keys.map(function (s) {
        var t = votes[s];
        return el('li', { text: nameOf(Number(s)) + ' → ' + (t === -1 ? 'воздержался(-лась)' : nameOf(t)) });
      }))]);
  }

  function voteBox(st) {
    var my = me();
    var re = st.phase === 'revote';
    var box = el('div', { class: 'card mf-vote', role: 'status' });
    box.appendChild(el('p', { class: 'mf-phase-title', text: re ? 'Переголосование' : 'Голосование' }));
    box.appendChild(timerLine('на голос'));
    if (re) {
      box.appendChild(el('p', { class: 'muted', text: 'Ничья между: ' + (st.candidates || []).map(nameOf).join(', ') + '. Голосуем только за них.' }));
      if (st.verdict) { var vl = votesList(st.verdict.votes, 'Как голосовали в первый раз:'); if (vl) box.appendChild(vl); }
    }
    var list = alive().filter(function (p) { return !p.me && (!re || (st.candidates || []).indexOf(p.seat) >= 0); });
    if (!my.alive) box.appendChild(el('p', { class: 'muted', text: 'Ты выбыл(а) и не голосуешь.' }));
    else if (my.vote == null) {
      box.appendChild(el('p', { class: 'muted', text: 'Кто должен покинуть город? Голосование открытое: после подсчёта все увидят, кто за кого.' }));
      var sel = K.sel;
      box.appendChild(seatButtons(list, function (p) { K.sel = p.seat; paint(true); }, sel == null ? -1 : sel));
      box.appendChild(el('div', { class: 'duel-acts' }, [
        el('button', { type: 'button', class: 'btn primary', disabled: sel == null || K.busy || null,
          text: sel == null ? 'Выбери игрока' : 'Голосовать: ' + nameOf(sel), onclick: function () { act('mafia_vote', { p_seat: sel }); } }),
        el('button', { type: 'button', class: 'btn', text: 'Воздержаться', disabled: K.busy || null, onclick: function () { act('mafia_vote', { p_seat: -1 }); } })]));
    } else box.appendChild(el('p', { class: 'muted', text: 'Твой голос: ' + (my.vote === -1 ? 'воздержаться' : nameOf(my.vote)) + '. Ждём остальных.' }));
    var all = alive(), done = all.filter(function (p) { return p.voted; }).length;
    box.appendChild(el('p', { class: 'muted small', text: 'Проголосовали ' + done + ' из ' + all.length + '.' }));
    return box;
  }

  function verdictText(v) {
    if (!v) return 'Голосование окончено';
    if (v.kind === 'out') return null;
    if (v.kind === 'tie') return 'Снова ничья — никто не выбывает';
    return 'Голосов нет — никто не выбывает';
  }
  function verdictBox(st, final) {
    var v = st.verdict;
    var box = el('div', { class: 'card mf-verdict', role: 'status' });
    var t = verdictText(v);
    if (t) box.appendChild(el('p', { class: 'mf-phase-title', text: t }));
    else box.appendChild(el('p', { class: 'mf-phase-title' }, ['Город решил: ', el('b', { text: nameOf(v.seat) }), ' покидает город — ' + roleWord(v.role) + '.']));
    if (v) { var vl = votesList(v.votes, 'Кто за кого:'); if (vl) box.appendChild(vl); }
    if (!final) box.appendChild(el('p', { class: 'muted small', 'data-left': 'night' }));
    return box;
  }

  // Игроки: живые и выбывшие (роль выбывших — словами), без связи, готовность, голос
  function tableBox(st) {
    return el('div', { class: 'dk-seats sp-seats mf-seats' }, players().map(function (p) {
      var tags = [];
      var gone = !p.alive || p.left;
      if (gone) {
        tags.push(p.out_how === 'left' || p.left ? 'вышел(а)' : 'выбыл(а)');
        if (p.role && !p.me) tags.push(roleWord(p.role));
      } else {
        if (!p.online) tags.push('нет связи');
        if (st.phase === 'day' && p.ready) tags.push('готов(а)');
        if ((st.phase === 'vote' || st.phase === 'revote') && p.voted) tags.push('✓ голос');
      }
      if (p.creator) tags.push('хозяин');
      return el('div', { class: 'dk-seat' + (gone ? ' out' : '') }, [
        who(p, [A.avatar(p.name, p.color, true, p.avatar), el('span', { class: 'dk-seat-name', text: (gone ? '✕ ' : '') + (p.me ? p.name + ' (ты)' : p.name) })], 'dk-who'),
        tags.length ? el('span', { class: 'dk-seat-tag', text: tags.join(' · ') }) : null
      ]);
    }));
  }

  function logLines(st) {
    var out = [];
    (st.log || []).slice().reverse().forEach(function (e) {
      if (e.kind === 'morning' && !e.intro) out.push(e.victim == null ? 'Утро: никто не выбыл.' : 'Утро: город покинул(а) ' + nameOf(e.victim) + ' — ' + roleWord(e.role) + '.');
      else if (e.kind === 'vote_out') out.push('Голосование: выбыл(а) ' + nameOf(e.seat) + ' — ' + roleWord(e.role) + '.');
      else if (e.kind === 'vote_tie') out.push('Голосование: ничья, никто не выбыл.');
      else if (e.kind === 'vote_none') out.push('Голосование: голосов нет, никто не выбыл.');
      else if (e.kind === 'left') out.push(nameOf(e.seat) + ' вышел(а) из игры — ' + roleWord(e.role) + '.');
    });
    return out;
  }
  function historyFold(st) {
    var lines = logLines(st);
    if (!lines.length) return null;
    return fold('histOpen', 'Что было', [el('ul', { class: 'mf-hist' }, lines.map(function (t) { return el('li', { text: t }); }))], 'mf-hist-fold');
  }

  function playBox(st) {
    var kids = [];
    if (st.phase === 'intro' || st.phase === 'night') kids.push(nightBox(st), roleCard(st));
    else if (st.phase === 'day') kids.push(dayBox(st), roleCard(st));
    else if (st.phase === 'vote' || st.phase === 'revote') kids.push(voteBox(st), roleCard(st));
    else if (st.phase === 'verdict') kids.push(verdictBox(st, false), roleCard(st));
    kids.push(msgLine(), tableBox(st), historyFold(st));
    return el('div', { class: 'sp-play mf-play' + (st.phase === 'intro' || st.phase === 'night' ? ' mf-dark' : '') }, kids.filter(Boolean));
  }

  function finishedBox(st) {
    var my = me();
    var kids = [];
    var title = st.winner === 'town' ? 'Победили мирные жители' : st.winner === 'mafia' ? 'Победила мафия'
      : st.end_reason === 'idle' ? 'Игра закончилась: долго никого не было на месте' : 'Игра окончена';
    var mine = st.winner && my.role ? ((my.role === 'mafia') === (st.winner === 'mafia')) : null;
    var box = el('div', { class: 'card dk-result sp-result mf-final' });
    box.appendChild(el('p', { class: 'duel-title' + (mine == null ? '' : mine ? ' win' : ' lose'), text: title }));
    if (mine != null) box.appendChild(el('p', { class: 'sp-res-me', text: mine ? 'Твоя команда победила!' : 'В этот раз твоя команда проиграла' }));
    if (st.verdict && st.verdict.kind === 'out') box.appendChild(el('p', { class: 'muted', text: 'Последнее голосование: выбыл(а) ' + nameOf(st.verdict.seat) + '.' }));
    box.appendChild(el('div', { class: 'dk-places sp-res-list' }, players().map(function (p) {
      var st2 = p.left ? 'вышел(а)' : !p.alive ? 'выбыл(а)' : 'в игре';
      return el('div', { class: 'dk-pl' + (p.me ? ' me' : '') + (p.role === 'mafia' ? ' sp-is-spy' : '') }, [
        who(p, [A.avatar(p.name, p.color, true, p.avatar), el('span', { class: 'dk-pl-name' }, [p.name + (p.me ? ' (ты)' : ''), el('small', { class: 'muted', text: ' · ' + st2 })])], 'dk-who'),
        el('span', { class: 'mf-role-tag', text: roleWord(p.role) })
      ]);
    })));
    kids.push(box);
    var h = historyFold(st);
    if (h) kids.push(h);
    var acts = [];
    if (st.host) {
      kids.push(el('div', { class: 'sp-settings' }, [stepper('Обсуждение днём', st.day_min, 1, 10, minText, function (v) { act('mafia_settings', { p_day_min: v }); }, K.busy)]));
      acts.push(el('button', { type: 'button', class: 'btn primary', text: 'Сыграть ещё', disabled: K.busy || null, onclick: function () { act('mafia_again'); } }));
    }
    acts.push(el('button', { type: 'button', class: 'btn', text: 'Выйти из комнаты', disabled: K.busy || null, onclick: function () { act('mafia_leave'); } }));
    kids.push(el('div', { class: 'duel-acts' }, acts));
    kids.push(el('p', { class: 'muted small', text: st.host ? '«Сыграть ещё» — новые роли для тех, кто на месте (нужно хотя бы пятеро).' : 'Новую партию может начать хозяин комнаты.' }));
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
    // ночные выборы не меняют номер версии комнаты (чтобы не подсказывать), поэтому в подпись входит и свой вид
    var sig = K.open ? 'room:' + K.open + ':' + (st ? st.version + ':' + st.status + ':' + st.phase + ':' + JSON.stringify(st.my) + ':' + players().map(function (p) { return p.online ? 1 : 0; }).join('') : '-') : 'list';
    if (!force && sig === K.sig && K.rootEl.childNodes.length) return;
    K.sig = sig;
    K.rootEl.replaceChildren.apply(K.rootEl, K.open ? roomScreen() : lobby());
    updateTimers();
  }

  function view() {
    if (!K.rootEl) K.rootEl = el('section', { class: 'sect dk sp mf', 'aria-label': 'Мафия' });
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
  window.Mafia = { view: withApi(view), enter: enter, leave: leave, isOpen: isOpen, open: withApi(openRoom), testRoom: testRoom,
    joinCode: joinCode, init: function () { A = window.AppAPI; } };
})();
