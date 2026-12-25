/* Домино («Настольные игры»): комнаты на 2–4 человека, игра на монеты (ставка от 0), каждый за себя, с базаром.
   Всё решает база (таблицы domino_rooms и domino_players, функции domino_*): раздача, первая кость, добор из базара,
   «рыба», время, выплаты. Телефон получает только свой вид (domino_view) — цепочку, сколько у кого костей, сколько в базаре,
   свою руку и чем можно ходить — и отправляет ходы (domino_play). Связь с сайтом — через window.AppAPI.

   Кость — число: меньшее × 10 + большее (0|5 → 5, 3|4 → 34). В цепочке — «как легла»: левая половина × 10 + правая.
   Цепочка рисуется змейкой от первой кости: правый конец идёт вправо и у края поворачивает вниз, левый — влево и вверх
   (layout), поэтому уже лежащие кости не сдвигаются, когда добавляются новые. */
(function () {
  'use strict';
  var A = null;
  var K = {
    list: null, listErr: null, form: false, stake: '', listPoll: null,
    open: null, st: null, offset: 0, rtt: 1e9, poll: null, timer: null,
    rootEl: null, sig: '', sel: null, busy: false, msg: '', msgErr: false,
    admin: false, test: false,           // админ может открыть тестовую комнату с ботами
    lastI: -1, anim: false, wasTurn: false, quitAsk: false, fresh: null
  };
  var PC = window.PlayingCards;
  var REDUCED = PC ? PC.REDUCED : false;
  var SVGNS = 'http://www.w3.org/2000/svg';

  function el() { return A.el.apply(null, arguments); }
  function setText(node, t) { if (window.Coin && window.Coin.has(t)) window.Coin.fill(node, t); else node.textContent = t; }
  function coins(n) { return A.fmt(n) + ' 🪙'; }
  function plural(n, a, b, c) { return A.plural ? A.plural(n, a, b, c) : c; }
  function tilesWord(n) { return n + ' ' + plural(n, 'кость', 'кости', 'костей'); }
  function pointsWord(n) { return n + ' ' + plural(n, 'очко', 'очка', 'очков'); }
  async function rpc(name, args) {
    var r = await A.sb().rpc(name, args || {});
    if (r.error) throw r.error;
    return r.data;
  }
  function errText(e) {
    var m = String((e && (e.message || e.error)) || e || '');
    if (/domino_not_enough/.test(m)) return 'Не хватает монет на ставку.';
    if (/domino_busy/.test(m)) return 'Ты уже в другой комнате домино — сначала доиграй или выйди из неё.';
    if (/domino_full/.test(m)) return 'В комнате уже нет мест.';
    if (/domino_too_many/.test(m)) return 'Открытых комнат может быть не больше 3.';
    if (/domino_bad_stake/.test(m)) return 'Ставка — от 0 до 100 000 монет.';
    if (/domino_few/.test(m)) return 'Начать можно, когда в комнате хотя бы двое.';
    if (/domino_not_turn/.test(m)) return 'Сейчас не твой ход.';
    if (/domino_bad_move/.test(m)) return 'Эта кость сюда не встаёт.';
    if (/domino_gone/.test(m)) return 'Эта комната уже неактуальна.';
    if (/room_unavailable/.test(m)) return 'Эта комната недоступна.';
    if (/restricted/.test(m)) return 'Аккаунт ограничен: создавать комнаты нельзя.';
    if (/not_admin/.test(m)) return 'Это может только админ.';
    if (/failed to fetch|network|load failed/i.test(m)) return 'Нет связи. Попробуй ещё раз.';
    return 'Что-то пошло не так.';
  }

  /* ---------- рисунок кости (SVG) ---------- */
  // Точки на половине кости (квадрат 1×1): 0 — пусто … 6 — два столбика по три
  var PIPS = {
    0: [], 1: [[.5, .5]], 2: [[.27, .27], [.73, .73]], 3: [[.25, .25], [.5, .5], [.75, .75]],
    4: [[.27, .27], [.73, .27], [.27, .73], [.73, .73]], 5: [[.25, .25], [.75, .25], [.5, .5], [.25, .75], [.75, .75]],
    6: [[.27, .22], [.27, .5], [.27, .78], [.73, .22], [.73, .5], [.73, .78]]
  };
  function svgEl(tag, attrs) {
    var n = document.createElementNS(SVGNS, tag);
    for (var k in attrs) if (attrs[k] != null) n.setAttribute(k, attrs[k]);
    return n;
  }
  // Кость в прямоугольнике (x, y, w, h); a — верх/лево, b — низ/право. Возвращает группу <g>.
  function tileG(x, y, w, h, a, b, cls) {
    var g = svgEl('g', { class: 'dm-t' + (cls ? ' ' + cls : '') });
    g.appendChild(svgEl('rect', { x: x + 0.04, y: y + 0.04, width: w - 0.08, height: h - 0.08, rx: 0.16, class: 'dm-face' }));
    var vert = h > w;
    if (vert) g.appendChild(svgEl('line', { x1: x + 0.18, y1: y + h / 2, x2: x + w - 0.18, y2: y + h / 2, class: 'dm-mid' }));
    else g.appendChild(svgEl('line', { x1: x + w / 2, y1: y + 0.18, x2: x + w / 2, y2: y + h - 0.18, class: 'dm-mid' }));
    [[a, x, y], [b, vert ? x : x + w / 2, vert ? y + h / 2 : y]].forEach(function (half) {
      (PIPS[half[0]] || []).forEach(function (p) {
        // в горизонтальной половине шестёрка лежит рядами, а не столбиками
        var px = vert ? p[0] : p[1], py = vert ? p[1] : p[0];
        if (half[0] !== 6) { px = p[0]; py = p[1]; }
        g.appendChild(svgEl('circle', { cx: half[1] + px, cy: half[2] + py, r: 0.095, class: 'dm-pip' }));
      });
    });
    return g;
  }
  // Отдельная кость (в руке, в полёте, в итогах): вертикальная, a сверху
  function tileEl(t, opts) {
    opts = opts || {};
    var a = Math.floor(t / 10), b = t % 10;
    var svg = svgEl('svg', { viewBox: '0 0 1 2', class: 'dm-svg', 'aria-hidden': 'true' });
    svg.appendChild(tileG(0, 0, 1, 2, a, b));
    var node = el(opts.button ? 'button' : 'span', {
      type: opts.button ? 'button' : null, class: 'dm-tile' + (opts.cls ? ' ' + opts.cls : ''), 'data-t': String(t),
      'aria-label': opts.label || (a + ' и ' + b), 'aria-pressed': opts.pressed != null ? String(!!opts.pressed) : null,
      disabled: opts.disabled || null, onclick: opts.onclick || null
    });
    node.appendChild(svg);
    return node;
  }
  function backEl(cls) { return el('span', { class: 'dm-tile back' + (cls ? ' ' + cls : ''), 'aria-hidden': 'true' }); }

  /* ---------- раскладка цепочки змейкой ---------- */
  // Единица — половина кости. Кость 2×1 (поперёк — 1×2), дубль на прямой — поперёк. Ряды через 2 единицы.
  var ROW_W = 13;   // ширина ряда в единицах (≈ 6 костей)
  function layout(chain, leftN) {
    var out = [];
    if (!chain || !chain.length) return out;
    var s = leftN || 0, st = chain[s];
    var sa = Math.floor(st / 10), sb = st % 10, sd = sa === sb;
    out[s] = sd ? { x: -0.5, y: -1, w: 1, h: 2, a: sa, b: sb } : { x: -1, y: -0.5, w: 2, h: 1, a: sa, b: sb };
    // плечо: dir — куда идём по ряду (+1 вправо), sign — куда поворачиваем (+1 вниз)
    function arm(dir, sign, x0) {
      var c = { x: x0, y: 0, dir: dir, sign: sign, turned: false };
      return function (near, far) {
        var dbl = near === far;
        var len = dbl && !c.turned ? 1 : 2;
        var r;
        if ((c.dir > 0 && c.x + len > ROW_W / 2) || (c.dir < 0 && c.x - len < -ROW_W / 2)) {
          // поворот: кость стоймя у края, ближняя половина — в этом ряду
          var vx = c.dir > 0 ? c.x : c.x - 1;
          r = c.sign > 0 ? { x: vx, y: c.y - 0.5, w: 1, h: 2, a: near, b: far } : { x: vx, y: c.y - 1.5, w: 1, h: 2, a: far, b: near };
          c.x = c.dir > 0 ? c.x + 1 : c.x - 1;
          c.y += c.sign * 2; c.dir = -c.dir; c.turned = true;
          return r;
        }
        if (dbl && !c.turned) {
          r = { x: c.dir > 0 ? c.x : c.x - 1, y: c.y - 1, w: 1, h: 2, a: near, b: far };
        } else {
          r = { x: c.dir > 0 ? c.x : c.x - 2, y: c.y - 0.5, w: 2, h: 1, a: c.dir > 0 ? near : far, b: c.dir > 0 ? far : near };
        }
        c.x += c.dir * len; c.turned = false;
        return r;
      };
    }
    var right = arm(1, 1, sd ? 0.5 : 1), left = arm(-1, -1, sd ? -0.5 : -1);
    for (var i = s + 1; i < chain.length; i++) out[i] = right(Math.floor(chain[i] / 10), chain[i] % 10);
    for (var j = s - 1; j >= 0; j--) out[j] = left(chain[j] % 10, Math.floor(chain[j] / 10));
    return out;
  }
  // Куда ляжет кость t на конец side ('l' / 'r'): прямоугольник в тех же единицах
  function ghostRect(chain, leftN, t, side) {
    var a = Math.floor(t / 10), b = t % 10;
    var L = Math.floor(chain[0] / 10), R = chain[chain.length - 1] % 10, o;
    if (side === 'r') { o = a === R ? a * 10 + b : b * 10 + a; return layout(chain.concat([o]), leftN)[chain.length]; }
    o = b === L ? a * 10 + b : b * 10 + a;
    return layout([o].concat(chain), leftN + 1)[0];
  }

  // Стол: цепочка, при выборе кости — светящиеся места, куда её можно положить
  function boardEl(st) {
    var chain = st.chain || [];
    var rects = layout(chain, st.left_n);
    var ghosts = [];
    var mv = K.sel != null ? myMove(K.sel) : null;
    if (mv && chain.length) {
      if (mv.l) ghosts.push({ side: 'l', r: ghostRect(chain, st.left_n, K.sel, 'l') });
      if (mv.r) ghosts.push({ side: 'r', r: ghostRect(chain, st.left_n, K.sel, 'r') });
    }
    var all = rects.concat(ghosts.map(function (g) { return g.r; }));
    var x0 = -ROW_W / 2 - 1, x1 = ROW_W / 2 + 1, y0 = -1.5, y1 = 1.5;
    all.forEach(function (r) { if (!r) return; x0 = Math.min(x0, r.x); x1 = Math.max(x1, r.x + r.w); y0 = Math.min(y0, r.y); y1 = Math.max(y1, r.y + r.h); });
    var pad = 0.4;
    var svg = svgEl('svg', { viewBox: (x0 - pad) + ' ' + (y0 - pad) + ' ' + (x1 - x0 + 2 * pad) + ' ' + (y1 - y0 + 2 * pad), class: 'dm-chain', role: 'img',
      'aria-label': chain.length ? 'Цепочка: ' + tilesWord(chain.length) + ', концы ' + Math.floor(chain[0] / 10) + ' и ' + chain[chain.length - 1] % 10 : 'Стол пуст' });
    rects.forEach(function (r, i) {
      if (!r) return;
      var cls = (i === 0 ? 'end-l' : '') + (i === chain.length - 1 ? ' end-r' : '') + (K.fresh != null && chain[i] === K.fresh ? ' fresh' : '');
      var g = tileG(r.x, r.y, r.w, r.h, r.a, r.b, cls);
      if (i === 0) g.setAttribute('data-end', 'l');
      if (i === chain.length - 1) g.setAttribute('data-end', chain.length === 1 ? 'lr' : 'r');
      svg.appendChild(g);
    });
    ghosts.forEach(function (gh) {
      var g = svgEl('g', { class: 'dm-ghost', role: 'button', tabindex: '0', 'aria-label': 'Положить сюда' });
      g.appendChild(svgEl('rect', { x: gh.r.x + 0.04, y: gh.r.y + 0.04, width: gh.r.w - 0.08, height: gh.r.h - 0.08, rx: 0.16 }));
      var go = function () { play(K.sel, gh.side); };
      g.addEventListener('click', go);
      g.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
      svg.appendChild(g);
    });
    var baz = el('div', { class: 'dm-bazaar' + (st.bazaar_n ? '' : ' is-empty'), 'aria-label': 'Базар: ' + tilesWord(st.bazaar_n || 0) }, [
      backEl('sm'), el('span', { text: st.bazaar_n ? 'базар · ' + st.bazaar_n : 'базар пуст' })
    ]);
    return el('div', { class: 'dm-board' }, [baz, el('div', { class: 'dm-chain-wrap' }, [svg])]);
  }

  /* ---------- список комнат ---------- */
  async function loadList() {
    var before = JSON.stringify(K.list || null);
    try { K.list = (await rpc('domino_list')) || []; K.listErr = null; } catch (e) { K.listErr = e; }
    if (JSON.stringify(K.list || null) === before && K.rootEl && K.rootEl.childNodes.length) return;
    if (!K.open && K.rootEl && !(K.form && K.rootEl.contains(document.activeElement))) paint(true);
  }
  // Раскрывающийся блок («Правила», «История игр»): помнит, открыт ли он
  function fold(key, title, body, cls) {
    var sum = el('summary', { text: title });
    var d = el('details', { class: 'day dk-fold ' + (cls || '') }, [sum].concat(body));
    d.open = !!K[key];
    sum.addEventListener('click', function () { K[key] = !d.open; });
    d.addEventListener('toggle', function () { K[key] = d.open; });
    return d;
  }

  function lobby() {
    var out = [];
    out.push(el('div', { class: 'duel-head' }, [
      el('h2', { text: 'Комнаты' }),
      el('button', { type: 'button', class: 'btn' + (K.form ? '' : ' primary'), text: K.form ? 'Закрыть' : 'Новая комната',
        'data-dismiss-trigger': 'dm-form', onclick: function () { K.form = !K.form; paint(true); } })
    ]));
    if (K.form) out.push(createForm());
    var active = (K.list || []).filter(function (r) { return r.status !== 'finished'; });
    var history = (K.list || []).filter(function (r) { return r.status === 'finished' && !r.test; });
    if (!K.list) out.push(el('p', { class: 'muted', text: K.listErr ? errText(K.listErr) : 'Загружаю…' }));
    else if (!active.length) { if (!K.form) out.push(el('p', { class: 'empty', text: 'Комнат пока нет' })); }
    else out.push(el('div', { class: 'duel-list' }, active.map(roomRow)));
    out.push(rulesBlock());
    if (history.length) out.push(fold('histOpen', 'История игр', [el('div', { class: 'duel-list' }, history.map(roomRow))], 'dk-history'));
    return out;
  }

  function avatars(players) {
    return el('span', { class: 'dk-avs' }, (players || []).slice(0, 4).map(function (p) { var a = A.avatar(p.name, p.color, true, p.avatar); return p.id && !p.bot && A.avTag ? A.avTag(a, p.id) : a; }));
  }
  function playersText(n) { return n + (n % 10 >= 2 && n % 10 <= 4 && (n < 12 || n > 14) ? ' игрока' : ' игроков'); }

  function roomRow(r) {
    var players = r.players || [];
    var n = players.length;
    var msg = el('p', { class: 'msg', role: 'status' });
    var acts = [], line, title, cls = '';
    var info = r.stake ? 'ставка ' + coins(r.stake) : 'без ставки';
    if (r.status === 'finished') {
      var net = Number(r.my_payout || 0) - Number(r.stake || 0);
      var lastOne = r.my_place === n && n > 1;
      title = r.my_place === 1 ? 'Победа' : lastOne ? 'Последнее место' : r.my_place + ' место из ' + n;
      line = (r.fish ? 'рыба · ' : '') + (r.test ? 'тестовая, с ботами' : r.stake ? (net > 0 ? '+' : net < 0 ? '−' : '') + coins(Math.abs(net)) : 'без ставки');
      cls = lastOne ? ' lose' : r.my_place === 1 ? ' win' : '';
    } else if (r.watch) {
      title = 'Идёт игра';
      line = playersText(n) + ' · ' + info;
      acts.push(el('button', { type: 'button', class: 'btn', text: 'Наблюдать', onclick: function () { openRoom(r.id); } }));
    } else if (r.mine) {
      title = r.status === 'play' ? 'Идёт игра' : r.status === 'ready' ? 'Сейчас начнётся' : r.test ? 'Тестовая комната' : 'Твоя комната';
      line = n + ' из 4 · ' + (r.test ? 'с ботами' : info);
      cls = ' incoming';
      acts.push(el('button', { type: 'button', class: 'btn primary', text: r.status === 'play' ? 'Вернуться' : 'Открыть', onclick: function () { openRoom(r.id); } }));
    } else {
      title = r.creator_name || 'Комната';
      line = n + ' из 4 · ' + info + (r.status === 'ready' ? ' · уже начинают' : '');
      if (r.status === 'open' && n < 4) {
        var jb = el('button', { type: 'button', class: 'btn primary' });
        setText(jb, r.stake ? 'Войти · ' + coins(r.stake) : 'Войти');
        jb.addEventListener('click', function () { join(r.id, jb, msg); });
        acts.push(jb);
      }
      acts.push(el('button', { type: 'button', class: 'btn', text: 'Наблюдать', onclick: function () { openRoom(r.id); } }));
    }
    var lineEl = el('span', { class: 'duel-line' }); setText(lineEl, line);
    return el('div', { class: 'duel-row' + cls + (acts.length > 1 ? ' two' : '') }, [
      avatars(players),
      el('div', { class: 'duel-info' }, [el('span', { class: 'duel-name', text: title }), lineEl]),
      acts.length ? el('div', { class: 'duel-acts' }, acts) : null,
      msg
    ]);
  }

  async function join(id, btn, msg) {
    btn.disabled = true;
    try { await rpc('domino_join', { p_room: id }); A.loadPoints(); openRoom(id); }
    catch (e) { msg.className = 'msg err'; msg.textContent = errText(e); btn.disabled = false; loadList(); }
  }

  // Новая комната: только ставка
  function createForm() {
    var msg = el('p', { class: 'msg', role: 'status' });
    var go = el('button', { type: 'button', class: 'btn primary duel-go' });
    function val() { var v = String(K.stake).replace(/\s/g, ''); if (v === '') return null; var n = Number(v); return Number.isInteger(n) ? n : null; }
    function sync() {
      var n = val();
      var ok = n !== null && n >= 0 && n <= 100000;
      stakeBox.hidden = K.test;
      if (K.test) { setText(go, 'Открыть тестовую комнату'); go.disabled = false; if (msg.classList.contains('err')) { msg.className = 'msg'; msg.textContent = ''; } return; }
      setText(go, !ok ? 'Открыть комнату' : n ? 'Открыть комнату · ставка ' + coins(n) : 'Открыть комнату · без ставки');
      go.disabled = !ok || n > A.balance();
      if (ok && n > A.balance()) { msg.className = 'msg err'; setText(msg, 'Не хватает: у тебя ' + coins(Math.floor(A.balance()))); }
      else if (msg.classList.contains('err')) { msg.className = 'msg'; msg.textContent = ''; }
    }
    var input = el('input', { type: 'text', inputmode: 'numeric', id: 'dm-stake', autocomplete: 'off', placeholder: '0', 'aria-label': 'Ставка' });
    input.value = K.stake;
    input.addEventListener('input', function () {
      var v = input.value.replace(/\D/g, '').slice(0, 6);
      if (v !== input.value) input.value = v;
      K.stake = v; sync();
    });
    var quick = el('div', { class: 'duel-quick' }, [0, 10, 50, 100, 300].map(function (n) {
      return el('button', { type: 'button', class: 'btn small', text: String(n), onclick: function () { K.stake = String(n); input.value = K.stake; sync(); } });
    }));
    var coin = el('span', { class: 'duel-coin', 'aria-hidden': 'true' }); setText(coin, '🪙');
    var stakeBox = el('div', { class: 'dk-stake-box' }, [
      el('label', { class: 'duel-label', for: 'dm-stake', text: 'Ставка с каждого' }),
      el('div', { class: 'duel-stake' }, [el('span', { class: 'duel-stake-in' }, [input, coin]), quick])
    ]);
    go.addEventListener('click', async function () {
      var n = K.test ? 0 : val();
      if (n === null) return;
      go.disabled = true;
      try {
        var id = await rpc('domino_create', { p_stake: n, p_test: !!K.test });
        A.loadPoints();
        K.form = false; K.stake = '';
        openRoom(typeof id === 'number' ? id : Number(id));
      } catch (e) { msg.className = 'msg err'; msg.textContent = errText(e); go.disabled = false; }
    });
    var testRow = null;
    if (K.admin && K.test) {   // режим включается со страницы «Админ» в Профиле; нажатие на чип — выключить
      var tb = el('button', { type: 'button', class: 'chip duel-chip dk-test-chip', 'aria-pressed': String(K.test) }, [el('span', { text: 'Тестовая, с ботами' })]);
      tb.addEventListener('click', function () { K.test = !K.test; tb.setAttribute('aria-pressed', String(K.test)); sync(); });
      testRow = el('div', { class: 'dk-test-row' }, [tb]);
    }
    sync();
    if (A.dismissible) A.dismissible('dm-form', function () { if (K.form && !K.busy) { K.form = false; paint(true); } }, { blankOnly: true });
    return el('div', { class: 'card duel-form', 'data-dismiss': 'dm-form' }, [testRow, stakeBox, el('p', { class: 'muted small', text: 'Играют от 2 до 4 человек.' }), go, msg]);
  }

  function rulesBlock() {
    var items = [
      'В наборе 28 костей — от 0|0 до 6|6. Двоим раздают по 7 костей, троим и четверым — по 5. Остальные лежат закрытыми — это базар.',
      'Первым ходит тот, у кого самый маленький дубль (1|1, потом 2|2 … 6|6, потом 0|0). Эту кость сразу кладут на стол. Дальше — по кругу.',
      'Ход: приставь к одному из концов цепочки кость с таким же числом. Есть чем ходить — ходить обязательно.',
      'Нечем ходить — кости сами берутся из базара, пока не попадётся подходящая. Базар пуст — пропуск хода.',
      'Выложил все кости — победа. Остальные места — по очкам, оставшимся в руке: у кого меньше, тот выше.',
      '«Рыба»: базар пуст и никто не может сходить — партия закончена, места по очкам в руке.',
      'Банк делят по местам: первый удваивает ставку, каждое следующее место получает меньше, последний — ничего. Одинаковые очки — места и выплата пополам.',
      'На ход 30 секунд. Время вышло — за тебя кладётся самая тяжёлая подходящая кость. Два раза подряд — вне игры, последнее место.',
      '«Выйти» во время игры — поражение: ставка не вернётся.',
      'Если в комнате один человек, через минуту она закрывается, а если игра не началась за 3 минуты — тоже. Ставки возвращаются.'
    ];
    return fold('rulesOpen', 'Правила', [el('ul', { class: 'dk-rules-list' }, items.map(function (t) { return el('li', { text: t }); }))], 'dk-rules');
  }

  /* ---------- комната ---------- */
  function isOpen() { return !!K.open; }
  function openRoom(id) {
    K.open = id; K.st = null; K.sig = ''; K.sel = null; K.msg = ''; K.rtt = 1e9; K.lastI = -1; K.wasTurn = false; K.quitAsk = false; K.fresh = null;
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
      var st = await rpc('domino_view', { p_room: id });
      var t1 = Date.now();
      if (!st || K.open !== id) return;
      if (t1 - t0 <= K.rtt) { K.rtt = t1 - t0; K.offset = st.server_ms - (t0 + t1) / 2; }
      var was = K.st;
      var changed = !was || was.version !== st.version || was.status !== st.status || JSON.stringify(was.rematch) !== JSON.stringify(st.rematch);
      if (!changed) { K.st = st; return; }
      // сначала анимацией показываем, что произошло (на старом столе), потом рисуем новый
      var fresh = (st.log || []).filter(function (e) { return e.i > K.lastI; });
      if (was && was.status === 'play' && K.lastI >= 0 && fresh.length && fresh.length <= 8 && !document.hidden && !REDUCED
          && K.rootEl && K.rootEl.querySelector('.dm-board')) {
        K.anim = true;
        var meEl = K.rootEl.querySelector('.dk-me');
        if (meEl) meEl.classList.remove('turn');
        K.rootEl.classList.add('dk-anim');
        try { for (var i = 0; i < fresh.length; i++) await animEntry(fresh[i]); } catch (e2) { /* анимация не важна */ }
        K.rootEl.classList.remove('dk-anim');
        K.anim = false;
      }
      // последняя положенная кость подсвечивается на новом столе
      var lastPlay = null;
      fresh.forEach(function (e) { if (e.kind === 'play' || e.kind === 'first') lastPlay = e.t; });
      K.fresh = lastPlay != null ? lastPlay : (st.status === 'play' ? K.fresh : null);
      K.lastI = (st.log || []).reduce(function (m, e) { return Math.max(m, e.i || 0); }, Math.max(K.lastI, 0));
      K.st = st;
      if (was && was.status !== st.status && (st.status === 'finished' || st.status === 'cancelled' || st.status === 'play')) A.loadPoints();
      // выбранной кости больше нет в руке или не мой ход — выбор сбрасываем
      if (!(st.status === 'play' && st.my && st.my.turn && myMove(K.sel))) K.sel = null;
      var turnNow = !K.wasTurn && st.status === 'play' && st.my && st.my.turn;
      paint();
      if (turnNow) showMe();
    } catch (e) {
      if (/domino_gone|room_unavailable/.test(String(e && e.message))) { A.toast('Комнаты больше нет'); closeRoom(); }
    } finally { ticking = false; }
  }

  // Начался мой ход, а рамка с костями ушла под нижнее меню — плавно подвинуть страницу
  function showMe() {
    var me = K.rootEl && K.rootEl.querySelector('.dk-me');
    if (!me) return;
    var nav = document.querySelector('.bottom-nav');
    var bottom = nav ? nav.getBoundingClientRect().top : window.innerHeight;
    var over = me.getBoundingClientRect().bottom + 8 - bottom;
    if (over > 0) window.scrollBy({ top: over, behavior: REDUCED ? 'auto' : 'smooth' });
  }

  function secondsLeft() {
    var st = K.st;
    if (!st || !st.deadline_ms) return null;
    return Math.max(0, Math.ceil((st.deadline_ms - (Date.now() + K.offset)) / 1000));
  }
  function leftText(sec) { return sec >= 60 ? Math.floor(sec / 60) + ':' + (sec % 60 < 10 ? '0' : '') + sec % 60 : sec + ' с'; }
  function updateTimers() {
    var st = K.st;
    if (!st || !K.rootEl) return;
    var left = secondsLeft();
    K.rootEl.querySelectorAll('[data-left]').forEach(function (n) { n.textContent = left == null ? '' : left + ' с'; });
    K.rootEl.querySelectorAll('.dk-bar > i').forEach(function (n) {
      n.style.width = Math.max(0, Math.min(100, (st.deadline_ms - (Date.now() + K.offset)) / 300)) + '%';
    });
    var alone = st.alone_ms && st.status === 'open' ? Math.max(0, Math.ceil((st.alone_ms - (Date.now() + K.offset)) / 1000)) : null;
    K.rootEl.querySelectorAll('[data-alone]').forEach(function (n) {
      n.textContent = alone == null ? '' : 'Закроется через ' + leftText(alone) + (playersBySeat().length >= 2 ? ', если игра не начнётся' : ', если никто не зайдёт');
    });
  }

  async function act(name, args, okToast) {
    if (K.busy) return;
    K.busy = true; K.msg = '';
    paint(true);
    try {
      await rpc(name, Object.assign({ p_room: K.open }, args || {}));
      if (okToast) A.toast(okToast);
      if (name === 'domino_join') A.loadPoints();   // вошёл из наблюдения — ставка списана
      K.sel = null;
      if (name === 'domino_leave') { A.loadPoints(); K.busy = false; closeRoom(); return; }
      await tick();
    } catch (e) {
      K.msg = errText(e); K.msgErr = true;
      if (/domino_not_turn|domino_bad_move/.test(String(e && e.message))) K.sel = null;
      await tick();
    } finally {
      K.busy = false;
      paint(true);
    }
  }
  function play(t, side) { if (K.anim || K.busy || t == null) return; act('domino_play', { p_tile: t, p_side: side }); }

  function playersBySeat() { return (K.st && K.st.players) || []; }
  function playerAt(seat) { var p = playersBySeat(); for (var i = 0; i < p.length; i++) if (p[i].seat === seat) return p[i]; return null; }
  function bank(st) { return st.stake * playersBySeat().length; }
  function myMove(t) {
    var my = K.st && K.st.my;
    if (t == null || !my || !my.moves) return null;
    for (var i = 0; i < my.moves.length; i++) if (my.moves[i].t === t) return my.moves[i];
    return null;
  }
  function stakeLine(st) {
    var b = el('span', { class: 'duel-bank dk-stake' });
    setText(b, st.test ? 'тестовая комната · с ботами' : st.stake ? 'ставка ' + coins(st.stake) + ' · банк ' + coins(bank(st)) : 'без ставки');
    return b;
  }

  // Над столом: банк и «Выйти» (выход во время игры — поражение, поэтому сначала предупреждение)
  function gameBar(st) {
    var me = st.my || {};
    var myP = playerAt(me.seat) || {};
    var already = myP.place != null || !st.my;
    var b = el('span', { class: 'dk-bank' });
    setText(b, (st.test ? 'тестовая · с ботами' : st.stake ? 'банк ' + coins(bank(st)) : 'без ставки') + (st.my ? '' : ' · наблюдаешь'));
    var quit = el('button', { type: 'button', class: 'dk-quit', text: st.my ? 'Выйти' : 'К комнатам', 'aria-expanded': String(!!K.quitAsk && !already), 'data-dismiss-trigger': 'dm-quit',
      onclick: function () { if (already) { closeRoom(); return; } K.quitAsk = !K.quitAsk; paint(true); } });
    var kids = [b, quit];
    if (K.quitAsk && !already) {
      if (A.dismissible) A.dismissible('dm-quit', function () { if (K.quitAsk) { K.quitAsk = false; paint(true); } });
      kids.push(el('div', { class: 'dk-quit-pop', role: 'dialog', 'aria-label': 'Выйти из игры?', 'data-dismiss': 'dm-quit' }, [
        el('p', { text: 'Выйти из игры? Это засчитается как поражение' + (st.stake ? ': ставка не вернётся.' : '.') }),
        el('div', { class: 'dk-quit-acts' }, [
          el('button', { type: 'button', class: 'btn small', text: 'Остаться', onclick: function () { K.quitAsk = false; paint(true); } }),
          el('button', { type: 'button', class: 'btn small danger', text: 'Выйти', disabled: K.busy,
            onclick: function () { K.quitAsk = false; act('domino_leave', null, 'Вне игры'); } })
        ])
      ]));
    }
    return el('div', { class: 'dk-gamebar' }, kids);
  }

  function msgLine() {
    var m = el('p', { class: 'msg' + (K.msgErr && K.msg ? ' err' : ''), role: 'status' });
    m.textContent = K.msg || '';
    return m;
  }

  // Имя и аватарка: нажал — мини-профиль. Ботов не открываем; в свой ход — сначала сходи.
  function canPeek() {
    var st = K.st;
    if (st && st.my && st.my.place == null && st.status === 'play' && st.turn === st.my.seat) { A.toast('Сначала сходи'); return false; }
    return true;
  }
  function who(p, kids, cls) {
    if (p.bot || !p.id || !A.person) return el('span', { class: cls || null }, kids);
    return A.person(p.id, kids, { cls: cls, label: 'Профиль: ' + p.name, guard: canPeek });
  }

  function seatsList(st, mark) {
    return el('div', { class: 'dk-seats' }, playersBySeat().map(function (p) {
      var tag = mark(p);
      return el('div', { class: 'dk-seat' + (tag.on ? ' on' : '') }, [
        who(p, [A.avatar(p.name, p.color, true, p.avatar), el('span', { class: 'dk-seat-name', text: p.me ? p.name + ' (ты)' : p.name })], 'dk-who'),
        tag.text ? el('span', { class: 'dk-seat-tag', text: tag.text }) : null,
        tag.remove ? el('button', { type: 'button', class: 'x dk-seat-x', 'aria-label': 'Убрать ' + p.name, text: '×', disabled: K.busy,
          onclick: function () { act('domino_remove_bot', { p_bot: tag.remove }); } }) : null
      ]);
    }));
  }

  // До раздачи: ждём игроков / «Готово»
  function waitBox(st) {
    var box = el('div', { class: 'card duel-lobby' });
    var n = playersBySeat().length;
    var acts = [];
    if (st.status === 'open' && st.test) {
      box.appendChild(el('p', { class: 'duel-big', text: 'Тестовая комната · ' + n + ' из 4' }));
      box.appendChild(stakeLine(st));
      box.appendChild(seatsList(st, function (p) { return { text: p.bot ? 'бот' : 'ты', on: false, remove: p.bot ? p.id : null }; }));
      acts.push(el('button', { type: 'button', class: 'btn primary', text: 'Начать', disabled: n < 2 || K.busy, onclick: function () { act('domino_start'); } }));
      if (n < 4) acts.push(el('button', { type: 'button', class: 'btn', text: 'Добавить бота', disabled: K.busy, onclick: function () { act('domino_add_bot'); } }));
      acts.push(el('button', { type: 'button', class: 'btn', text: 'Закрыть', disabled: K.busy, onclick: function () { act('domino_leave'); } }));
    } else if (st.status === 'open') {
      box.appendChild(el('p', { class: 'duel-big', text: n < 2 ? 'Ждём игроков' : 'В комнате ' + n + ' из 4' }));
      box.appendChild(stakeLine(st));
      if (st.alone_ms) box.appendChild(el('p', { class: 'muted dk-alone', 'data-alone': '1' }));
      box.appendChild(seatsList(st, function (p) { return { text: p.creator ? 'создатель' : '', on: false }; }));
      if (n < 2) box.appendChild(el('p', { class: 'muted bf-need', text: 'Играют от 2 человек' }));
      if (st.creator) acts.push(el('button', { type: 'button', class: 'btn primary', text: 'Начать', disabled: n < 2 || K.busy, onclick: function () { act('domino_start'); } }));
      if (!st.my) {
        box.appendChild(el('p', { class: 'muted dk-watching', text: 'Ты наблюдаешь' }));
        if (n < 4) {
          var jb = el('button', { type: 'button', class: 'btn primary', disabled: K.busy, onclick: function () { act('domino_join'); } });
          setText(jb, st.stake ? 'Войти · ' + coins(st.stake) : 'Войти');
          acts.push(jb);
        }
        acts.push(el('button', { type: 'button', class: 'btn', text: 'К комнатам', onclick: closeRoom }));
      } else acts.push(el('button', { type: 'button', class: 'btn', text: st.stake ? 'Выйти — ставка вернётся' : 'Выйти', disabled: K.busy,
        onclick: function () { act('domino_leave', null, st.stake ? 'Ставка вернулась' : null); } }));
    } else {
      var me = st.my || {};
      box.appendChild(el('p', { class: 'duel-big', text: me.ready ? 'Ждём остальных' : 'Игра начинается' }));
      box.appendChild(stakeLine(st));
      box.appendChild(el('div', { class: 'dk-bar', 'aria-hidden': 'true' }, [el('i')]));
      box.appendChild(seatsList(st, function (p) { return { text: p.ready ? 'готово' : 'ждём', on: p.ready }; }));
      if (!st.my) acts.push(el('button', { type: 'button', class: 'btn', text: 'К комнатам', onclick: closeRoom }));
      else {
        if (!me.ready) acts.push(el('button', { type: 'button', class: 'btn primary duel-ready-btn', text: 'Готово', disabled: K.busy, onclick: function () { act('domino_ready'); } }));
        acts.push(el('button', { type: 'button', class: 'btn', text: 'Выйти', disabled: K.busy, onclick: function () { act('domino_leave'); } }));
      }
    }
    box.appendChild(el('div', { class: 'duel-acts' }, acts));
    box.appendChild(msgLine());
    return box;
  }

  /* ---------- стол ---------- */
  function outText(p) { return p.out === 'afk' || p.out === 'left' ? 'вне игры' : p.place + ' место'; }
  // Сколько костей у соперника: рубашки рядком (до 7) и число
  function countEl(n) {
    var k = Math.min(n, 7);
    var row = el('span', { class: 'dm-backs', 'aria-hidden': 'true' });
    for (var i = 0; i < k; i++) row.appendChild(el('i'));
    return el('span', { class: 'dm-count', role: 'img', 'aria-label': 'Костей в руке: ' + n }, [row, el('b', { text: String(n) })]);
  }
  function oppBox(p, st, base) {
    var turn = st.status === 'play' && st.turn === p.seat && p.place == null;
    return el('div', { class: 'dk-opp dm-opp' + (turn ? ' turn' : '') + (p.place != null ? ' out' : '') + (base ? ' base' : ''), 'data-seat': String(p.seat) }, [
      who(p, [A.avatar(p.name, p.color, true, p.avatar), el('span', { class: 'dk-opp-name', text: p.name })], 'dk-opp-head'),
      p.place == null ? countEl(p.n) : el('span', { class: 'dk-opp-tag', text: outText(p) }),
      el('div', { class: 'dk-bar sm' + (turn ? '' : ' off'), 'aria-hidden': 'true' }, [el('i')])
    ]);
  }

  function tapTile(t) {
    var my = K.st && K.st.my;
    if (!my || !my.turn || K.busy || K.anim) return;
    K.sel = K.sel === t ? null : t;
    K.msg = '';
    paint(true);
  }

  // Рука: кости по порядку; в свой ход подходящие можно выбрать, остальные притушены
  function handEl(hand, active) {
    return el('div', { class: 'dm-hand' + (hand.length > 7 ? ' many' : '') + (hand.length > 10 ? ' lots' : '') }, hand.map(function (t) {
      var can = active && !!myMove(t);
      return tileEl(t, { button: active, disabled: active && !can ? true : null, pressed: active ? K.sel === t : null,
        cls: (K.sel === t ? 'sel' : '') + (active && !can ? ' dim' : ''), onclick: can ? function () { tapTile(t); } : null });
    }));
  }

  function meBox(st) {
    var me = st.my || {};
    var myP = playerAt(me.seat) || {};
    var turn = !!me.turn;
    var fresh = turn && !K.wasTurn;
    var acts = [], hint = '';
    var mv = myMove(K.sel);
    if (turn) {
      if (!mv) hint = 'Выбери кость';
      else if (mv.l && mv.r && (st.chain || []).length > 1) hint = 'Нажми на столе, куда положить';
      else acts.push(el('button', { type: 'button', class: 'btn primary dm-put', text: 'Положить', disabled: K.busy,
        onclick: function () { play(K.sel, mv.r ? 'r' : 'l'); } }));
    } else if (st.status === 'play' && myP.place == null) {
      var tp = playerAt(st.turn) || {};
      hint = 'Ходит ' + (tp.name || '');
    }
    var line = el('div', { class: 'dk-turn-line' + (turn ? ' on' : '') + (fresh ? ' pop' : '') }, [
      el('span', { class: 'dk-turn-lbl' }, [el('span', { class: 'dk-turn-t', text: 'Твой ход' }), el('span', { class: 'dk-turn-left', 'data-left': '1' })])
    ]);
    var box = el('div', { class: 'dk-me dm-me' + (turn ? ' turn' : '') + (fresh ? ' pop' : '') + (myP.place != null ? ' out' : ''), 'data-seat': String(me.seat) });
    if (myP.place != null) {
      box.appendChild(el('div', { class: 'dk-me-done', text: outText(myP).replace(/^в/, 'В') }));
    } else {
      box.appendChild(el('div', { class: 'dk-bar' + (turn ? '' : ' off'), 'aria-hidden': 'true' }, [el('i')]));
      box.appendChild(handEl(me.hand || [], turn));
      box.appendChild(el('div', { class: 'bf-acts dm-acts' }, acts.length ? acts : [el('span', { class: 'bf-hint', text: hint || '' })]));
    }
    if (K.msg) box.appendChild(msgLine());
    K.wasTurn = turn;
    return el('div', { class: 'dk-me-wrap' }, [line, box]);
  }

  function playBox(st) {
    var base = st.my ? null : playersBySeat()[0];     // наблюдаю: внизу первый игрок
    var mySeat = st.my ? st.my.seat : base ? base.seat : 0;
    var opps = playersBySeat().filter(function (p) { return !p.me && p !== base; }).sort(function (a, b) {
      return ((a.seat - mySeat + 8) % 8) - ((b.seat - mySeat + 8) % 8);
    });
    var top = el('div', { class: 'dm-opps n' + opps.length }, opps.map(function (p) { return oppBox(p, st); }));
    return el('div', { class: 'dk-table dm-table' }, [top, boardEl(st), st.my ? meBox(st) : el('div', { class: 'dk-watch' }, base ? [oppBox(base, st, true)] : [])]);
  }

  /* ---------- анимации ---------- */
  function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function seatEl(seat) { return K.rootEl.querySelector('[data-seat="' + seat + '"]'); }
  function handOf(seat) {
    var box = seatEl(seat);
    if (!box) return null;
    return box.classList.contains('dk-me') ? (box.querySelector('.dm-hand') || box) : (box.querySelector('.dm-count') || box);
  }
  function endOf(side) {
    var b = K.rootEl.querySelector('.dm-chain');
    if (!b) return null;
    return b.querySelector('[data-end="' + side + '"]') || b.querySelector('[data-end="lr"]') || b;
  }
  async function animEntry(e) {
    var root = K.rootEl;
    var baz = root.querySelector('.dm-bazaar');
    var box = e.seat != null ? seatEl(e.seat) : null;
    if (e.kind === 'play' && PC) {
      var mine = box && box.classList.contains('dk-me');
      var from = (mine && root.querySelector('.dm-hand [data-t="' + (Math.min(Math.floor(e.t / 10), e.t % 10) * 10 + Math.max(Math.floor(e.t / 10), e.t % 10)) + '"]')) || handOf(e.seat);
      var to = endOf(e.side);
      if (!from || !to) return;
      await PC.fly(tileEl(e.t, { cls: 'dm-fly' }), from, to, { s0: mine ? 1 : 0.7, s1: 0.8, ms: 380, rot: e.side === 'l' ? -90 : 90 });
      if (e.auto && box) PC.flash(box, 'По времени');
    } else if (e.kind === 'draw' && PC && baz) {
      var dst = handOf(e.seat);
      if (!dst) return;
      PC.flash(box || dst, '+' + tilesWord(e.n || 1) + ' из базара');
      var all = [];
      for (var i = 0; i < Math.min(e.n || 1, 6); i++) all.push(PC.fly(backEl('dm-fly'), baz, dst, { s0: 0.8, s1: 0.7, delay: i * 90, ms: 320 }));
      await Promise.all(all);
    } else if (e.kind === 'pass' && box && PC) {
      PC.flash(box, 'Пропуск');
      await wait(450);
    } else if ((e.kind === 'afk' || e.kind === 'left') && box && PC) {
      PC.flash(box, 'Вне игры');
      await wait(400);
    } else {
      return;
    }
    await wait(80);
  }

  function resultBox(st) {
    var players = playersBySeat().slice().sort(function (a, b) { return a.place - b.place || a.seat - b.seat; });
    var n = players.length;
    var box = el('div', { class: 'card dk-result dm-result' });
    var me = st.my || {};
    var lastOne = me.place === n && n > 1;
    box.appendChild(el('p', { class: 'duel-title' + (lastOne ? ' lose' : me.place === 1 ? ' win' : ''),
      text: !st.my ? 'ИГРА ОКОНЧЕНА' : me.place === 1 ? 'ПОБЕДА' : lastOne ? 'ПРОИГРЫШ' : me.place + ' МЕСТО' }));
    if (st.fish) box.appendChild(el('p', { class: 'muted dm-fish', text: 'Рыба! Ходить больше некому — места по очкам в руке.' }));
    box.appendChild(el('div', { class: 'dk-places' }, players.map(function (p) {
      var net = Number(p.payout || 0) - st.stake;
      var money = el('span', { class: 'dk-pl-money' + (net > 0 ? ' plus' : net < 0 ? ' minus' : '') });
      setText(money, st.stake ? (net > 0 ? '+' : net < 0 ? '−' : '') + coins(Math.abs(net)) : '');
      var note = p.out === 'afk' ? ' · по времени' : p.out === 'left' ? ' · выход' : p.out === 'done' ? ' · все выложил' : ' · ' + pointsWord(p.points || 0);
      return el('div', { class: 'dk-pl' + (p.me ? ' me' : '') }, [
        el('span', { class: 'dk-pl-n', text: p.place + '.' }),
        el('div', { class: 'dm-pl-who' }, [
          who(p, [A.avatar(p.name, p.color, true, p.avatar), el('span', { class: 'dk-pl-name', text: p.name + note })], 'dk-who'),
          (p.hand || []).length ? el('div', { class: 'dm-left' }, p.hand.map(function (t) { return tileEl(t, { cls: 'xs' }); })) : null
        ]),
        money
      ]);
    })));
    var acts = [];
    var rm = st.rematch;
    var again = el('button', { type: 'button', class: 'btn primary', disabled: K.busy,
      text: rm && rm.in ? 'Открыть новую комнату' : rm ? 'Ещё раз · уже ' + rm.n + ' в комнате' : 'Ещё раз' });
    again.addEventListener('click', async function () {
      if (rm && rm.in) { openRoom(rm.id); return; }
      if (K.busy) return;
      K.busy = true; again.disabled = true;
      try { var id = await rpc('domino_rematch', { p_room: st.id }); A.loadPoints(); K.busy = false; openRoom(Number(id)); }
      catch (e) { K.busy = false; K.msg = errText(e); K.msgErr = true; paint(true); }
    });
    if (st.my) acts.push(again);
    acts.push(el('button', { type: 'button', class: 'btn', text: 'К комнатам', onclick: closeRoom }));
    box.appendChild(el('div', { class: 'duel-acts' }, acts));
    box.appendChild(msgLine());
    // итоговая цепочка — под результатом
    return el('div', { class: 'dm-final' }, [box, (st.chain || []).length ? boardEl(st) : null]);
  }

  function roomScreen() {
    var st = K.st;
    if (!st) return [el('p', { class: 'muted', text: 'Загружаю комнату…' })];
    var body;
    if (st.status === 'open' || st.status === 'ready') body = waitBox(st);
    else if (st.status === 'play') body = playBox(st);
    else if (st.status === 'finished') body = resultBox(st);
    else {
      var lastLog = (st.log || [])[(st.log || []).length - 1];
      var why = lastLog && (lastLog.kind === 'alone' || lastLog.kind === 'expired') ? lastLog.kind : null;
      body = el('div', { class: 'card duel-lobby' }, [
        el('p', { class: 'duel-big', text: why ? 'Комната закрыта' : 'Комната закрыта — ставки вернулись' }),
        why === 'alone' ? el('p', { class: 'muted dk-alone', text: 'За минуту никто не зашёл' + (st.stake ? ' — ставка вернулась' : '') }) : null,
        why === 'expired' ? el('p', { class: 'muted dk-alone', text: 'За 3 минуты игра не началась' + (st.stake ? ' — ставки вернулись' : '') }) : null,
        el('div', { class: 'duel-acts' }, [el('button', { type: 'button', class: 'btn', text: 'К комнатам', onclick: closeRoom })])
      ].filter(Boolean));
    }
    return st.status === 'play' ? [gameBar(st), body] : [body];
  }

  function paint(force) {
    if (!K.rootEl) return;
    var sig = K.open ? 'room:' + K.open + ':' + (K.st ? K.st.version + ':' + K.st.status : '-') : 'list';
    if (!force && sig === K.sig && K.rootEl.childNodes.length) return;
    K.sig = sig;
    K.rootEl.replaceChildren.apply(K.rootEl, K.open ? roomScreen() : lobby());
    updateTimers();
  }

  function view() {
    if (!K.rootEl) K.rootEl = el('section', { class: 'sect dk dm', 'aria-label': 'Домино' });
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
  // Со страницы «Админ»: открыть форму новой комнаты сразу в тестовом режиме (с ботами). Право проверяет база.
  function testRoom() { K.test = true; K.form = true; if (K.rootEl && K.rootEl.isConnected && !K.open) paint(true); }
  window.Domino = { view: withApi(view), enter: enter, leave: leave, isOpen: isOpen, open: withApi(openRoom), testRoom: testRoom,
    init: function () { A = window.AppAPI; }, tile: function (t, o) { if (!A) A = window.AppAPI; return tileEl(t, o); }, layout: layout };
})();
