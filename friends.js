/* Друзья: вкладка «Друзья» (мой номер, «Пригласить», поиск по номеру, заявки, список), кнопка дружбы в мини-профиле,
   выбор видимости ответа («Все / Только друзья / Только я»). Правила — в базе (supabase/friends/01_friends.sql).
   Связь с сайтом — window.AppAPI (el, sb, toast, avatar, showMsg, showError, me, person, extra, reloadDay, rerender). */
(function () {
  'use strict';
  var A = null;
  // Видимость ответа. Этап 2: сюда добавится «Компания».
  var VIS = [
    ['all', 'Все', 'Видят все участники сайта.'],
    ['friends', 'Только друзья', 'Видят только твои друзья.'],
    ['private', 'Только я', 'Не видит никто, кроме тебя.']
  ];
  var VIS_NAME = { all: 'Все', friends: 'Только друзья', private: 'Только я', legacy: 'Первые участники' };
  var F = { data: null, seq: 0, found: null, q: '' };

  function api() { A = window.AppAPI; return A; }
  function el() { return A.el.apply(null, arguments); }
  async function rpc(name, args) { var r = await A.sb().rpc(name, args || {}); if (r.error) throw r.error; return r.data; }
  function tagOf(name, tag) { return (name || 'Без имени') + '#' + tag; }

  /* ----- приглашение: пока адрес сайта, потом — личная ссылка ----- */
  function inviteUrl() {
    // Этап «приглашения по ссылке»: здесь вернуть личную ссылку (например, A.inviteLink()).
    var c = window.APP_CONFIG || {};
    return c.SITE_URL || (location.origin + location.pathname);
  }
  async function invite() {
    api();
    var url = inviteUrl();
    var text = 'Заходи в «Вопрос дня»: один вопрос в день, ответы друзей и игры.' + (A.extra().tag ? ' Мой номер: ' + tagOf(A.profileName(), A.extra().tag) + '.' : '');
    try {
      if (navigator.share) { await navigator.share({ title: 'Вопрос дня', text: text, url: url }); return; }
    } catch (e) { if (e && e.name === 'AbortError') return; }
    try { await navigator.clipboard.writeText(text + ' ' + url); A.toast('Приглашение скопировано'); }
    catch (e) { A.toast('Адрес сайта: ' + url); }
  }

  /* ----- вкладка «Друзья» ----- */
  function view() {
    api();
    var box = el('section', { class: 'fr-page' });
    var ex = A.extra();
    var mine = el('div', { class: 'card fr-me' }, [
      el('div', { class: 'fr-me-l' }, [el('span', { class: 'lbl', text: 'Мой номер' }), el('b', { class: 'fr-tag' }, [el('span', { text: A.profileName() || 'Без имени' }), el('span', { class: 'fr-tag-n', text: ex.tag ? '#' + ex.tag : '…' })])]),
      el('button', { type: 'button', class: 'btn', text: 'Скопировать', onclick: async function () {
        try { await navigator.clipboard.writeText(tagOf(A.profileName(), ex.tag)); A.toast('Номер скопирован'); } catch (e) { A.toast(tagOf(A.profileName(), ex.tag)); }
      } })
    ]);
    var inv = el('button', { type: 'button', class: 'btn primary fr-invite', text: 'Пригласить друга', onclick: invite });
    var q = el('input', { type: 'text', id: 'fr-q', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', placeholder: 'Имя#123456 или #123456' });
    q.value = F.q;
    var smsg = el('p', { class: 'msg', role: 'status' });
    var found = el('div', { class: 'fr-list' });
    var sbtn = el('button', { type: 'submit', class: 'btn', text: 'Найти' });
    var search = el('form', { class: 'card stack fr-search', onsubmit: async function (ev) {
      ev.preventDefault();
      F.q = q.value.trim();
      if (!/#\d{6}$/.test(F.q)) { A.showMsg(smsg, 'err', 'Нужен номер: «Имя#123456» или «#123456». Номер человек видит у себя во вкладке «Друзья».'); return; }
      sbtn.disabled = true; A.showMsg(smsg, '', 'Ищу…');
      try {
        var rows = (await rpc('find_member', { p_query: F.q })) || [];
        A.showMsg(smsg, '', rows.length ? '' : 'Никого не нашли. Проверь номер.');
        found.replaceChildren.apply(found, rows.map(function (r) { return personRow(r, r.state, reload); }));
      } catch (e) { A.showError(smsg, e); }
      sbtn.disabled = false;
    } }, [el('label', { class: 'lbl', for: 'fr-q', text: 'Найти по номеру' }), el('div', { class: 'row fr-search-row' }, [q, sbtn]), smsg, found]);
    var lists = el('div', { class: 'fr-lists' }, [el('p', { class: 'muted', text: 'Загружаю…' })]);
    box.append(el('h2', { class: 'sect-title', text: 'Друзья' }), mine, inv, search, lists);
    function reload() { fill(lists); }
    fill(lists);
    return [box];
  }

  async function fill(lists) {
    var seq = ++F.seq;
    try {
      var out = await Promise.all([rpc('my_friend_requests'), rpc('my_friends')]);
      if (seq !== F.seq) return;
      var reqs = out[0] || [], friends = out[1] || [];
      var inc = reqs.filter(function (r) { return r.direction === 'in'; }), outg = reqs.filter(function (r) { return r.direction === 'out'; });
      var reload = function () { fill(lists); A.reloadDay(); };
      var kids = [];
      if (inc.length) kids.push(section('Заявки в друзья · ' + inc.length, inc.map(function (r) { return personRow(r, 'incoming', reload); })));
      kids.push(section('Мои друзья' + (friends.length ? ' · ' + friends.length : ''), friends.length
        ? friends.map(function (r) { return personRow(r, 'friends', reload); })
        : [el('p', { class: 'muted', text: 'Пока никого. Пригласи друга или найди по номеру.' })]));
      if (outg.length) kids.push(section('Я позвал · ' + outg.length, outg.map(function (r) { return personRow(r, 'sent', reload); })));
      lists.replaceChildren.apply(lists, kids);
    } catch (e) {
      if (seq !== F.seq) return;
      var m = el('p', { class: 'msg' }); A.showError(m, e); lists.replaceChildren(m);
    }
  }
  function section(title, rows) { return el('div', { class: 'card stack fr-sect' }, [el('h3', { class: 'md-sub', text: title })].concat(rows)); }

  // Строка человека с кнопками по состоянию дружбы.
  function personRow(r, state, after) {
    var msg = el('span', { class: 'msg' });
    var acts = el('div', { class: 'fr-acts' });
    function act(text, cls, fn) {
      return el('button', { type: 'button', class: 'btn' + (cls ? ' ' + cls : ''), text: text, onclick: async function (ev) {
        var b = ev.currentTarget; b.disabled = true;
        try { await fn(); if (after) after(); } catch (e) { if (e) A.showError(msg, e); b.disabled = false; }
      } });
    }
    if (state === 'incoming') acts.append(act('Принять', 'primary', function () { return rpc('friend_accept', { p_user: r.user_id }); }), act('Отклонить', '', function () { return rpc('friend_decline', { p_user: r.user_id }); }));
    else if (state === 'sent') acts.append(el('span', { class: 'muted fr-state', text: 'Заявка отправлена' }), act('Отменить', '', function () { return rpc('friend_cancel', { p_user: r.user_id }); }));
    else if (state === 'friends') acts.append(act('Удалить', 'quiet-btn', function () { if (!window.confirm('Удалить ' + (r.name || '') + ' из друзей? Человек об этом не узнает.')) return Promise.reject(null); return rpc('friend_remove', { p_user: r.user_id }); }));
    else if (state === 'none') acts.append(act('Добавить в друзья', 'primary', function () { return rpc('friend_request', { p_user: r.user_id }).then(function (s) { A.toast(s === 'friends' ? 'Вы друзья' : 'Заявка отправлена'); }); }));
    var who = A.person(r.user_id, [A.avatar(r.name, r.color, true, r.avatar), el('span', { class: 'fr-name' }, [el('b', { text: r.name || 'Без имени' }), el('span', { class: 'muted', text: ' #' + r.tag })])], { cls: 'fr-who', label: 'Профиль: ' + (r.name || '') });
    return el('div', { class: 'fr-row' }, [who, acts, msg]);
  }

  /* ----- кнопка в мини-профиле: состояние дружбы ----- */
  function profileButton(uid, name) {
    api();
    var box = el('div', { class: 'fr-pbtn' });
    var msg = el('span', { class: 'msg' });
    async function draw() {
      var st;
      try { st = await rpc('friend_state', { p_user: uid }); } catch (e) { box.replaceChildren(); return; }
      var b;
      function go(fn, okText) {
        return async function () { b.disabled = true; try { var s = await fn(); if (okText) A.toast(okText(s)); draw(); A.reloadDay(); } catch (e) { A.showError(msg, e); b.disabled = false; } };
      }
      if (st === 'none') b = el('button', { type: 'button', class: 'btn primary', text: 'Добавить в друзья', onclick: go(function () { return rpc('friend_request', { p_user: uid }); }, function (s) { return s === 'friends' ? 'Вы друзья' : 'Заявка отправлена'; }) });
      else if (st === 'sent') b = el('button', { type: 'button', class: 'btn', text: 'Заявка отправлена · отменить', onclick: go(function () { return rpc('friend_cancel', { p_user: uid }); }) });
      else if (st === 'incoming') b = el('button', { type: 'button', class: 'btn primary', text: 'Принять заявку', onclick: go(function () { return rpc('friend_accept', { p_user: uid }); }, function () { return 'Вы друзья'; }) });
      else if (st === 'friends') b = el('span', { class: 'fr-badge', text: '✓ Вы друзья' });
      else { box.replaceChildren(); return; }
      box.replaceChildren(b, msg);
    }
    draw();
    return box;
  }

  /* ----- видимость ответа ----- */
  // Первый ответ: отдельное окно «Кто увидит твой ответ». Возвращает выбранное значение (или null — закрыли).
  function chooseFirst() {
    api();
    return new Promise(function (done) {
      var ov = el('div', { class: 'kc-overlay pf-overlay md-overlay', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Кто увидит твой ответ' });
      var sheet = el('div', { class: 'pf md-sheet fr-vis-sheet' });
      function close(v) { ov.remove(); if (!document.querySelector('.kc-overlay')) document.body.classList.remove('pf-lock'); done(v); }
      ov.addEventListener('click', function (ev) { if (ev.target === ov) close(null); });
      var cur = A.extra().answer_visibility || 'all';
      var msg = el('p', { class: 'msg', role: 'status' });
      var opts = VIS.map(function (v) {
        return el('button', { type: 'button', class: 'fr-vis-opt' + (v[0] === cur ? ' on' : ''), onclick: async function (ev) {
          ev.currentTarget.disabled = true;
          try { await rpc('set_default_visibility', { p_visibility: v[0] }); A.extraSet({ answer_visibility: v[0], visibility_chosen: true }); close(v[0]); }
          catch (e) { A.showError(msg, e); ev.currentTarget.disabled = false; }
        } }, [el('b', { text: v[1] }), el('span', { class: 'muted', text: v[2] })]);
      });
      sheet.append(el('h2', { class: 'md-title', text: 'Кто увидит твой ответ?' }),
        el('p', { class: 'muted', text: 'Это будет настройкой по умолчанию. Поменять можно в любой момент: под полем ответа и в Профиле.' }),
        el('div', { class: 'fr-vis-opts' }, opts), msg);
      ov.appendChild(sheet); document.body.appendChild(ov); document.body.classList.add('pf-lock');
    });
  }

  // Маленькая строка «Видят: Все ▾»: по нажатию — выбор из трёх. onPick(value) — что делать с выбором.
  function visLine(value, onPick, label) {
    api();
    var wrap = el('div', { class: 'fr-visline' });
    var open = false;
    function draw() {
      wrap.replaceChildren(el('button', { type: 'button', class: 'link quiet fr-vis-btn', 'aria-haspopup': 'true', 'aria-expanded': String(open),
        text: (label || 'Видят') + ': ' + (VIS_NAME[value] || value) + ' ▾', onclick: function (ev) { ev.stopPropagation(); open = !open; draw(); } }));
      if (open) {
        wrap.appendChild(el('div', { class: 'fr-vis-menu', role: 'menu' }, VIS.map(function (v) {
          return el('button', { type: 'button', role: 'menuitemradio', 'aria-checked': String(v[0] === value), class: 'fr-vis-item' + (v[0] === value ? ' on' : ''),
            onclick: async function (ev) {
              ev.stopPropagation();
              var old = value; value = v[0]; open = false; draw();
              try { await onPick(v[0]); } catch (e) { value = old; draw(); A.toast('Не получилось поменять'); }
            } }, [el('b', { text: v[1] }), el('span', { class: 'muted', text: v[2] })]);
        })));
      }
    }
    draw();
    return wrap;
  }

  window.Friends = { view: view, profileButton: profileButton, chooseFirst: chooseFirst, visLine: visLine, invite: invite, VIS_NAME: VIS_NAME };
})();
