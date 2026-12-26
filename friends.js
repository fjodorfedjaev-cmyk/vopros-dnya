/* Друзья и компания: вкладка «Друзья» с подвкладками «Друзья» («Мой ID», «Пригласить друга» → окно снизу, поиск по ID,
   «Заявки в друзья» — входящие и отправленные, «Мои друзья» с уровнем и меню «⋯», рейтинг) и «Компания» (создать, вступить
   по ссылке или приглашению; шапка с меню «⋯» — переименовать, поменять ссылку, пожаловаться, выйти; «Пригласить участника» —
   владельцу, участники, «Позвать в игру», рейтинг, ответы участников). Кнопка дружбы в мини-профиле,
   выбор видимости ответа («Все / Только друзья / Компания / Только я»).
   Правила — в базе (supabase/friends/01_friends.sql, supabase/companies/01_companies.sql).
   Связь с сайтом — window.AppAPI (el, sb, toast, avatar, showMsg, showError, me, person, extra, reloadDay, rerender, openGame). */
(function () {
  'use strict';
  var A = null;
  // Видимость ответа. «Компания» — только тем, кто в компании.
  var VIS_ALL = [
    ['all', 'Все', 'Видят все участники сайта.'],
    ['friends', 'Только друзья', 'Видят только твои друзья.'],
    ['company', 'Компания', 'Видят только участники твоей компании.'],
    ['private', 'Только я', 'Не видит никто, кроме тебя.']
  ];
  var VIS_NAME = { all: 'Все', friends: 'Только друзья', company: 'Компания', private: 'Только я', legacy: 'Первые участники' };
  var MAX = 20;
  var F = { data: null, seq: 0, found: null, q: '', tab: null, co: null, coSeq: 0, coAns: null, coNext: null, inv: null, coMode: null, coInvOpen: true };
  var KIND_NAME = { question: 'Вопрос', fill: 'Слово' };
  var fmtDay = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long' });

  function api() { A = window.AppAPI; return A; }
  function el() { return A.el.apply(null, arguments); }
  async function rpc(name, args) { var r = await A.sb().rpc(name, args || {}); if (r.error) throw r.error; return r.data; }
  function tagOf(name, tag) { return (name || 'Без имени') + '#' + tag; }
  function visOptions(cur) {
    var inCo = !!(A.extra() || {}).company;
    return VIS_ALL.filter(function (v) { return v[0] !== 'company' || inCo || cur === 'company'; });
  }
  function getTab() {
    if (F.tab) return F.tab;
    try { F.tab = localStorage.getItem('fr-tab') === 'company' ? 'company' : 'friends'; } catch (e) { F.tab = 'friends'; }
    return F.tab;
  }
  function setTab(t) { F.tab = t; try { localStorage.setItem('fr-tab', t); } catch (e) { /* ничего */ } A.rerender(); }
  function companyLink(code) {
    var base = (A.siteUrl && A.siteUrl()) || (window.APP_CONFIG || {}).SITE_URL || (location.origin + location.pathname);
    return base + (base.indexOf('?') >= 0 ? '&' : '?') + 'company=' + code;
  }
  async function copyText(text, okMsg) {
    try { await navigator.clipboard.writeText(text); A.toast(okMsg); } catch (e) { A.toast(text); }
  }
  // После вступления, выхода и т. п.: обновить «Мою компанию», настройки и ленту.
  async function afterCompanyChange() {
    F.co = null; F.coAns = null; F.coNext = null;
    if (A.refreshExtra) await A.refreshExtra();
    A.reloadDay();
  }

  /* ----- общие кусочки: значок, кнопка-значок, меню «⋯», окно снизу ----- */
  function ico(name) { return window.Icons ? Icons.el(name) : el('span', { text: '' }); }
  // Кнопка-значок (копировать, «ещё», «i»). label — для экранных читалок.
  function iconBtn(name, label, onclick, cls) {
    return el('button', { type: 'button', class: 'fr-ibtn' + (cls ? ' ' + cls : ''), 'aria-label': label, title: label, onclick: onclick }, [ico(name)]);
  }
  // Меню «⋯»: items — [значок, текст, действие, 'danger'?]. Закрывается нажатием мимо и Esc.
  var menuClose = null;
  function closeMenu() { if (menuClose) { var c = menuClose; menuClose = null; c(); } }
  function moreMenu(label, items) {
    var wrap = el('div', { class: 'fr-more' });
    var btn = iconBtn('more', label, function (ev) {
      ev.stopPropagation();
      if (wrap.querySelector('.menu')) { closeMenu(); return; }
      closeMenu();
      var list = (typeof items === 'function' ? items() : items).filter(Boolean);
      var menu = el('div', { class: 'menu fr-menu', role: 'menu', 'aria-label': label }, list.map(function (it) {
        return el('button', { type: 'button', role: 'menuitem', class: 'menu-item' + (it[3] ? ' ' + it[3] : ''), disabled: it[4] ? true : null,
          onclick: function (e) { e.stopPropagation(); closeMenu(); it[2](); } },
          [el('span', { class: 'mi-ico', 'aria-hidden': 'true' }, [ico(it[0])]), el('span', { text: it[1] })]);
      }));
      wrap.appendChild(menu);
      btn.setAttribute('aria-expanded', 'true');
      function outside(e) { if (!wrap.contains(e.target)) closeMenu(); }
      function key(e) { if (e.key === 'Escape') { e.stopPropagation(); closeMenu(); btn.focus(); } }
      // нажатие мимо (и на iPhone), «Назад» и смена вкладки — общий механизм сайта (popRegister); без него — как раньше, по click
      var unreg = A.popRegister ? A.popRegister(wrap, closeMenu) : null;
      if (!unreg) document.addEventListener('click', outside, true);
      document.addEventListener('keydown', key, true);
      menuClose = function () {
        menu.remove(); btn.setAttribute('aria-expanded', 'false');
        if (unreg) unreg(); else document.removeEventListener('click', outside, true);
        document.removeEventListener('keydown', key, true);
      };
      var first = menu.querySelector('.menu-item:not([disabled])'); if (first) first.focus({ preventScroll: true });
      // меню у нижней строки не должно прятаться под нижним меню сайта — докрутить, чтобы было видно целиком
      var nav = document.querySelector('.bottom-nav'), r = menu.getBoundingClientRect();
      var bottomLimit = window.innerHeight - (nav && getComputedStyle(nav).display !== 'none' ? nav.getBoundingClientRect().height : 0) - 8;
      if (r.bottom > bottomLimit) {
        var btnTop = btn.getBoundingClientRect().top, topLimit = 8;
        if (btnTop - r.height - 4 >= topLimit) menu.classList.add('up');                       // места сверху хватает — открыть вверх
        else if (!wrap.closest('.fr-sheet')) window.scrollBy(0, r.bottom - bottomLimit);         // иначе — докрутить
      }
    });
    btn.setAttribute('aria-haspopup', 'menu'); btn.setAttribute('aria-expanded', 'false');
    wrap.appendChild(btn);
    return wrap;
  }
  // Окно снизу (на широком экране — по центру). build(sheet, close).
  function bottomSheet(label, build) {
    closeMenu();
    var ov = el('div', { class: 'kc-overlay pf-overlay md-overlay fr-sheet-ov', role: 'dialog', 'aria-modal': 'true', 'aria-label': label });
    var sheet = el('div', { class: 'pf md-sheet fr-sheet' });
    function onKey(ev) { if (ev.key === 'Escape' && !menuClose) { ev.stopPropagation(); close(); } }
    function close() {
      closeMenu();
      document.removeEventListener('keydown', onKey, true);
      ov.remove();
      if (!document.querySelector('.kc-overlay')) document.body.classList.remove('pf-lock');
    }
    document.addEventListener('keydown', onKey, true);
    ov.addEventListener('click', function (ev) { if (ev.target === ov) close(); });
    ov.appendChild(sheet); document.body.appendChild(ov); document.body.classList.add('pf-lock');
    build(sheet, close);
    return close;
  }
  function sheetHead(title, close, menu) {
    return el('div', { class: 'fr-sheet-head' }, [el('h2', { class: 'md-title', text: title }), menu || null,
      iconBtn('plus', 'Закрыть', close, 'fr-x')]);
  }
  async function shareOrCopy(text, url, okMsg) {
    try {
      if (navigator.share) { await navigator.share({ title: 'Вопрос дня', text: text, url: url }); return; }
    } catch (e) { if (e && e.name === 'AbortError') return; }
    copyText(text + ' ' + url, okMsg);
  }

  /* ----- приглашение на сайт: личная ссылка ----- */
  function siteBase() { return (A.siteUrl && A.siteUrl()) || (window.APP_CONFIG || {}).SITE_URL || (location.origin + location.pathname); }
  function inviteLink(code) { var b = siteBase(); return b + (b.indexOf('?') >= 0 ? '&' : '?') + 'invite=' + code; }
  var INVITE_TEXT = 'Заходи в «Вопрос дня»: один вопрос в день, ответы друзей и игры. Это моё личное приглашение:';
  // Поделиться личной ссылкой сразу (без окна) — оставлено для совместимости (Friends.invite).
  async function invite() {
    api();
    var me;
    try { me = await rpc('my_invite'); F.inv = me; } catch (e) { var m = el('p'); A.showError(m, e); A.toast(m.textContent || 'Не получилось'); return; }
    shareOrCopy(INVITE_TEXT, inviteLink(me.code), 'Приглашение скопировано');
  }
  function invStatus(r) {
    return r.deleted ? 'аккаунт удалён'
      : r.result === 'rewarded' ? 'награда получена · +' + (r.coins || 0)
      : r.result === 'blocked' ? 'без награды (отключено модератором)'
      : r.result === 'limit' ? 'без награды (лимит)'
      : r.result ? 'без награды'
      : (r.days || 0) >= 1 ? 'ответил ' + Math.min(r.days, 2) + ' день из 2' : 'ждём ответа · 0 из 2 дней';
  }
  // Окно «Пригласи друга»: награды, условие, ссылка, «Поделиться», счётчики, приглашённые со статусом; «Новая ссылка» — в «⋯».
  function inviteSheet() {
    api();
    bottomSheet('Пригласи друга', function (sheet, close) {
      async function draw() {
        var d;
        try { d = await rpc('my_invite'); F.inv = d; } catch (e) {
          var m = el('p', { class: 'msg' }); A.showError(m, e);
          sheet.replaceChildren(sheetHead('Пригласи друга', close), m); return;
        }
        var url = inviteLink(d.code);
        var canChange = !d.next_change_at || new Date(d.next_change_at).getTime() <= Date.now();
        var msg = el('p', { class: 'msg', role: 'status' });
        var menu = moreMenu('Ещё', [
          ['link', canChange ? 'Новая ссылка' : 'Новая ссылка — раз в сутки', async function () {
            if (!window.confirm('Сделать новую ссылку? Старая ссылка перестанет работать (кто уже зарегистрировался — останется).')) return;
            try { await rpc('invite_new_code'); A.toast('Новая ссылка готова'); draw(); } catch (e) { A.showError(msg, e); }
          }, '', !canChange]
        ]);
        var items = d.items || [];
        var earned = items.reduce(function (s, r) { return s + (r.result === 'rewarded' ? Number(r.coins || 0) : 0); }, 0);
        var kids = [sheetHead('Пригласи друга', close, menu)];
        if (d.blocked) kids.push(el('p', { class: 'muted', text: 'Награды за приглашения тебе отключены модератором. Приглашать друзей можно, как обычно.' }));
        else {
          kids.push(el('div', { class: 'inv-rewards' }, [
            el('div', { class: 'inv-rw' }, [el('b', { text: d.reward_coins + ' монет' }), el('span', { class: 'muted', text: 'Тебе' })]),
            el('div', { class: 'inv-rw' }, [el('b', { text: 'Бесплатный пак' }), el('span', { class: 'muted', text: 'Другу' })])
          ]));
          kids.push(el('p', { class: 'muted small inv-cond', text: 'Когда друг подтвердит почту и ответит на вопрос дня в 2 разных дня.' }));
        }
        kids.push(el('div', { class: 'inv-link' }, [el('code', { class: 'co-link', text: url }),
          iconBtn('copy', 'Скопировать ссылку', function () { copyText(url, 'Скопировано'); })]));
        kids.push(el('button', { type: 'button', class: 'btn primary inv-share', onclick: function () { shareOrCopy(INVITE_TEXT, url, 'Приглашение скопировано'); } },
          [ico('share'), el('span', { text: 'Поделиться ссылкой' })]));
        kids.push(el('div', { class: 'inv-stats' }, [
          el('div', {}, [el('b', { text: String(items.length + (d.pending || 0)) }), el('span', { class: 'muted', text: 'Приглашено' })]),
          el('div', {}, [el('b', {}, [earned.toLocaleString('ru-RU') + ' 🪙']), el('span', { class: 'muted', text: 'Заработано' })])
        ]));
        if (d.pending) kids.push(el('p', { class: 'muted small', text: 'Ещё ' + d.pending + ' — зарегистрировались по ссылке, ждём подтверждения почты.' }));
        if (items.length) kids.push(el('div', { class: 'inv-list' }, items.map(function (r) {
          return el('div', { class: 'fr-row' }, [who({ user_id: r.user_id, name: r.name, color: r.color, avatar: r.avatar, tag: r.tag }),
            el('span', { class: 'inv-st' + (r.result === 'rewarded' ? ' ok' : ''), text: invStatus(r) })]);
        })));
        kids.push(msg);
        sheet.replaceChildren.apply(sheet, kids);
      }
      sheet.append(sheetHead('Пригласи друга', close), el('p', { class: 'muted', text: 'Загружаю…' }));
      draw();
    });
  }

  // Участник открыл чужую личную ссылку: «Добавить в друзья» (без награды).
  async function openInvite(code) {
    api();
    var p;
    try { p = await rpc('invite_preview', { p_code: code }); } catch (e) { var m = el('p'); A.showError(m, e); A.toast(m.textContent || 'Ссылка не работает'); return; }
    if (p.me) { A.toast('Это твоя ссылка-приглашение — отправь её другу'); return; }
    var ov = el('div', { class: 'kc-overlay pf-overlay md-overlay', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Приглашение' });
    var sheet = el('div', { class: 'pf md-sheet' });
    function close() { ov.remove(); if (!document.querySelector('.kc-overlay')) document.body.classList.remove('pf-lock'); }
    ov.addEventListener('click', function (ev) { if (ev.target === ov) close(); });
    var msg = el('p', { class: 'msg', role: 'status' });
    var acts = el('div', { class: 'kc-actions' });
    if (p.state === 'friends') acts.append(el('p', { class: 'muted', text: 'Вы уже друзья.' }), el('button', { type: 'button', class: 'btn', text: 'Закрыть', onclick: close }));
    else if (p.state === 'sent') acts.append(el('p', { class: 'muted', text: 'Заявка уже отправлена.' }), el('button', { type: 'button', class: 'btn', text: 'Закрыть', onclick: close }));
    else {
      var b = el('button', { type: 'button', class: 'btn primary', text: p.state === 'incoming' ? 'Принять заявку' : 'Добавить в друзья' });
      b.onclick = async function () {
        b.disabled = true;
        try { await rpc(p.state === 'incoming' ? 'friend_accept' : 'friend_request', { p_user: p.user_id }); close(); A.toast(p.state === 'incoming' ? 'Вы друзья' : 'Заявка отправлена'); A.reloadDay(); }
        catch (e) { A.showError(msg, e); b.disabled = false; }
      };
      acts.append(b, el('button', { type: 'button', class: 'btn', text: 'Отмена', onclick: close }));
    }
    var av = A.avatar(p.name, p.color, false, p.avatar); av.classList.add('pf-av'); if (p.user_id && A.avTag) A.avTag(av, p.user_id);
    sheet.append(el('button', { type: 'button', class: 'pf-close kc-close', 'aria-label': 'Закрыть', text: '×', onclick: close }),
      el('div', { class: 'pf-head' }, [av, el('h2', { class: 'pf-name', text: p.name || 'Участник' })]),
      el('p', { class: 'muted', text: 'Приглашает тебя в друзья. У тебя уже есть аккаунт, поэтому это просто заявка в друзья.' }),
      acts, msg);
    ov.appendChild(sheet); document.body.appendChild(ov); document.body.classList.add('pf-lock');
  }

  /* ----- вкладка «Друзья»: две подвкладки ----- */
  function view() {
    api();
    closeMenu();
    var tab = getTab();
    var ex = A.extra() || {};
    var nInv = ex.company_invites || 0;
    var sw = el('div', { class: 'segment fr-tabs', role: 'group', 'aria-label': 'Друзья или компания' }, [
      el('button', { type: 'button', 'aria-pressed': String(tab === 'friends'), text: 'Друзья', onclick: function () { if (tab !== 'friends') setTab('friends'); } }),
      el('button', { type: 'button', 'aria-pressed': String(tab === 'company'), onclick: function () { if (tab !== 'company') setTab('company'); } },
        [el('span', { text: 'Компания' }), nInv && !ex.company ? el('span', { class: 'seg-badge', text: String(nInv) }) : null])
    ]);
    var box = el('section', { class: 'fr-page' }, [sw]);
    if (tab === 'company') box.append.apply(box, companyView());
    else box.append.apply(box, friendsView());
    return [box];
  }

  // Рейтинг по опыту: только «среди друзей» и «в компании» (общей таблицы нет). Всё считает база: xp_rating(круг, период).
  function ratingPeriod(scope) { try { return localStorage.getItem('rt-' + scope) === 'all' ? 'all' : 'week'; } catch (e) { return 'week'; } }
  function ratingCard(scope) {
    var box = el('div', { class: 'card stack rt-card' });
    var period = ratingPeriod(scope), seq = 0, showInfo = false;
    var title = scope === 'friends' ? 'Рейтинг друзей' : 'Рейтинг компании';
    function row(r) {
      return el('div', { class: 'rt-row' + (r.me ? ' me' : '') }, [
        el('span', { class: 'rt-place', text: String(r.rank) }),
        A.person(r.user_id, [A.avatar(r.name, r.color, true, r.avatar), el('span', { class: 'fr-name', text: (r.name || 'Без имени') + (r.me ? ' (ты)' : '') })], { cls: 'fr-who', label: 'Профиль: ' + (r.name || '') }),
        el('span', { class: 'rt-lvl', text: 'ур. ' + r.level }),
        el('span', { class: 'rt-xp', text: Number(r.xp || 0).toLocaleString('ru-RU') })
      ]);
    }
    function draw(data, err) {
      var seg = el('div', { class: 'segment rt-seg', role: 'group', 'aria-label': 'Период' }, [['week', 'Неделя'], ['all', 'Всё время']].map(function (p) {
        return el('button', { type: 'button', 'aria-pressed': String(period === p[0]), text: p[1], onclick: function () {
          if (period === p[0]) return; period = p[0]; try { localStorage.setItem('rt-' + scope, period); } catch (e) { /* ничего */ } load();
        } });
      }));
      var info = iconBtn('info', 'Как считается опыт', function () { showInfo = !showInfo; draw(data, err); }, 'rt-info' + (showInfo ? ' on' : ''));
      info.setAttribute('aria-expanded', String(showInfo));
      var kids = [el('div', { class: 'fr-h' }, [el('h3', { class: 'md-sub', text: title }), info]), seg];
      if (showInfo) kids.push(el('p', { class: 'muted small rt-note', text: 'Неделя считается с понедельника. Опыт — за ответы, игры Соло, карточки и Лавку; он не тратится, только растёт.' }));
      if (err) kids.push(err);
      else if (!data) kids.push(el('p', { class: 'muted', text: 'Загружаю…' }));
      else {
        var items = data.items || [];
        var mine = items.filter(function (r) { return r.me; })[0];
        var top = items.slice(0, 20);
        var list = el('div', { class: 'rt-list' }, top.map(row));
        if (mine && mine.rank > 20) list.append(el('div', { class: 'rt-gap', text: '…' }), row(mine));
        kids.push(list);
        if (items.length <= 1) kids.push(el('p', { class: 'muted small', text: scope === 'friends' ? 'Добавь друзей — и соревнуйтесь по опыту.' : 'Позови друзей в компанию — и соревнуйтесь по опыту.' }));
      }
      box.replaceChildren.apply(box, kids);
    }
    async function load() {
      var my = ++seq;
      draw(null);
      try { var d = await rpc('xp_rating', { p_scope: scope, p_period: period }); if (my === seq) draw(d); }
      catch (e) { if (my !== seq) return; var m = el('p', { class: 'msg' }); A.showError(m, e); draw(null, m); }
    }
    load();
    return box;
  }

  function friendsView() {
    var ex = A.extra();
    var mine = el('div', { class: 'card fr-me' }, [
      el('span', { class: 'lbl', text: 'Мой ID' }),
      el('b', { class: 'fr-tag' }, [el('span', { text: A.profileName() || 'Без имени' }), el('span', { class: 'fr-tag-n', text: ex.tag ? '#' + ex.tag : '…' })]),
      iconBtn('copy', 'Скопировать мой ID', function () { if (ex.tag) copyText(tagOf(A.profileName(), ex.tag), 'Скопировано'); })
    ]);
    var badge = el('span', { class: 'fr-inv-badge', hidden: true });
    var inv = el('button', { type: 'button', class: 'btn primary fr-invite', onclick: inviteSheet }, [el('span', { text: 'Пригласить друга' }), badge]);
    (F.inv ? Promise.resolve(F.inv) : rpc('my_invite').then(function (d) { F.inv = d; return d; })).then(function (d) {
      if (d && !d.blocked && d.reward_coins > 0) { badge.textContent = '+' + d.reward_coins + ' монет'; badge.hidden = false; }
    }, function () { /* без отметки */ });
    // Поиск по ID: сам — как только введены 6 цифр; стрелка — запасной вариант.
    var q = el('input', { type: 'text', id: 'fr-q', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', inputmode: 'text',
      placeholder: 'Найти друга по ID', 'aria-label': 'Найти друга по ID: Имя#123456 или 123456' });
    q.value = F.q;
    var smsg = el('p', { class: 'msg', role: 'status' });
    var found = el('div', { class: 'fr-list' });
    var lastAuto = null, busy = false;
    function norm(v) { v = v.trim(); return /^\d{6}$/.test(v) ? '#' + v : v; }
    async function doSearch(auto) {
      var v = norm(q.value);
      F.q = q.value.trim();
      if (!/#\d{6}$/.test(v)) { if (!auto) A.showMsg(smsg, 'err', 'Нужен ID: 6 цифр, например «123456» или «Имя#123456». Свой ID человек видит во вкладке «Друзья».'); return; }
      if (busy || (auto && v === lastAuto)) return;
      lastAuto = v; busy = true; A.showMsg(smsg, '', 'Ищу…');
      try {
        var rows = (await rpc('find_member', { p_query: v })) || [];
        A.showMsg(smsg, '', rows.length ? '' : 'Никого не нашли. Проверь ID.');
        found.replaceChildren.apply(found, rows.map(function (r) { return personRow(r, r.state, function () { found.replaceChildren(); reload(); }); }));
      } catch (e) { A.showError(smsg, e); }
      busy = false;
    }
    q.addEventListener('input', function () { if (/(^|#)\d{6}$/.test(q.value.trim())) doSearch(true); else if (!q.value.trim()) { found.replaceChildren(); A.showMsg(smsg, '', ''); lastAuto = null; } });
    var search = el('form', { class: 'card fr-search', onsubmit: function (ev) { ev.preventDefault(); lastAuto = null; doSearch(false); } }, [
      el('div', { class: 'fr-search-row' }, [q, el('button', { type: 'submit', class: 'fr-ibtn fr-go', 'aria-label': 'Найти', title: 'Найти' }, [ico('arrow')])]), smsg, found]);
    var lists = el('div', { class: 'fr-lists' }, [el('p', { class: 'muted', text: 'Загружаю…' })]);
    // Приглашение в компанию приходит сюда же — заметной строкой.
    var coNote = ex.company_invites && !ex.company ? el('button', { type: 'button', class: 'card fr-co-note', onclick: function () { setTab('company'); } },
      [el('b', { text: 'Тебя зовут в компанию' }), el('span', { class: 'muted', text: 'Посмотреть приглашение →' })]) : null;
    function reload() { fill(lists); }
    fill(lists);
    return [coNote, mine, inv, search, lists, ratingCard('friends')].filter(Boolean);
  }

  // «Заявки в друзья» (всегда, со счётчиком; внутри входящие и отправленные) и «Мои друзья» (если есть) с уровнем и меню «⋯».
  async function fill(lists) {
    var seq = ++F.seq;
    try {
      var out = await Promise.all([rpc('my_friend_requests'), rpc('my_friends'), rpc('xp_rating', { p_scope: 'friends', p_period: 'all' }).catch(function () { return null; })]);
      if (seq !== F.seq) return;
      var reqs = out[0] || [], friends = out[1] || [];
      var lvl = {}; ((out[2] && out[2].items) || []).forEach(function (r) { lvl[r.user_id] = r.level; });
      var inc = reqs.filter(function (r) { return r.direction === 'in'; }), outg = reqs.filter(function (r) { return r.direction === 'out'; });
      var reload = function () { fill(lists); A.reloadDay(); };
      var reqKids = [el('h3', { class: 'md-sub' }, [el('span', { text: 'Заявки в друзья' }), el('span', { class: 'fr-count' + (inc.length ? ' on' : ''), text: String(inc.length) })])];
      if (!inc.length && !outg.length) reqKids.push(el('p', { class: 'muted small', text: 'Новых заявок нет.' }));
      if (inc.length) reqKids.push(el('p', { class: 'lbl', text: 'Входящие' }));
      inc.forEach(function (r) { reqKids.push(personRow(r, 'incoming', reload)); });
      if (outg.length) reqKids.push(el('p', { class: 'lbl', text: 'Отправленные · ' + outg.length }));
      outg.forEach(function (r) { reqKids.push(personRow(r, 'sent', reload)); });
      var kids = [el('div', { class: 'card stack fr-sect fr-reqs' }, reqKids)];
      if (friends.length) kids.push(section('Мои друзья · ' + friends.length, friends.map(function (r) { r.level = lvl[r.user_id]; return personRow(r, 'friends', reload); })));
      lists.replaceChildren.apply(lists, kids);
    } catch (e) {
      if (seq !== F.seq) return;
      var m = el('p', { class: 'msg' }); A.showError(m, e); lists.replaceChildren(m);
    }
  }
  function section(title, rows, extra) {
    return el('div', { class: 'card stack fr-sect' }, [extra ? el('div', { class: 'fr-h' }, [el('h3', { class: 'md-sub', text: title }), extra]) : el('h3', { class: 'md-sub', text: title })].concat(rows));
  }

  function actBtn(text, cls, fn, msg, after) {
    return el('button', { type: 'button', class: 'btn' + (cls ? ' ' + cls : ''), text: text, onclick: async function (ev) {
      var b = ev.currentTarget; b.disabled = true;
      try { await fn(); if (after) after(); } catch (e) { if (e) A.showError(msg, e); b.disabled = false; }
    } });
  }
  function who(r, extra) {
    return A.person(r.user_id, [A.avatar(r.name, r.color, true, r.avatar), el('span', { class: 'fr-name' },
      [el('b', { text: r.name || 'Без имени' }), r.tag ? el('span', { class: 'muted fr-id', text: ' #' + r.tag }) : null].concat(extra || []))],
      { cls: 'fr-who', label: 'Профиль: ' + (r.name || '') });
  }

  // Строка человека с действиями по состоянию дружбы. У друга — уровень и меню «⋯» (убрать, заблокировать, пожаловаться).
  function personRow(r, state, after) {
    var msg = el('span', { class: 'msg' });
    var acts = el('div', { class: 'fr-acts' });
    function act(text, cls, fn) { return actBtn(text, cls, fn, msg, after); }
    if (state === 'incoming') acts.append(act('Принять', 'primary', function () { return rpc('friend_accept', { p_user: r.user_id }); }), act('Отклонить', '', function () { return rpc('friend_decline', { p_user: r.user_id }); }));
    else if (state === 'sent') acts.append(el('span', { class: 'muted fr-state', text: 'Заявка отправлена' }), act('Отменить', '', function () { return rpc('friend_cancel', { p_user: r.user_id }); }));
    else if (state === 'friends') {
      if (r.level) acts.append(el('span', { class: 'fr-lvl', text: 'ур. ' + r.level }));
      acts.append(moreMenu('Действия: ' + (r.name || ''), function () {
        return [
          ['unfriend', 'Убрать из друзей', async function () {
            if (!window.confirm('Убрать ' + (r.name || '') + ' из друзей? Человек об этом не узнает.')) return;
            try { await rpc('friend_remove', { p_user: r.user_id }); A.toast('Убрано из друзей'); if (after) after(); } catch (e) { A.showError(msg, e); }
          }],
          window.Moderation ? ['block', 'Заблокировать', function () { window.Moderation.block(r.user_id, r.name, after); }] : null,
          window.Moderation ? ['flag', 'Пожаловаться', function () { window.Moderation.report('profile', r.user_id, r.name, { avatar: A.avHas ? A.avHas(r.user_id) : false }); }] : null
        ];
      }));
    }
    else if (state === 'none') acts.append(act('Добавить в друзья', 'primary', function () { return rpc('friend_request', { p_user: r.user_id }).then(function (s) { A.toast(s === 'friends' ? 'Вы друзья' : 'Заявка отправлена'); }); }));
    return el('div', { class: 'fr-row' }, [who(r), acts, msg]);
  }

  /* ----- подвкладка «Компания» ----- */
  function companyView() {
    var body = el('div', { class: 'co-body' }, [el('p', { class: 'muted', text: 'Загружаю…' })]);
    loadCompany(body);
    return [body];
  }

  async function loadCompany(body) {
    var seq = ++F.coSeq;
    try {
      var out = await Promise.all([rpc('my_company'), rpc('my_company_invites')]);
      if (seq !== F.coSeq) return;
      F.co = out[0];
      var ex = A.extra() || {};
      var hadCo = !!ex.company, hasCo = !!F.co;
      A.extraSet({ company: F.co ? { id: F.co.id, name: F.co.name, is_owner: F.co.is_owner } : null, company_invites: (out[1] || []).length });
      if (hadCo !== hasCo) A.reloadDay();
      var reload = function () { loadCompany(body); };
      body.replaceChildren.apply(body, F.co ? companyCard(F.co, reload) : noCompany(out[1] || [], reload));
    } catch (e) {
      if (seq !== F.coSeq) return;
      var m = el('p', { class: 'msg' }); A.showError(m, e); body.replaceChildren(m);
    }
  }

  // Без компании: коротко, «Создать» / «Вступить по ссылке» (поле появляется после нажатия), приглашения — строкой со счётчиком.
  function noCompany(invites, reload) {
    var kids = [];
    var mode = F.coMode || null;   // null | 'create' | 'join'
    var intro = el('div', { class: 'card stack co-intro' });
    function drawIntro() {
      var acts = el('div', { class: 'row co-start' }, [
        el('button', { type: 'button', class: 'btn primary', 'aria-pressed': String(mode === 'create'), text: 'Создать компанию', onclick: function () { mode = F.coMode = mode === 'create' ? null : 'create'; drawIntro(); } }),
        el('button', { type: 'button', class: 'btn', 'aria-pressed': String(mode === 'join'), text: 'Вступить по ссылке', onclick: function () { mode = F.coMode = mode === 'join' ? null : 'join'; drawIntro(); } })
      ]);
      var parts = [el('h3', { class: 'md-sub', text: 'Собери свою компанию' }),
        el('p', { class: 'muted', text: 'Закрытая группа до ' + MAX + ' участников с общими ответами и рейтингом.' }), acts,
        el('p', { class: 'muted small', text: 'Можно состоять только в одной компании.' })];
      if (mode === 'create') {
        var name = el('input', { type: 'text', id: 'co-name', maxlength: 40, autocomplete: 'off', placeholder: 'Название, например: Соседи по даче', 'aria-label': 'Название компании' });
        var cmsg = el('p', { class: 'msg', role: 'status' });
        var cbtn = el('button', { type: 'submit', class: 'btn primary', text: 'Создать' });
        parts.push(el('form', { class: 'stack tight co-create', onsubmit: async function (ev) {
          ev.preventDefault();
          var v = name.value.trim().replace(/\s+/g, ' ');
          if (v.length < 2 || v.length > 40) { A.showMsg(cmsg, 'err', 'Название — от 2 до 40 символов.'); return; }
          cbtn.disabled = true; A.showMsg(cmsg, '', 'Создаю…');
          try { await rpc('company_create', { p_name: v }); F.coMode = null; A.toast('Компания создана'); await afterCompanyChange(); reload(); }
          catch (e) { A.showError(cmsg, e); cbtn.disabled = false; }
        } }, [el('div', { class: 'fr-search-row' }, [name, cbtn]), cmsg]));
        setTimeout(function () { name.focus(); }, 0);
      } else if (mode === 'join') {
        var link = el('input', { type: 'text', id: 'co-link', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', placeholder: 'Ссылка от владельца компании', 'aria-label': 'Ссылка на компанию' });
        var jmsg = el('p', { class: 'msg', role: 'status' });
        parts.push(el('form', { class: 'stack tight co-join', onsubmit: function (ev) {
          ev.preventDefault();
          var m = link.value.trim().match(/([0-9a-f]{16})\s*$/i);
          if (!m) { A.showMsg(jmsg, 'err', 'Вставь ссылку целиком — её даёт владелец компании.'); return; }
          A.showMsg(jmsg, '', '');
          openJoin(m[1].toLowerCase(), reload);
        } }, [el('div', { class: 'fr-search-row' }, [link, el('button', { type: 'submit', class: 'btn', text: 'Открыть' })]),
          el('p', { class: 'muted small', text: 'Ссылку даёт владелец. Он может и позвать тебя из друзей — приглашение появится ниже.' }), jmsg]));
        setTimeout(function () { link.focus(); }, 0);
      }
      intro.replaceChildren.apply(intro, parts);
    }
    drawIntro();
    kids.push(intro);
    if (invites.length) {
      var open = F.coInvOpen !== false;
      var invBox = el('div', { class: 'card stack fr-sect co-invites' });
      var drawInv = function () {
        var head = el('button', { type: 'button', class: 'co-inv-toggle', 'aria-expanded': String(open), onclick: function () { open = F.coInvOpen = !open; drawInv(); } },
          [el('span', { class: 'md-sub', text: 'Приглашения' }), el('span', { class: 'fr-count on', text: String(invites.length) }), el('span', { class: 'muted co-chev', text: open ? '▴' : '▾' })]);
        var rows = !open ? [] : invites.map(function (inv) {
          var msg = el('span', { class: 'msg' });
          return el('div', { class: 'fr-row co-inv' }, [
            el('span', { class: 'fr-name' }, [el('b', { text: inv.name }), el('span', { class: 'muted', text: ' · ' + inv.members + ' из ' + MAX + (inv.inviter_name ? ' · зовёт ' + inv.inviter_name : '') })]),
            el('div', { class: 'fr-acts' }, [
              el('button', { type: 'button', class: 'btn primary', text: 'Посмотреть', onclick: function () {
                joinScreen({ id: inv.company_id, name: inv.name, members: inv.members, owner_name: inv.owner_name, inviter_name: inv.inviter_name }, { invite: true, after: reload });
              } }),
              actBtn('Отклонить', '', function () { return rpc('company_invite_decline', { p_company: inv.company_id }); }, msg, function () { A.refreshExtra && A.refreshExtra(); reload(); })
            ]), msg
          ]);
        });
        invBox.replaceChildren.apply(invBox, [head].concat(rows));
      };
      drawInv();
      kids.push(invBox);
    }
    return kids;
  }

  // В компании: шапка с меню «⋯», «Пригласить участника» (владельцу), участники (у владельца — «⋯» → «Исключить»),
  // «Позвать в игру», рейтинг компании, ответы участников.
  function companyCard(co, reload) {
    var me = A.me();
    var kids = [];
    var msg = el('p', { class: 'msg', role: 'status' });
    var rn = el('input', { type: 'text', maxlength: 40, 'aria-label': 'Новое название' }); rn.value = co.name;
    var rbox = el('form', { class: 'fr-search-row co-rename', hidden: true, onsubmit: async function (ev) {
      ev.preventDefault();
      try { await rpc('company_rename', { p_name: rn.value.trim() }); A.toast('Переименовано'); await afterCompanyChange(); reload(); } catch (e) { A.showError(msg, e); }
    } }, [rn, el('button', { type: 'submit', class: 'btn', text: 'Сохранить' })]);
    var menu = moreMenu('Действия с компанией', function () {
      return [
        co.is_owner ? ['edit', 'Переименовать', function () { rbox.hidden = false; rn.focus(); rn.select(); }] : null,
        co.is_owner ? ['link', 'Поменять ссылку', async function () {
          if (!window.confirm('Сделать новую ссылку? Старая перестанет работать.')) return;
          try { await rpc('company_new_link'); A.toast('Новая ссылка готова, старая не работает'); reload(); } catch (e) { A.showError(msg, e); }
        }] : null,
        window.Moderation ? ['flag', 'Пожаловаться на компанию', function () { window.Moderation.report('company', co.id, co.name); }] : null,
        ['leave', 'Выйти из компании', async function () {
          var text = 'Выйти из компании «' + co.name + '»? Твои ответы с видимостью «Компания» станут «Только я».' +
            (co.is_owner && co.size > 1 ? ' Владельцем станет следующий участник по времени вступления.' : '') +
            (co.size <= 1 ? ' Ты последний — компания удалится.' : '');
          if (!window.confirm(text)) return;
          try { await rpc('company_leave'); A.toast('Ты вышел из компании'); await afterCompanyChange(); reload(); } catch (e) { A.showError(msg, e); }
        }, 'danger']
      ];
    });
    kids.push(el('div', { class: 'card stack co-head' }, [
      el('div', { class: 'fr-h' }, [el('div', { class: 'co-title' }, [el('h3', { class: 'co-name', text: co.name }),
        el('span', { class: 'muted', text: co.size + ' из ' + MAX + ' участников' + (co.is_owner ? ' · ты владелец' : '') })]), menu]),
      rbox, msg]));
    if (co.is_owner) kids.push(el('button', { type: 'button', class: 'btn primary fr-invite', text: 'Пригласить участника', onclick: function () { companyInviteSheet(co, reload); } }));

    // Участники
    var rows = (co.members || []).map(function (m) {
      var rmsg = el('span', { class: 'msg' });
      var acts = el('div', { class: 'fr-acts' });
      if (m.user_id !== me && co.is_owner) acts.append(moreMenu('Действия: ' + (m.name || ''), [
        ['unfriend', 'Исключить из компании', async function () {
          if (!window.confirm('Исключить ' + (m.name || '') + ' из компании? Ответы этого человека с видимостью «Компания» станут «Только я».')) return;
          try { await rpc('company_kick', { p_user: m.user_id }); await afterCompanyChange(); reload(); } catch (e) { A.showError(rmsg, e); }
        }, 'danger']
      ]));
      return el('div', { class: 'fr-row' }, [who(m, [m.is_owner ? el('span', { class: 'co-owner', text: 'владелец' }) : null, m.user_id === me ? el('span', { class: 'muted', text: ' · ты' }) : null]), acts, rmsg]);
    });
    kids.push(section('Участники · ' + co.size, rows));

    // Позвать в игру — компактной строкой
    kids.push(el('div', { class: 'card co-play' }, [
      el('div', { class: 'fr-h' }, [el('h3', { class: 'md-sub', text: 'Позвать в игру' }),
        iconBtn('info', 'Как это работает', function (ev) { var n = ev.currentTarget.closest('.co-play').querySelector('.co-play-note'); n.hidden = !n.hidden; })]),
      el('p', { class: 'muted small co-play-note', hidden: true, text: 'Открой комнату в карточной игре или в настольной — участники компании увидят её в списке комнат и смогут сесть за стол.' }),
      el('div', { class: 'co-play-acts' }, [
        el('button', { type: 'button', class: 'btn', text: 'Дурак', onclick: function () { A.openGame('durak'); } }),
        el('button', { type: 'button', class: 'btn', text: 'Покер', onclick: function () { A.openGame('poker'); } }),
        el('button', { type: 'button', class: 'btn', text: 'Верю — не верю', onclick: function () { A.openGame('bluff'); } }),
        el('button', { type: 'button', class: 'btn', text: 'Домино', onclick: function () { A.openGame('domino'); } }),
        A.boardOn && A.boardOn('shpion') ? el('button', { type: 'button', class: 'btn', text: 'Шпион', onclick: function () { A.openGame('shpion'); } }) : null,
        A.boardOn && A.boardOn('mafia') ? el('button', { type: 'button', class: 'btn', text: 'Мафия', onclick: function () { A.openGame('mafia'); } }) : null,
        A.boardOn && A.boardOn('one_card') ? el('button', { type: 'button', class: 'btn', text: 'Одна карта', onclick: function () { A.openGame('one_card'); } }) : null
      ])
    ]));

    kids.push(ratingCard('company'));

    // Ответы участников, видимые мне
    var ansBox = el('div', { class: 'card stack co-answers' }, [el('h3', { class: 'md-sub', text: 'Ответы участников' }), el('p', { class: 'muted', text: 'Загружаю…' })]);
    kids.push(ansBox);
    loadAnswers(ansBox, false);
    return kids;
  }

  // Окно «Пригласить участника» (только владелец): ссылка компании (копировать / поделиться), позвать друзей, кого уже позвал.
  function companyInviteSheet(co, reload) {
    bottomSheet('Пригласить участника', function (sheet, close) {
      var url = companyLink(co.join_code);
      var text = 'Вступай в мою компанию «' + co.name + '» в «Вопросе дня»:';
      var list = el('div', { class: 'fr-list' }, [el('p', { class: 'muted', text: 'Загружаю друзей…' })]);
      var waiting = el('div', { class: 'fr-list' });
      function drawWaiting(invited) {
        if (!invited.length) { waiting.replaceChildren(); return; }
        waiting.replaceChildren.apply(waiting, [el('p', { class: 'lbl', text: 'Ждём ответа · ' + invited.length })].concat(invited.map(function (r) {
          var m = el('span', { class: 'msg' });
          return el('div', { class: 'fr-row' }, [who(r), el('div', { class: 'fr-acts' }, [actBtn('Отменить', '', function () { return rpc('company_invite_cancel', { p_user: r.user_id }); }, m, refresh)]), m]);
        })));
      }
      async function refresh() {
        try {
          var out = await Promise.all([rpc('my_company'), rpc('my_friends')]);
          var c = out[0] || co, fr = out[1] || [];
          var invited = c.invited || [];
          drawWaiting(invited);
          var inCo = {}; (c.members || []).forEach(function (m) { inCo[m.user_id] = 1; });
          var inv = {}; invited.forEach(function (r) { inv[r.user_id] = 1; });
          var rest = fr.filter(function (r) { return !inCo[r.user_id] && !inv[r.user_id]; });
          if (!rest.length) { list.replaceChildren(el('p', { class: 'muted small', text: 'Звать из друзей некого: все уже здесь или уже позваны. Можно отправить ссылку.' })); return; }
          list.replaceChildren.apply(list, rest.map(function (r) {
            var m = el('span', { class: 'msg' });
            return el('div', { class: 'fr-row' }, [who(r), el('div', { class: 'fr-acts' }, [actBtn('Позвать', 'primary', function () {
              return rpc('company_invite', { p_user: r.user_id }).then(function () { A.toast('Приглашение отправлено'); });
            }, m, function () { refresh(); reload(); })]), m]);
          }));
        } catch (e) { var m = el('p', { class: 'msg' }); A.showError(m, e); list.replaceChildren(m); }
      }
      sheet.append(sheetHead('Пригласить участника', close),
        el('p', { class: 'muted small', text: 'Ссылку видишь только ты. По ней вступают в компанию — до ' + MAX + ' участников.' }),
        el('div', { class: 'inv-link' }, [el('code', { class: 'co-link', text: url }), iconBtn('copy', 'Скопировать ссылку', function () { copyText(text + ' ' + url, 'Скопировано'); })]),
        el('button', { type: 'button', class: 'btn primary inv-share', onclick: function () { shareOrCopy(text, url, 'Ссылка скопирована'); } }, [ico('share'), el('span', { text: 'Поделиться ссылкой' })]),
        el('h3', { class: 'md-sub', text: 'Позвать друзей' }), waiting, list);
      refresh();
    });
  }

  async function loadAnswers(box, more) {
    try {
      var r = await rpc('company_answers', { p_limit: 20, p_cursor: more ? F.coNext : null });
      var items = (more && F.coAns ? F.coAns : []).concat((r && r.items) || []);
      F.coAns = items; F.coNext = r && r.next;
      var kids = [el('h3', { class: 'md-sub', text: 'Ответы участников' })];
      if (!items.length) kids.push(el('p', { class: 'muted', text: 'Пока пусто. Здесь будут ответы участников, которые тебе видны — и для компании, и для всех.' }));
      items.forEach(function (a) {
        var p = a.profiles || {};
        var d = ''; try { d = fmtDay.format(new Date(a.day + 'T12:00:00')); } catch (e) { d = a.day; }
        kids.push(el('div', { class: 'co-ans' }, [
          el('div', { class: 'co-ans-h' }, [A.person(a.user_id, [A.avatar(p.display_name, p.color, true, p.avatar), el('b', { text: p.display_name || 'Без имени' })], { cls: 'fr-who', label: 'Профиль: ' + (p.display_name || '') }),
            el('span', { class: 'muted', text: (KIND_NAME[a.kind] || '') + ' · ' + d + (a.visibility === 'company' ? ' · для компании' : '') })]),
          a.question ? el('p', { class: 'muted co-ans-q', text: a.question }) : null,
          el('p', { class: 'co-ans-b', text: a.body })
        ].filter(Boolean)));
      });
      if (F.coNext) kids.push(el('button', { type: 'button', class: 'btn', text: 'Показать ещё', onclick: function (ev) { ev.currentTarget.disabled = true; loadAnswers(box, true); } }));
      box.replaceChildren.apply(box, kids);
    } catch (e) { var m = el('p', { class: 'msg' }); A.showError(m, e); box.replaceChildren(el('h3', { class: 'md-sub', text: 'Ответы участников' }), m); }
  }

  /* ----- экран вступления: по ссылке и по приглашению ----- */
  async function openJoin(code, after) {
    api();
    try {
      var p = await rpc('company_preview', { p_code: code });
      joinScreen(p, { code: code, after: after });
    } catch (e) {
      var m = el('p', { class: 'msg' }); A.showError(m, e);
      A.toast(m.textContent || 'Ссылка не работает');
    }
  }

  function joinScreen(p, opt) {
    api();
    var ex = A.extra() || {};
    var inOther = p.in_other != null ? p.in_other : (ex.company && ex.company.id !== p.id);
    var isMember = p.is_member || (ex.company && ex.company.id === p.id);
    var full = (p.members || 0) >= MAX;
    var ov = el('div', { class: 'kc-overlay pf-overlay md-overlay', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Вступить в компанию' });
    var sheet = el('div', { class: 'pf md-sheet co-join-sheet' });
    function close() { ov.remove(); if (!document.querySelector('.kc-overlay')) document.body.classList.remove('pf-lock'); }
    ov.addEventListener('click', function (ev) { if (ev.target === ov) close(); });
    var msg = el('p', { class: 'msg', role: 'status' });
    var acts = el('div', { class: 'kc-actions' });
    if (isMember) acts.append(el('p', { class: 'muted', text: 'Ты уже в этой компании.' }), el('button', { type: 'button', class: 'btn', text: 'Закрыть', onclick: close }));
    else if (inOther) acts.append(el('p', { class: 'msg err', text: 'Ты уже в компании' + (ex.company && ex.company.name ? ' «' + ex.company.name + '»' : '') + '. Чтобы вступить сюда, сначала выйди из неё (Друзья → Компания).' }),
      el('button', { type: 'button', class: 'btn', text: 'Закрыть', onclick: close }));
    else if (full) acts.append(el('p', { class: 'msg err', text: 'В компании уже ' + MAX + ' человек — вступить нельзя.' }), el('button', { type: 'button', class: 'btn', text: 'Закрыть', onclick: close }));
    else {
      var go = el('button', { type: 'button', class: 'btn primary', text: 'Вступить' });
      go.onclick = async function () {
        go.disabled = true; A.showMsg(msg, '', 'Вступаю…');
        try {
          if (opt.invite) await rpc('company_invite_accept', { p_company: p.id });
          else await rpc('company_join', { p_code: opt.code });
          close(); A.toast('Ты в компании «' + p.name + '»');
          await afterCompanyChange();
          F.tab = 'company'; try { localStorage.setItem('fr-tab', 'company'); } catch (e) { /* ничего */ }
          if (A.go) A.go('friends');
          if (opt.after) opt.after();
        } catch (e) { A.showError(msg, e); go.disabled = false; }
      };
      acts.append(go);
      if (opt.invite) acts.append(el('button', { type: 'button', class: 'btn', text: 'Отклонить', onclick: async function () {
        try { await rpc('company_invite_decline', { p_company: p.id }); close(); if (A.refreshExtra) await A.refreshExtra(); if (opt.after) opt.after(); } catch (e) { A.showError(msg, e); }
      } }));
      acts.append(el('button', { type: 'button', class: 'btn', text: 'Отмена', onclick: close }));
    }
    sheet.append.apply(sheet, [
      el('button', { type: 'button', class: 'pf-close kc-close', 'aria-label': 'Закрыть', text: '×', onclick: close }),
      el('p', { class: 'lbl', text: opt.invite ? 'Приглашение в компанию' + (p.inviter_name ? ' от ' + p.inviter_name : '') : 'Компания' }),
      el('h2', { class: 'md-title', text: p.name }),
      el('p', { class: 'muted', text: 'Участников: ' + (p.members || 0) + ' из ' + MAX + (p.owner_name ? ' · владелец: ' + p.owner_name : '') }),
      isMember ? null : el('div', { class: 'co-warn' }, [
        el('b', { text: 'Важно' }),
        el('p', { text: 'Тебе станут видны и прошлые ответы участников, которые они показали компании.' }),
        el('p', { text: 'Твои ответы с видимостью «Компания» увидят они. Выйти можно в любой момент — тогда такие ответы станут «Только я».' })
      ]),
      acts, msg,
      window.Moderation ? el('button', { type: 'button', class: 'link quiet co-report', text: 'Пожаловаться на компанию', onclick: function () { close(); window.Moderation.report('company', p.id, p.name); } }) : null
    ].filter(Boolean));
    ov.appendChild(sheet); document.body.appendChild(ov); document.body.classList.add('pf-lock');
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
      var opts = visOptions(cur).map(function (v) {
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

  // Маленькая строка «Видят: Все ▾»: по нажатию — выбор. onPick(value) — что делать с выбором.
  function visLine(value, onPick, label) {
    api();
    var wrap = el('div', { class: 'fr-visline' });
    var open = false;
    function draw() {
      wrap.replaceChildren(el('button', { type: 'button', class: 'link quiet fr-vis-btn', 'aria-haspopup': 'true', 'aria-expanded': String(open),
        text: (label || 'Видят') + ': ' + (VIS_NAME[value] || value) + ' ▾', onclick: function (ev) { ev.stopPropagation(); open = !open; draw(); } }));
      if (open) {
        wrap.appendChild(el('div', { class: 'fr-vis-menu', role: 'menu' }, visOptions(value).map(function (v) {
          return el('button', { type: 'button', role: 'menuitemradio', 'aria-checked': String(v[0] === value), class: 'fr-vis-item' + (v[0] === value ? ' on' : ''),
            onclick: async function (ev) {
              ev.stopPropagation();
              var old = value; value = v[0]; open = false; draw();
              try { await onPick(v[0]); } catch (e) { value = old; draw(); A.toast(e && /no_company/.test(e.message || '') ? 'Ты не в компании' : 'Не получилось поменять'); }
            } }, [el('b', { text: v[1] }), el('span', { class: 'muted', text: v[2] })]);
        })));
      }
    }
    draw();
    return wrap;
  }

  window.Friends = { view: view, profileButton: profileButton, chooseFirst: chooseFirst, visLine: visLine, visOptions: visOptions, invite: invite, inviteSheet: inviteSheet, openJoin: openJoin, openInvite: openInvite, VIS_NAME: VIS_NAME,
    showFriendsTab: function () { F.tab = 'friends'; try { localStorage.setItem('fr-tab', 'friends'); } catch (e) { /* ничего */ } } };
})();
