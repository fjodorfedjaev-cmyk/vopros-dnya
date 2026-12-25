/* «Шпион» («Настольные игры»): комнаты на 3–10 человек, игра голосом (рядом или на звонке), без монет и опыта.
   Всё решает база (таблицы shpion_rooms / shpion_players / shpion_places, функции shpion_*): место и роли, очередь
   вопросов, обвинения, голосования, время, очки. Телефон получает только свой вид (shpion_view): своё место и роль
   (шпион — только «Ты шпион»), кто спрашивает, кто проголосовал (но не за что), список мест. Связь с сайтом — window.AppAPI.
   Вход: общий список открытых комнат или код из 6 знаков / ссылка «?tab=shpion&room=КОД». */
(function () {
  'use strict';
  var A = null;
  var K = {
    list: null, listErr: null, form: false, rounds: 3, adj: 0, code: '', listPoll: null,
    open: null, st: null, offset: 0, rtt: 1e9, poll: null, timer: null,
    rootEl: null, sig: '', busy: false, msg: '', msgErr: false,
    admin: false, test: false, quitAsk: false,
    pick: null,          // 'accuse' — выбираю, кого обвинить; 'stop' — шпион подтверждает «назвать место»
    sel: null,           // выбранное место (шпион) или игрок (голосование) до подтверждения
    reveal: false, revealRound: -1
  };

  function el() { return A.el.apply(null, arguments); }
  function plural(n, a, b, c) { return A.plural ? A.plural(n, a, b, c) : c; }
  function pointsWord(n) { return n + ' ' + plural(n, 'очко', 'очка', 'очков'); }
  async function rpc(name, args) {
    var r = await A.sb().rpc(name, args || {});
    if (r.error) throw r.error;
    return r.data;
  }
  function errText(e) {
    var m = String((e && (e.message || e.error)) || e || '');
    if (/shpion_off/.test(m)) return 'Игра пока выключена.';
    if (/shpion_busy/.test(m)) return 'Ты уже в другой комнате «Шпиона» — сначала выйди из неё.';
    if (/shpion_limit/.test(m)) return 'За час открыто слишком много комнат — попробуй позже.';
    if (/shpion_full/.test(m)) return 'В комнате уже 10 человек.';
    if (/shpion_few/.test(m)) return 'Начать можно, когда в комнате хотя бы трое.';
    if (/shpion_not_host/.test(m)) return 'Это может только хозяин комнаты.';
    if (/shpion_no_code/.test(m)) return 'Комнаты с таким кодом нет.';
    if (/shpion_bad_settings/.test(m)) return 'Раундов — от 1 до 10, время — ±2 минуты.';
    if (/shpion_phase/.test(m)) return 'Сейчас это сделать нельзя.';
    if (/shpion_not_asker/.test(m)) return 'Сейчас спрашивает другой игрок.';
    if (/shpion_bad_target/.test(m)) return 'Этого игрока выбрать нельзя.';
    if (/shpion_accused/.test(m)) return 'В этом раунде обвинение уже было за тобой.';
    if (/shpion_voted/.test(m)) return 'Выбор уже сделан.';
    if (/shpion_no_vote/.test(m)) return 'В этом голосовании ты не участвуешь.';
    if (/shpion_not_spy/.test(m)) return 'Это может только шпион.';
    if (/shpion_gone/.test(m)) return 'Эта комната уже неактуальна.';
    if (/room_unavailable/.test(m)) return 'Эта комната недоступна.';
    if (/restricted/.test(m)) return 'Аккаунт ограничен: открывать комнаты нельзя.';
    if (/not_admin/.test(m)) return 'Это может только админ.';
    if (/failed to fetch|network|load failed/i.test(m)) return 'Нет связи. Попробуй ещё раз.';
    return 'Что-то пошло не так.';
  }

  var RULES = [
    'Играют 3–10 человек — голосом: рядом или на звонке. Чата в игре нет.',
    'В начале раунда все, кроме шпиона, узнают одно и то же место и свою роль в нём. Шпион места не знает. Если игроков 9–10, шпионов двое.',
    'Задавайте друг другу вопросы о месте. Кого спросили — тот отвечает и спрашивает следующего, но не того, кто спросил его. Отвечай так, чтобы свои поняли, а шпион не догадался.',
    'Обвинение: раз за раунд каждый может остановить время и назвать подозреваемого. Если все остальные согласны — раунд окончен. Нет — время идёт дальше.',
    'Шпион в любой момент может раскрыться и назвать место. Угадал — победа шпиона, не угадал — победа остальных.',
    'Время вышло — все тайно выбирают подозреваемого. Выбрали шпиона все, кроме него самого — он пойман. Иначе победил шпион.',
    'Очки. Победил шпион — ему +2, и ещё +2, если он сам угадал место или все обвинили невиновного. Победили остальные — каждому, кто не шпион, +1, а тому, кто успешно обвинил, ещё +1.',
    'Время раунда: 3–4 игрока — 6 минут, 5–6 — 7, 7–8 — 8, 9–10 — 9. Хозяин комнаты может прибавить или убавить до 2 минут.',
    'Кто без связи — его голос не ждём; вернулся — играет дальше. «Выйти» — выбыл до конца игры. Меньше трёх игроков — игра окончена.',
    'Монет и опыта за «Шпиона» нет — играем ради удовольствия.'
  ];
  function rulesList() { return el('ul', { class: 'dk-rules-list' }, RULES.map(function (t) { return el('li', { text: t }); })); }

  /* ---------- список комнат ---------- */
  async function loadList() {
    var before = JSON.stringify(K.list || null);
    try { K.list = (await rpc('shpion_list')) || []; K.listErr = null; } catch (e) { K.listErr = e; }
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
  function roundsWord(n) { return n + ' ' + plural(n, 'раунд', 'раунда', 'раундов'); }

  function lobby() {
    var out = [];
    out.push(el('div', { class: 'duel-head' }, [
      el('h2', { text: 'Шпион' }),
      el('button', { type: 'button', class: 'btn' + (K.form ? '' : ' primary'), text: K.form ? 'Закрыть' : 'Новая комната',
        'data-dismiss-trigger': 'sp-form', onclick: function () { K.form = !K.form; paint(true); } })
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
      line = n + ' из 10 · ' + roundsWord(r.rounds) + (r.test ? ' · с ботами' : '');
      cls = ' incoming';
      acts.push(el('button', { type: 'button', class: 'btn primary', text: r.status === 'play' ? 'Вернуться' : 'Открыть', onclick: function () { openRoom(r.id); } }));
    } else {
      title = r.host_name || 'Комната';
      line = n + ' из 10 · ' + roundsWord(r.rounds);
      if (n < 10) {
        var jb = el('button', { type: 'button', class: 'btn primary', text: 'Войти' });
        jb.addEventListener('click', async function () {
          jb.disabled = true;
          try { await rpc('shpion_join', { p_room: r.id }); openRoom(r.id); }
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

  // Плюс-минус: число раундов и поправка ко времени
  function stepper(label, value, min, max, fmt, onSet, disabled) {
    var out = el('b', { class: 'sp-step-val', text: fmt(value), 'aria-live': 'polite' });
    function set(v) { if (v < min || v > max) return; onSet(v); }
    return el('div', { class: 'sp-step' }, [
      el('span', { class: 'sp-step-label', text: label }),
      el('div', { class: 'sp-step-ctl' }, [
        el('button', { type: 'button', class: 'btn sp-step-btn', 'aria-label': label + ': меньше', text: '−', disabled: disabled || value <= min || null, onclick: function () { set(value - 1); } }),
        out,
        el('button', { type: 'button', class: 'btn sp-step-btn', 'aria-label': label + ': больше', text: '+', disabled: disabled || value >= max || null, onclick: function () { set(value + 1); } })
      ])
    ]);
  }
  function adjText(v) { return v === 0 ? 'обычное' : (v > 0 ? '+' : '−') + Math.abs(v) + ' мин'; }

  function createForm() {
    var msg = el('p', { class: 'msg', role: 'status' });
    var go = el('button', { type: 'button', class: 'btn primary duel-go', text: K.test ? 'Открыть тестовую комнату' : 'Открыть комнату' });
    go.addEventListener('click', async function () {
      go.disabled = true;
      try {
        var id = await rpc('shpion_create', { p_rounds: K.rounds, p_adj: K.adj, p_test: !!K.test });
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
    if (A.dismissible) A.dismissible('sp-form', function () { if (K.form) { K.form = false; paint(true); } }, { blankOnly: true });
    return el('div', { class: 'card duel-form sp-form', 'data-dismiss': 'sp-form' }, [testRow,
      stepper('Раунды', K.rounds, 1, 10, String, function (v) { K.rounds = v; paint(true); }),
      stepper('Время раунда', K.adj, -2, 2, adjText, function (v) { K.adj = v; paint(true); }),
      el('p', { class: 'muted small', text: 'Играют от 3 до 10 человек. Время зависит от числа игроков: от 6 до 9 минут.' }), go, msg]);
  }

  function codeForm() {
    var msg = el('p', { class: 'msg', role: 'status' });
    var input = el('input', { type: 'text', class: 'sp-code-in', id: 'sp-code', maxlength: '6', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false',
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
      try { var id = await rpc('shpion_join_code', { p_code: K.code }); K.code = ''; openRoom(Number(id)); }
      catch (e) { msg.className = 'msg err'; msg.textContent = errText(e); btn.disabled = false; }
    }
    input.addEventListener('keydown', function (ev) { if (ev.key === 'Enter') goCode(); });
    btn.addEventListener('click', goCode);
    return el('div', { class: 'card sp-code' }, [el('div', { class: 'sp-code-row' }, [input, btn]), msg]);
  }

  // Ссылка «?tab=shpion&room=КОД»: войти и открыть
  async function joinCode(code) {
    if (!A) A = window.AppAPI;
    code = String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
    if (code.length !== 6) return;
    try { var id = await rpc('shpion_join_code', { p_code: code }); openRoom(Number(id)); }
    catch (e) { A.toast(errText(e)); }
  }

  /* ---------- комната ---------- */
  function isOpen() { return !!K.open; }
  function openRoom(id) {
    K.open = id; K.st = null; K.sig = ''; K.msg = ''; K.rtt = 1e9; K.quitAsk = false; K.pick = null; K.sel = null; K.reveal = false; K.revealRound = -1;
    stopListPoll();
    paint(true);
    window.scrollTo(0, 0);
    startPoll();
  }
  function closeRoom() {
    stopPoll();
    K.open = null; K.st = null; K.sig = ''; K.quitAsk = false; K.pick = null; K.sel = null;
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
      var st = await rpc('shpion_view', { p_room: id });
      var t1 = Date.now();
      if (!st || K.open !== id) return;
      if (t1 - t0 <= K.rtt) { K.rtt = t1 - t0; K.offset = st.server_ms - (t0 + t1) / 2; }
      var was = K.st;
      K.st = st;
      if (!was || was.round !== st.round || was.phase !== st.phase) { K.pick = null; K.sel = null; }
      if (st.round !== K.revealRound) { K.reveal = false; K.revealRound = st.round; }
      paint();
    } catch (e) {
      if (/shpion_gone|room_unavailable/.test(String(e && e.message))) { A.toast('Комнаты больше нет'); closeRoom(); }
    } finally { ticking = false; }
  }

  function msLeft() { var st = K.st; return st && st.deadline_ms ? Math.max(0, st.deadline_ms - (Date.now() + K.offset)) : null; }
  function clock(ms) { var s = Math.ceil(ms / 1000); return Math.floor(s / 60) + ':' + (s % 60 < 10 ? '0' : '') + s % 60; }
  function updateTimers() {
    if (!K.st || !K.rootEl) return;
    var left = msLeft();
    K.rootEl.querySelectorAll('[data-left]').forEach(function (n) {
      var t = left == null ? '' : clock(left);
      if (n.getAttribute('data-left') === 'auto') t = left == null ? '' : 'Следующий раунд начнётся сам через ' + Math.ceil(left / 1000) + ' с';
      if (n.textContent !== t) n.textContent = t;
      if (n.classList.contains('sp-clock')) n.classList.toggle('low', left != null && left < 30000);
    });
  }

  async function act(name, args, okToast) {
    if (K.busy) return;
    K.busy = true; K.msg = '';
    paint(true);
    try {
      await rpc(name, Object.assign({ p_room: K.open }, args || {}));
      if (okToast) A.toast(okToast);
      K.pick = null; K.sel = null;
      if (name === 'shpion_leave') { K.busy = false; closeRoom(); return; }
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
  function active() { return players().filter(function (p) { return !p.out; }); }
  function nameOf(seat) { var p = playerAt(seat); return p ? p.name + (p.me ? ' (ты)' : '') : 'Игрок'; }
  function placeName(id) { var l = (K.st && K.st.places) || []; for (var i = 0; i < l.length; i++) if (l[i].id === id) return l[i].name; return '—'; }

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
    var ov = el('div', { class: 'kc-overlay pf-overlay md-overlay', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Правила «Шпиона»' });
    var sheet = el('div', { class: 'pf md-sheet sp-rules-sheet' });
    function onKey(ev) { if (ev.key === 'Escape') { ev.stopPropagation(); close(); } }
    function close() { document.removeEventListener('keydown', onKey, true); ov.remove(); if (!document.querySelector('.kc-overlay')) document.body.classList.remove('pf-lock'); }
    document.addEventListener('keydown', onKey, true);
    ov.addEventListener('click', function (ev) { if (ev.target === ov) close(); });
    sheet.append(
      el('button', { type: 'button', class: 'pf-close kc-close', 'aria-label': 'Закрыть', text: '×', onclick: close }),
      el('h3', { class: 'md-sub', text: 'Правила «Шпиона»' }),
      rulesList(),
      el('div', { class: 'kc-actions' }, [el('button', { type: 'button', class: 'btn', text: 'Понятно', onclick: close })]));
    ov.appendChild(sheet); document.body.appendChild(ov); document.body.classList.add('pf-lock');
  }

  // Над игрой: раунд, «Правила», «Выйти» (с вопросом)
  function gameBar(st) {
    var playing = st.status === 'play';
    var b = el('span', { class: 'dk-bank', text: (st.test ? 'тестовая · ' : '') + 'раунд ' + st.round + ' из ' + st.rounds });
    var rules = el('button', { type: 'button', class: 'dk-quit sp-rules-btn', text: 'Правила', onclick: showRules });
    var quit = el('button', { type: 'button', class: 'dk-quit', text: playing ? 'Выйти' : 'К комнатам', 'aria-expanded': String(!!K.quitAsk && playing), 'data-dismiss-trigger': 'sp-quit',
      onclick: function () { if (!playing) { closeRoom(); return; } K.quitAsk = !K.quitAsk; paint(true); } });
    var kids = [b, el('span', { class: 'sp-bar-acts' }, [rules, quit])];
    if (K.quitAsk && playing) {
      if (A.dismissible) A.dismissible('sp-quit', function () { if (K.quitAsk) { K.quitAsk = false; paint(true); } });
      kids.push(el('div', { class: 'dk-quit-pop', role: 'dialog', 'aria-label': 'Выйти из игры?', 'data-dismiss': 'sp-quit' }, [
        el('p', { text: 'Выйти из игры? Вернуться в эту партию будет нельзя.' }),
        el('div', { class: 'dk-quit-acts' }, [
          el('button', { type: 'button', class: 'btn small', text: 'Остаться', onclick: function () { K.quitAsk = false; paint(true); } }),
          el('button', { type: 'button', class: 'btn small danger', text: 'Выйти', disabled: K.busy,
            onclick: function () { K.quitAsk = false; act('shpion_leave', null, 'Ты вне игры'); } })
        ])
      ]));
    }
    return el('div', { class: 'dk-gamebar' }, kids);
  }

  /* ---------- до начала ---------- */
  function link(st) { return (A.siteUrl ? A.siteUrl() : location.origin + '/') + '?tab=shpion&room=' + st.code; }
  async function share(st) {
    var url = link(st), text = 'Заходи в «Шпиона»: код ' + st.code;
    try { if (navigator.share) { await navigator.share({ title: 'Шпион', text: text, url: url }); return; } } catch (e) { if (e && e.name === 'AbortError') return; }
    try { await navigator.clipboard.writeText(url); A.toast('Ссылка скопирована'); } catch (e) { A.toast(url); }
  }
  function waitBox(st) {
    var box = el('div', { class: 'card duel-lobby sp-lobby' });
    var n = players().length;
    if (!st.test) {
      box.appendChild(el('p', { class: 'muted small sp-code-cap', text: 'Код комнаты' }));
      box.appendChild(el('p', { class: 'sp-code-big', text: st.code, 'aria-label': 'Код комнаты: ' + st.code.split('').join(' ') }));
      box.appendChild(el('div', { class: 'duel-acts' }, [el('button', { type: 'button', class: 'btn', text: 'Позвать по ссылке', onclick: function () { share(st); } })]));
    } else box.appendChild(el('p', { class: 'duel-big', text: 'Тестовая комната' }));
    box.appendChild(el('p', { class: 'duel-big', text: n < 3 ? 'Ждём игроков · ' + n + ' из 10' : 'В комнате ' + n + ' из 10' }));
    box.appendChild(el('div', { class: 'dk-seats' }, players().map(function (p) {
      var tag = p.bot ? 'бот' : p.creator ? 'хозяин' : '';
      return el('div', { class: 'dk-seat' }, [
        who(p, [A.avatar(p.name, p.color, true, p.avatar), el('span', { class: 'dk-seat-name', text: p.me ? p.name + ' (ты)' : p.name })], 'dk-who'),
        tag ? el('span', { class: 'dk-seat-tag', text: tag }) : null,
        st.test && p.bot && st.host ? el('button', { type: 'button', class: 'x dk-seat-x', 'aria-label': 'Убрать ' + p.name, text: '×', disabled: K.busy,
          onclick: function () { act('shpion_remove_bot', { p_bot: p.id }); } }) : null
      ]);
    })));
    if (st.host) {
      box.appendChild(el('div', { class: 'sp-settings' }, [
        stepper('Раунды', st.rounds, 1, 10, String, function (v) { act('shpion_settings', { p_rounds: v, p_adj: st.adj }); }, K.busy),
        stepper('Время раунда', st.adj, -2, 2, adjText, function (v) { act('shpion_settings', { p_rounds: st.rounds, p_adj: v }); }, K.busy)
      ]));
    } else {
      box.appendChild(el('p', { class: 'muted', text: roundsWord(st.rounds) + ' · время раунда ' + adjText(st.adj) }));
    }
    var mins = Math.max(1, st.minutes + st.adj);
    box.appendChild(el('p', { class: 'muted small', text: n < 3 ? 'Играют от 3 человек.' : 'Раунд — ' + mins + ' мин.' + (st.host ? '' : ' Начнёт хозяин комнаты.') }));
    var acts = [];
    if (st.host) acts.push(el('button', { type: 'button', class: 'btn primary', text: 'Начать', disabled: n < 3 || K.busy || null, onclick: function () { act('shpion_start'); } }));
    if (st.test && st.host && n < 10) acts.push(el('button', { type: 'button', class: 'btn', text: 'Добавить бота', disabled: K.busy || null, onclick: function () { act('shpion_add_bot'); } }));
    acts.push(el('button', { type: 'button', class: 'btn', text: 'Выйти', disabled: K.busy || null, onclick: function () { act('shpion_leave'); } }));
    box.appendChild(el('div', { class: 'duel-acts' }, acts));
    box.appendChild(msgLine());
    box.appendChild(fold('rulesOpen', 'Правила', [rulesList()], 'dk-rules'));
    return box;
  }

  /* ---------- раунд ---------- */
  // Своя карточка: закрыта, пока не нажмёшь (чтобы соседи не подсмотрели)
  function roleCard(st) {
    var my = st.my || {};
    var face;
    if (!K.reveal) face = [el('span', { class: 'sp-card-hint', text: 'Нажми, чтобы посмотреть свою карточку' })];
    else if (my.spy) face = [el('b', { class: 'sp-card-title', text: 'Ты шпион' }), el('span', { class: 'sp-card-sub', text: 'Места ты не знаешь. Слушай ответы и попробуй угадать.' })];
    else face = [el('span', { class: 'sp-card-cap', text: 'Место' }), el('b', { class: 'sp-card-title', text: my.place || '—' }),
      el('span', { class: 'sp-card-cap', text: 'Твоя роль' }), el('span', { class: 'sp-card-role', text: my.role || '—' })];
    return el('button', { type: 'button', class: 'sp-card' + (K.reveal ? ' open' : '') + (K.reveal && my.spy ? ' spy' : ''), 'aria-pressed': String(K.reveal),
      'aria-label': K.reveal ? 'Скрыть карточку' : 'Показать свою карточку', onclick: function () { K.reveal = !K.reveal; paint(true); } },
      face.concat([el('span', { class: 'sp-card-foot muted small', text: K.reveal ? 'Нажми ещё раз, чтобы скрыть' : '' })]));
  }

  function timerLine(st, paused) {
    if (paused) return el('div', { class: 'sp-clock-wrap' }, [el('span', { class: 'sp-clock paused', text: clock(st.left_ms || 0) }), el('span', { class: 'muted small', text: 'время раунда на паузе' })]);
    return el('div', { class: 'sp-clock-wrap' }, [el('span', { class: 'sp-clock', 'data-left': '1', role: 'timer', 'aria-label': 'Осталось времени' }), el('span', { class: 'muted small', text: 'до конца раунда' })]);
  }

  // Кнопки выбора игрока (обвинить / голосовать / кого спросил)
  function seatButtons(list, onPick, selSeat, note) {
    return el('div', { class: 'sp-seatbtns' }, list.map(function (p) {
      var dis = note ? note(p) : null;
      return el('button', { type: 'button', class: 'btn sp-seatbtn', 'aria-pressed': selSeat != null ? String(selSeat === p.seat) : null, disabled: K.busy || !!dis || null,
        onclick: function () { onPick(p); } }, [A.avatar(p.name, p.color, true, p.avatar), el('span', { text: p.name }), dis ? el('small', { class: 'muted', text: dis }) : null]);
    }));
  }

  function askerBox(st) {
    var me = st.my || {};
    var asker = playerAt(st.asker);
    var box = el('div', { class: 'card sp-ask' });
    if (!asker) return box;
    if (asker.seat === me.seat) {
      box.appendChild(el('p', { class: 'sp-ask-title', text: 'Твоя очередь спрашивать' }));
      box.appendChild(el('p', { class: 'muted small', text: 'Задай вопрос вслух и отметь, кого спросил(а). Спрашивать того, кто спросил тебя, нельзя.' }));
      box.appendChild(seatButtons(active().filter(function (p) { return !p.me; }), function (p) { act('shpion_asked', { p_seat: p.seat }); }, null,
        function (p) { return p.seat === st.asked_by ? 'спросил(а) тебя' : null; }));
    } else {
      box.appendChild(el('p', { class: 'sp-ask-title' }, ['Спрашивает: ', el('b', { text: asker.name })]));
      if (st.asked_by != null) box.appendChild(el('p', { class: 'muted small', text: 'Перед этим спрашивал(а): ' + nameOf(st.asked_by) }));
      if (asker.out || !asker.online) {
        box.appendChild(el('p', { class: 'muted small', text: asker.out ? 'Игрок вышел.' : 'Игрок без связи.' }));
        box.appendChild(el('div', { class: 'duel-acts' }, [el('button', { type: 'button', class: 'btn', text: 'Спрашиваю я', disabled: K.busy || null, onclick: function () { act('shpion_take_turn'); } })]));
      }
    }
    return box;
  }

  // Обвинить / назвать место
  function actionsBox(st) {
    var me = st.my || {};
    var box = el('div', { class: 'card sp-acts' });
    if (K.pick === 'accuse') {
      box.appendChild(el('p', { class: 'sp-ask-title', text: 'Кого обвинить?' }));
      box.appendChild(el('p', { class: 'muted small', text: 'Время остановится, остальные проголосуют. Обвинить можно один раз за раунд.' }));
      box.appendChild(seatButtons(active().filter(function (p) { return !p.me; }), function (p) { act('shpion_accuse', { p_seat: p.seat }); }));
      box.appendChild(el('div', { class: 'duel-acts' }, [el('button', { type: 'button', class: 'btn', text: 'Отмена', onclick: function () { K.pick = null; paint(true); } })]));
      return box;
    }
    if (K.pick === 'stop') {
      box.appendChild(el('p', { class: 'sp-ask-title', text: 'Назвать место?' }));
      box.appendChild(el('p', { class: 'muted small', text: 'Время остановится, и все узнают, что ты шпион. Угадаешь — победа, нет — проигрыш.' }));
      box.appendChild(el('div', { class: 'duel-acts' }, [
        el('button', { type: 'button', class: 'btn primary', text: 'Да, назвать место', disabled: K.busy || null, onclick: function () { act('shpion_stop'); } }),
        el('button', { type: 'button', class: 'btn', text: 'Отмена', onclick: function () { K.pick = null; paint(true); } })]));
      return box;
    }
    var acts = [];
    if (st.phase === 'talk') {
      acts.push(el('button', { type: 'button', class: 'btn', text: me.accused ? 'Обвинение уже было' : 'Обвинить…', disabled: me.accused || K.busy || null,
        onclick: function () { K.pick = 'accuse'; paint(true); } }));
    }
    if (me.spy) acts.push(el('button', { type: 'button', class: 'btn sp-spy-btn', text: 'Я шпион — назвать место', disabled: K.busy || null, onclick: function () { K.pick = 'stop'; paint(true); } }));
    if (!acts.length) return null;
    return el('div', { class: 'sp-acts-row' }, acts);
  }

  function accuseBox(st) {
    var me = st.my || {};
    var box = el('div', { class: 'card sp-accuse', role: 'status' });
    box.appendChild(el('p', { class: 'sp-ask-title' }, [el('b', { text: nameOf(st.accuser) }), ' обвиняет: ', el('b', { text: nameOf(st.suspect) })]));
    box.appendChild(el('div', { class: 'sp-clock-wrap' }, [el('span', { class: 'sp-clock small', 'data-left': '1', role: 'timer' }), el('span', { class: 'muted small', text: 'на голосование' })]));
    if (me.seat === st.suspect) box.appendChild(el('p', { class: 'muted', text: 'Тебя подозревают. Объясни вслух, почему это не ты.' }));
    else if (me.seat === st.accuser) box.appendChild(el('p', { class: 'muted', text: 'Ты обвиняешь — ждём, что скажут остальные.' }));
    else if (me.vote == null) {
      box.appendChild(el('p', { class: 'muted', text: 'Это шпион?' }));
      box.appendChild(el('div', { class: 'duel-acts sp-yesno' }, [
        el('button', { type: 'button', class: 'btn primary', text: 'Да, шпион', disabled: K.busy || null, onclick: function () { act('shpion_vote', { p_yes: true }); } }),
        el('button', { type: 'button', class: 'btn', text: 'Нет', disabled: K.busy || null, onclick: function () { act('shpion_vote', { p_yes: false }); } })]));
    } else box.appendChild(el('p', { class: 'muted', text: 'Твой ответ: ' + (me.vote === 'yes' ? '«да, шпион»' : '«нет»') + '. Ждём остальных.' }));
    var need = active().filter(function (p) { return p.seat !== st.suspect && p.seat !== st.accuser; });
    var done = need.filter(function (p) { return p.voted; }).length;
    box.appendChild(el('p', { class: 'muted small', text: 'Ответили ' + done + ' из ' + need.length + '. Обвинение пройдёт, только если согласятся все.' }));
    return box;
  }

  function guessBox(st) {
    var me = st.my || {};
    var spies = players().filter(function (p) { return p.spy; });
    var box = el('div', { class: 'card sp-guess', role: 'status' });
    box.appendChild(el('p', { class: 'sp-ask-title' }, [spies.length > 1 ? 'Шпионы раскрылись: ' : 'Шпион раскрылся: ',
      el('b', { text: spies.map(function (p) { return p.name + (p.me ? ' (ты)' : ''); }).join(' и ') })]));
    box.appendChild(el('div', { class: 'sp-clock-wrap' }, [el('span', { class: 'sp-clock small', 'data-left': '1', role: 'timer' }), el('span', { class: 'muted small', text: 'чтобы назвать место' })]));
    if (me.spy && me.guess == null) {
      box.appendChild(el('p', { class: 'muted', text: 'Где все находятся? Выбери место и подтверди.' }));
      box.appendChild(el('div', { class: 'sp-places pick', 'data-keep': 'places' }, (st.places || []).map(function (l) {
        return el('button', { type: 'button', class: 'sp-place', 'aria-pressed': String(K.sel === l.id), disabled: K.busy || null, text: l.name,
          onclick: function () { K.sel = l.id; paint(true); } });
      })));
      box.appendChild(el('div', { class: 'duel-acts' }, [el('button', { type: 'button', class: 'btn primary', disabled: K.sel == null || K.busy || null,
        text: K.sel == null ? 'Выбери место' : 'Назвать: ' + placeName(K.sel), onclick: function () { act('shpion_guess', { p_place: K.sel }); } })]));
    } else if (me.spy) box.appendChild(el('p', { class: 'muted', text: 'Ты назвал(а): ' + placeName(me.guess) + '. Ждём второго шпиона.' }));
    else box.appendChild(el('p', { class: 'muted', text: spies.length > 1 ? 'Шпионы выбирают место…' : 'Шпион выбирает место…' }));
    return box;
  }

  function voteBox(st) {
    var me = st.my || {};
    var box = el('div', { class: 'card sp-vote', role: 'status' });
    box.appendChild(el('p', { class: 'sp-ask-title', text: 'Время вышло! Кто шпион?' }));
    box.appendChild(el('div', { class: 'sp-clock-wrap' }, [el('span', { class: 'sp-clock small', 'data-left': '1', role: 'timer' }), el('span', { class: 'muted small', text: 'на выбор' })]));
    if (me.vote == null) {
      box.appendChild(el('p', { class: 'muted', text: 'Выбор тайный: другие увидят только, что ты проголосовал(а).' }));
      var sel = K.sel;
      box.appendChild(seatButtons(active().filter(function (p) { return !p.me; }), function (p) { K.sel = p.seat; paint(true); }, sel == null ? -1 : sel));
      box.appendChild(el('div', { class: 'duel-acts' }, [el('button', { type: 'button', class: 'btn primary', disabled: sel == null || K.busy || null,
        text: sel == null ? 'Выбери игрока' : 'Выбрать: ' + nameOf(sel), onclick: function () { act('shpion_pick', { p_seat: sel }); } })]));
    } else box.appendChild(el('p', { class: 'muted', text: 'Твой выбор: ' + nameOf(Number(me.vote)) + '. Ждём остальных.' }));
    var all = active(), done = all.filter(function (p) { return p.voted; }).length;
    box.appendChild(el('p', { class: 'muted small', text: 'Выбрали ' + done + ' из ' + all.length + '.' }));
    return box;
  }

  // Список игроков в раунде: очки, кто спрашивает, кто ответил, без связи / вышел (словами, не только цветом)
  function tableBox(st) {
    return el('div', { class: 'dk-seats sp-seats' }, players().map(function (p) {
      var tags = [];
      if (p.out) tags.push('вышел(а)');
      else {
        if (!p.online) tags.push('нет связи');
        if (st.phase === 'talk' && p.seat === st.asker) tags.push('спрашивает');
        if ((st.phase === 'accuse' || st.phase === 'vote') && p.voted) tags.push('✓ ответил(а)');
        if (st.phase === 'guess' && p.spy) tags.push(p.guessed ? 'шпион ✓' : 'шпион');
      }
      return el('div', { class: 'dk-seat' + (p.out ? ' out' : '') + (st.phase === 'talk' && p.seat === st.asker ? ' on' : '') }, [
        who(p, [A.avatar(p.name, p.color, true, p.avatar), el('span', { class: 'dk-seat-name', text: p.me ? p.name + ' (ты)' : p.name })], 'dk-who'),
        tags.length ? el('span', { class: 'dk-seat-tag', text: tags.join(' · ') }) : null,
        el('span', { class: 'sp-score', text: pointsWord(p.score) })
      ]);
    }));
  }

  function placesFold(st) {
    return fold('placesOpen', 'Все места (' + (st.places || []).length + ')', [el('div', { class: 'sp-places' }, (st.places || []).map(function (l) {
      return el('span', { class: 'sp-place', text: l.name });
    }))], 'sp-places-fold');
  }

  function playBox(st) {
    var kids = [];
    if (st.phase === 'talk') {
      kids.push(timerLine(st, false), roleCard(st), askerBox(st), actionsBox(st));
    } else if (st.phase === 'accuse') {
      kids.push(timerLine(st, true), accuseBox(st), roleCard(st), actionsBox(st));
    } else if (st.phase === 'guess') {
      kids.push(guessBox(st), roleCard(st));
    } else if (st.phase === 'vote') {
      kids.push(voteBox(st), roleCard(st));
    } else if (st.phase === 'result') {
      kids.push(resultBox(st));
    }
    kids.push(msgLine());
    if (st.phase !== 'result') kids.push(tableBox(st), placesFold(st));
    return el('div', { class: 'sp-play' }, kids.filter(Boolean));
  }

  var OUTCOME = {
    accuse_spy: ['Шпион пойман!', true], vote_spy: ['Шпион пойман общим голосованием!', true], guess_wrong: ['Шпион не угадал место', true],
    accuse_innocent: ['Обвинили невиновного — победа шпиона', false], vote_innocent: ['Выбрали невиновного — победа шпиона', false],
    vote_none: ['Шпиона не вычислили — победа шпиона', false], guess_right: ['Шпион угадал место!', false],
    spy_left: ['Шпион вышел — раунд не засчитан', null], few: ['Игроков осталось меньше трёх', null]
  };
  function outcomeCard(st, o) {
    var me = st.my || {};
    var spies = o.spies || [];
    var many = spies.length > 1;
    var info = OUTCOME[o.kind] || ['Раунд окончен', null];
    var title = info[0];
    if (many) title = title.replace('Шпион пойман', 'Один шпион пойман').replace('победа шпиона', 'победа шпионов').replace('Шпиона не', 'Шпионов не').replace('Шпион не угадал', 'Шпионы не угадали').replace('Шпион угадал', 'Шпионы угадали');
    var iSpy = spies.indexOf(me.seat) >= 0;
    var myDelta = o.delta ? Number(o.delta[String(me.seat)] || 0) : 0;
    var mood = info[1] == null ? '' : myDelta > 0 ? ' win' : ' lose';
    var box = el('div', { class: 'card dk-result sp-result' });
    box.appendChild(el('p', { class: 'muted small', text: 'Раунд ' + o.round }));
    box.appendChild(el('p', { class: 'duel-title' + mood, text: title }));
    if (info[1] != null) box.appendChild(el('p', { class: 'sp-res-me', text: myDelta > 0 ? 'Тебе +' + pointsWord(myDelta) : iSpy ? 'В этот раз шпион не выиграл' : 'В этот раз без очков' }));
    var lines = [];
    lines.push(el('p', {}, ['Место: ', el('b', { text: o.place || '—' })]));
    lines.push(el('p', {}, [many ? 'Шпионы: ' : 'Шпион: ', el('b', { text: spies.map(nameOf).join(' и ') || '—' })]));
    if (o.accuser != null && o.caught != null && /^accuse/.test(o.kind)) lines.push(el('p', { class: 'muted', text: 'Обвинение: ' + nameOf(o.accuser) + ' → ' + nameOf(o.caught) + ', все согласились.' }));
    if (o.caught != null && /^vote_/.test(o.kind)) lines.push(el('p', { class: 'muted', text: 'Большинство выбрало: ' + nameOf(o.caught) + '.' }));
    Object.keys(o.guesses || {}).forEach(function (s) { lines.push(el('p', { class: 'muted', text: nameOf(Number(s)) + ' назвал(а): ' + placeName(o.guesses[s]) })); });
    box.appendChild(el('div', { class: 'sp-res-info' }, lines));
    // роли и очки за раунд
    box.appendChild(el('div', { class: 'dk-places sp-res-list' }, players().map(function (p) {
      var d = o.delta ? Number(o.delta[String(p.seat)] || 0) : 0;
      var role = spies.indexOf(p.seat) >= 0 ? 'шпион' : (o.roles || {})[String(p.seat)] || (p.out ? 'вышел(а)' : '');
      return el('div', { class: 'dk-pl' + (p.me ? ' me' : '') + (spies.indexOf(p.seat) >= 0 ? ' sp-is-spy' : '') }, [
        who(p, [A.avatar(p.name, p.color, true, p.avatar), el('span', { class: 'dk-pl-name' }, [p.name, el('small', { class: 'muted', text: role ? ' · ' + role : '' })])], 'dk-who'),
        el('span', { class: 'dk-pl-money' + (d > 0 ? ' plus' : ''), text: d > 0 ? '+' + d : '0' })
      ]);
    })));
    return box;
  }
  function scoreTable(st, final) {
    var list = players().slice().sort(function (a, b) { return b.score - a.score || a.seat - b.seat; });
    var top = list.length ? list[0].score : 0;
    var place = 0, prev = null;
    return el('div', { class: 'card sp-scores' }, [
      el('h3', { class: 'md-sub', text: final ? 'Итоги игры' : 'Счёт' }),
      el('div', { class: 'dk-places' }, list.map(function (p, i) {
        if (p.score !== prev) { place = i + 1; prev = p.score; }
        return el('div', { class: 'dk-pl' + (p.me ? ' me' : '') }, [
          el('span', { class: 'dk-pl-n', text: place + '.' }),
          who(p, [A.avatar(p.name, p.color, true, p.avatar), el('span', { class: 'dk-pl-name', text: p.name + (p.out ? ' · вышел(а)' : '') + (final && p.score === top && top > 0 ? ' · победа' : '') })], 'dk-who'),
          el('b', { class: 'sp-score', text: pointsWord(p.score) })
        ]);
      }))
    ]);
  }

  function resultBox(st) {
    var kids = [];
    if (st.outcome) kids.push(outcomeCard(st, st.outcome));
    kids.push(scoreTable(st, st.status === 'finished'));
    if (st.status === 'play') {
      var acts = [];
      if (st.host) acts.push(el('button', { type: 'button', class: 'btn primary', text: 'Следующий раунд', disabled: K.busy || null, onclick: function () { act('shpion_next'); } }));
      kids.push(el('div', { class: 'sp-next' }, [el('div', { class: 'duel-acts' }, acts), el('p', { class: 'muted small', 'data-left': 'auto' })]));
    }
    return el('div', { class: 'sp-res' }, kids);
  }

  function finishedBox(st) {
    var why = st.end_reason === 'few' ? (st.outcome && st.outcome.kind === 'few' ? null : 'Игроков осталось меньше трёх — игра окончена.')
      : st.end_reason === 'idle' ? 'Игра закончилась: долго никого не было на месте.' : null;
    var kids = [];
    if (st.outcome) kids.push(outcomeCard(st, st.outcome));
    if (why) kids.push(el('p', { class: 'muted sp-why', text: why }));
    kids.push(scoreTable(st, true));
    kids.push(el('div', { class: 'duel-acts' }, [
      el('button', { type: 'button', class: 'btn primary', text: 'Новая комната', onclick: function () { K.form = true; closeRoom(); } }),
      el('button', { type: 'button', class: 'btn', text: 'К комнатам', onclick: closeRoom })]));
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
    var sig = K.open ? 'room:' + K.open + ':' + (st ? st.version + ':' + st.status + ':' + st.phase + ':' + players().map(function (p) { return p.online ? 1 : 0; }).join('') : '-') : 'list';
    if (!force && sig === K.sig && K.rootEl.childNodes.length) return;
    K.sig = sig;
    // список мест у шпиона прокручивается — при обновлении экрана прокрутка остаётся на месте
    var keep = {};
    K.rootEl.querySelectorAll('[data-keep]').forEach(function (n) { keep[n.getAttribute('data-keep')] = n.scrollTop; });
    K.rootEl.replaceChildren.apply(K.rootEl, K.open ? roomScreen() : lobby());
    K.rootEl.querySelectorAll('[data-keep]').forEach(function (n) { var v = keep[n.getAttribute('data-keep')]; if (v) n.scrollTop = v; });
    updateTimers();
  }

  function view() {
    if (!K.rootEl) K.rootEl = el('section', { class: 'sect dk sp', 'aria-label': 'Шпион' });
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
  window.Shpion = { view: withApi(view), enter: enter, leave: leave, isOpen: isOpen, open: withApi(openRoom), testRoom: testRoom,
    joinCode: joinCode, init: function () { A = window.AppAPI; } };
})();
