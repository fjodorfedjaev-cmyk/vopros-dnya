/* Друзья и компания: вкладка «Друзья» с подвкладками «Друзья» (мой номер, «Пригласить», поиск по номеру, заявки, список)
   и «Компания» (создать, вступить по ссылке или приглашению, участники, ответы для компании, «Позвать в игру», выйти;
   у владельца — переименовать, исключить, поменять ссылку, позвать друзей). Кнопка дружбы в мини-профиле,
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
  var F = { data: null, seq: 0, found: null, q: '', tab: null, co: null, coSeq: 0, coAns: null, coNext: null, showInvite: false };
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

  /* ----- приглашение на сайт: личная ссылка ----- */
  function siteBase() { return (A.siteUrl && A.siteUrl()) || (window.APP_CONFIG || {}).SITE_URL || (location.origin + location.pathname); }
  function inviteLink(code) { var b = siteBase(); return b + (b.indexOf('?') >= 0 ? '&' : '?') + 'invite=' + code; }
  async function invite() {
    api();
    var me;
    try { me = await rpc('my_invite'); F.inv = me; } catch (e) { var m = el('p'); A.showError(m, e); A.toast(m.textContent || 'Не получилось'); return; }
    var url = inviteLink(me.code);
    var text = 'Заходи в «Вопрос дня»: один вопрос в день, ответы друзей и игры. Это моё личное приглашение:';
    try {
      if (navigator.share) { await navigator.share({ title: 'Вопрос дня', text: text, url: url }); return; }
    } catch (e) { if (e && e.name === 'AbortError') return; }
    try { await navigator.clipboard.writeText(text + ' ' + url); A.toast('Приглашение скопировано'); }
    catch (e) { A.toast(url); }
  }

  // «Мои приглашения»: ссылка, награда, приглашённые и их статус.
  function invitesCard() {
    var box = el('div', { class: 'card stack inv-card' }, [el('h3', { class: 'md-sub', text: 'Мои приглашения' }), el('p', { class: 'muted', text: 'Загружаю…' })]);
    loadInvites(box);
    return box;
  }
  async function loadInvites(box) {
    var d;
    try { d = await rpc('my_invite'); F.inv = d; } catch (e) { var m = el('p', { class: 'msg' }); A.showError(m, e); box.replaceChildren(el('h3', { class: 'md-sub', text: 'Мои приглашения' }), m); return; }
    var msg = el('p', { class: 'msg', role: 'status' });
    var kids = [el('h3', { class: 'md-sub', text: 'Мои приглашения' })];
    kids.push(el('p', { class: 'muted', text: d.blocked
      ? 'Награды за приглашения тебе отключены модератором. Приглашать друзей можно, как обычно.'
      : 'За каждого приглашённого, который подтвердит почту и ответит на вопрос дня в 2 разных дня, — ' + d.reward_coins + ' монет. Ему — бесплатный пак.' }));
    kids.push(el('code', { class: 'co-link', text: inviteLink(d.code) }));
    var canChange = !d.next_change_at || new Date(d.next_change_at).getTime() <= Date.now();
    kids.push(el('div', { class: 'row co-link-acts' }, [
      el('button', { type: 'button', class: 'btn', text: 'Скопировать', onclick: function () { copyText(inviteLink(d.code), 'Ссылка скопирована'); } }),
      el('button', { type: 'button', class: 'btn', text: 'Новая ссылка', disabled: !canChange, title: canChange ? '' : 'Раз в сутки', onclick: async function (ev) {
        if (!window.confirm('Сделать новую ссылку? Старая перестанет работать (кто уже зарегистрировался — останется).')) return;
        ev.currentTarget.disabled = true;
        try { await rpc('invite_new_code'); A.toast('Новая ссылка готова'); loadInvites(box); } catch (e) { A.showError(msg, e); }
      } })
    ]));
    if (!canChange) kids.push(el('p', { class: 'muted small', text: 'Новую ссылку можно сделать раз в сутки.' }));
    if (d.pending) kids.push(el('p', { class: 'muted', text: 'Ещё ' + d.pending + ' — зарегистрировались по ссылке, ждём подтверждения почты.' }));
    var items = d.items || [];
    if (!items.length && !d.pending) kids.push(el('p', { class: 'muted', text: 'Пока никого. Нажми «Пригласить друга» и отправь ссылку.' }));
    items.forEach(function (r) {
      var st = r.deleted ? 'аккаунт удалён'
        : r.result === 'rewarded' ? 'награда выдана · +' + (r.coins || 0)
        : r.result === 'blocked' ? 'без награды (отключено модератором)'
        : r.result === 'limit' ? 'без награды (лимит)'
        : r.result ? 'без награды'
        : 'ждём ответов · ' + Math.min(r.days || 0, 2) + ' из 2 дней';
      kids.push(el('div', { class: 'fr-row' }, [who({ user_id: r.user_id, name: r.name, color: r.color, avatar: r.avatar, tag: r.tag }),
        el('span', { class: 'inv-st' + (r.result === 'rewarded' ? ' ok' : ''), text: st })]));
    });
    kids.push(msg);
    box.replaceChildren.apply(box, kids);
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
    var av = A.avatar(p.name, p.color, false, p.avatar); av.classList.add('pf-av');
    sheet.append(el('button', { type: 'button', class: 'pf-close kc-close', 'aria-label': 'Закрыть', text: '×', onclick: close }),
      el('div', { class: 'pf-head' }, [av, el('h2', { class: 'pf-name', text: p.name || 'Участник' })]),
      el('p', { class: 'muted', text: 'Приглашает тебя в друзья. У тебя уже есть аккаунт, поэтому это просто заявка в друзья.' }),
      acts, msg);
    ov.appendChild(sheet); document.body.appendChild(ov); document.body.classList.add('pf-lock');
  }

  /* ----- вкладка «Друзья»: две подвкладки ----- */
  function view() {
    api();
    var tab = getTab();
    var ex = A.extra() || {};
    var nInv = ex.company_invites || 0;
    var sw = el('div', { class: 'segment fr-tabs', role: 'group', 'aria-label': 'Друзья или компания' }, [
      el('button', { type: 'button', 'aria-pressed': String(tab === 'friends'), text: 'Друзья', onclick: function () { if (tab !== 'friends') setTab('friends'); } }),
      el('button', { type: 'button', 'aria-pressed': String(tab === 'company'), onclick: function () { if (tab !== 'company') setTab('company'); } },
        [el('span', { text: 'Компания' }), nInv && !ex.company ? el('span', { class: 'seg-badge', text: String(nInv) }) : null])
    ]);
    var box = el('section', { class: 'fr-page' }, [el('h2', { class: 'sect-title', text: 'Друзья' }), sw]);
    if (tab === 'company') box.append.apply(box, companyView());
    else box.append.apply(box, friendsView());
    return [box];
  }

  // Рейтинг по опыту: только «среди друзей» и «в компании» (общей таблицы нет). Всё считает база: xp_rating(круг, период).
  function ratingPeriod(scope) { try { return localStorage.getItem('rt-' + scope) === 'all' ? 'all' : 'week'; } catch (e) { return 'week'; } }
  function ratingCard(scope) {
    var box = el('div', { class: 'card stack rt-card' });
    var period = ratingPeriod(scope), seq = 0;
    var title = scope === 'friends' ? 'Рейтинг среди друзей' : 'Рейтинг компании';
    function row(r) {
      return el('div', { class: 'rt-row' + (r.me ? ' me' : '') }, [
        el('span', { class: 'rt-place', text: String(r.rank) }),
        A.person(r.user_id, [A.avatar(r.name, r.color, true, r.avatar), el('span', { class: 'fr-name', text: (r.name || 'Без имени') + (r.me ? ' (ты)' : '') })], { cls: 'fr-who', label: 'Профиль: ' + (r.name || '') }),
        el('span', { class: 'rt-lvl', text: 'ур. ' + r.level }),
        el('span', { class: 'rt-xp', text: Number(r.xp || 0).toLocaleString('ru-RU') })
      ]);
    }
    function draw(data, err) {
      var seg = el('div', { class: 'segment rt-seg', role: 'group', 'aria-label': 'Период' }, [['week', 'За неделю'], ['all', 'За всё время']].map(function (p) {
        return el('button', { type: 'button', 'aria-pressed': String(period === p[0]), text: p[1], onclick: function () {
          if (period === p[0]) return; period = p[0]; try { localStorage.setItem('rt-' + scope, period); } catch (e) { /* ничего */ } load();
        } });
      }));
      var kids = [el('h3', { class: 'md-sub', text: title }), seg];
      if (err) kids.push(err);
      else if (!data) kids.push(el('p', { class: 'muted', text: 'Загружаю…' }));
      else {
        var items = data.items || [];
        var mine = items.filter(function (r) { return r.me; })[0];
        var top = items.slice(0, 20);
        var list = el('div', { class: 'rt-list' }, top.map(row));
        if (mine && mine.rank > 20) list.append(el('div', { class: 'rt-gap', text: '…' }), row(mine));
        kids.push(el('div', { class: 'rt-head' }, [el('span', { text: '№' }), el('span', { text: 'Участник' }), el('span', { text: 'Уровень' }), el('span', { text: 'Опыт' })]), list);
        if (items.length <= 1) kids.push(el('p', { class: 'muted', text: scope === 'friends' ? 'Добавь друзей — и соревнуйтесь по опыту.' : 'Позови друзей в компанию — и соревнуйтесь по опыту.' }));
        kids.push(el('p', { class: 'muted small', text: period === 'week' ? 'Неделя считается с понедельника. Опыт — за ответы, игры Соло, карточки и Лавку.' : 'Опыт за всё время. Опыт не тратится — только растёт.' }));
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
  function ratingNoCompany() {
    return el('div', { class: 'card fr-soon' }, [el('h3', { class: 'md-sub', text: 'Рейтинг компании' }), el('span', { class: 'muted', text: 'Появится, когда будешь в компании' })]);
  }

  function friendsView() {
    var ex = A.extra();
    var mine = el('div', { class: 'card fr-me' }, [
      el('div', { class: 'fr-me-l' }, [el('span', { class: 'lbl', text: 'Мой номер' }), el('b', { class: 'fr-tag' }, [el('span', { text: A.profileName() || 'Без имени' }), el('span', { class: 'fr-tag-n', text: ex.tag ? '#' + ex.tag : '…' })])]),
      el('button', { type: 'button', class: 'btn', text: 'Скопировать', onclick: function () { copyText(tagOf(A.profileName(), ex.tag), 'Номер скопирован'); } })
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
    // Приглашение в компанию приходит сюда же — заметной строкой.
    var coNote = ex.company_invites && !ex.company ? el('button', { type: 'button', class: 'card fr-co-note', onclick: function () { setTab('company'); } },
      [el('b', { text: 'Тебя зовут в компанию' }), el('span', { class: 'muted', text: 'Посмотреть приглашение →' })]) : null;
    function reload() { fill(lists); }
    fill(lists);
    return [coNote, mine, inv, search, lists, invitesCard(), ratingCard('friends')].filter(Boolean);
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

  function actBtn(text, cls, fn, msg, after) {
    return el('button', { type: 'button', class: 'btn' + (cls ? ' ' + cls : ''), text: text, onclick: async function (ev) {
      var b = ev.currentTarget; b.disabled = true;
      try { await fn(); if (after) after(); } catch (e) { if (e) A.showError(msg, e); b.disabled = false; }
    } });
  }
  function who(r, extra) {
    return A.person(r.user_id, [A.avatar(r.name, r.color, true, r.avatar), el('span', { class: 'fr-name' },
      [el('b', { text: r.name || 'Без имени' }), r.tag ? el('span', { class: 'muted', text: ' #' + r.tag }) : null].concat(extra || []))],
      { cls: 'fr-who', label: 'Профиль: ' + (r.name || '') });
  }

  // Строка человека с кнопками по состоянию дружбы.
  function personRow(r, state, after) {
    var msg = el('span', { class: 'msg' });
    var acts = el('div', { class: 'fr-acts' });
    function act(text, cls, fn) { return actBtn(text, cls, fn, msg, after); }
    if (state === 'incoming') acts.append(act('Принять', 'primary', function () { return rpc('friend_accept', { p_user: r.user_id }); }), act('Отклонить', '', function () { return rpc('friend_decline', { p_user: r.user_id }); }));
    else if (state === 'sent') acts.append(el('span', { class: 'muted fr-state', text: 'Заявка отправлена' }), act('Отменить', '', function () { return rpc('friend_cancel', { p_user: r.user_id }); }));
    else if (state === 'friends') acts.append(act('Удалить', 'quiet-btn', function () { if (!window.confirm('Удалить ' + (r.name || '') + ' из друзей? Человек об этом не узнает.')) return Promise.reject(null); return rpc('friend_remove', { p_user: r.user_id }); }));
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

  function noCompany(invites, reload) {
    var kids = [];
    if (invites.length) {
      kids.push(el('div', { class: 'card stack fr-sect' }, [el('h3', { class: 'md-sub', text: 'Тебя зовут в компанию · ' + invites.length })].concat(invites.map(function (inv) {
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
      }))));
    }
    // Создать
    var name = el('input', { type: 'text', id: 'co-name', maxlength: 40, autocomplete: 'off', placeholder: 'Например: Соседи по даче' });
    var cmsg = el('p', { class: 'msg', role: 'status' });
    var cbtn = el('button', { type: 'submit', class: 'btn primary', text: 'Создать компанию' });
    kids.push(el('form', { class: 'card stack co-create', onsubmit: async function (ev) {
      ev.preventDefault();
      var v = name.value.trim().replace(/\s+/g, ' ');
      if (v.length < 2 || v.length > 40) { A.showMsg(cmsg, 'err', 'Название — от 2 до 40 символов.'); return; }
      cbtn.disabled = true; A.showMsg(cmsg, '', 'Создаю…');
      try { await rpc('company_create', { p_name: v }); A.toast('Компания создана'); await afterCompanyChange(); reload(); }
      catch (e) { A.showError(cmsg, e); cbtn.disabled = false; }
    } }, [
      el('h3', { class: 'md-sub', text: 'Создать компанию' }),
      el('p', { class: 'muted', text: 'Компания — закрытая группа до ' + MAX + ' человек. Ответы с видимостью «Компания» видят только её участники. Можно быть только в одной компании.' }),
      el('label', { class: 'lbl', for: 'co-name', text: 'Название' }), name, cbtn, cmsg
    ]));
    // Вступить по ссылке
    var link = el('input', { type: 'text', id: 'co-link', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', placeholder: 'Ссылка от владельца компании' });
    var jmsg = el('p', { class: 'msg', role: 'status' });
    kids.push(el('form', { class: 'card stack co-join', onsubmit: function (ev) {
      ev.preventDefault();
      var m = link.value.trim().match(/([0-9a-f]{16})\s*$/i);
      if (!m) { A.showMsg(jmsg, 'err', 'Вставь ссылку целиком — её даёт владелец компании.'); return; }
      A.showMsg(jmsg, '', '');
      openJoin(m[1].toLowerCase(), reload);
    } }, [
      el('h3', { class: 'md-sub', text: 'Вступить по ссылке' }),
      el('p', { class: 'muted', text: 'Ссылку даёт владелец компании. Ещё он может позвать тебя из списка друзей — приглашение появится здесь.' }),
      el('div', { class: 'row fr-search-row' }, [link, el('button', { type: 'submit', class: 'btn', text: 'Открыть' })]), jmsg
    ]));
    kids.push(ratingNoCompany());
    return kids;
  }

  function companyCard(co, reload) {
    var me = A.me();
    var kids = [];
    var msg = el('p', { class: 'msg', role: 'status' });
    // Шапка: название, сколько, владелец
    var titleBox = el('div', { class: 'co-title' }, [el('h3', { class: 'co-name', text: co.name }), el('span', { class: 'muted', text: co.size + ' из ' + MAX + (co.is_owner ? ' · ты владелец' : '') })]);
    var head = el('div', { class: 'card stack co-head' }, [titleBox]);
    if (co.is_owner) {
      var rn = el('input', { type: 'text', maxlength: 40, 'aria-label': 'Новое название' }); rn.value = co.name;
      var rbox = el('form', { class: 'row fr-search-row co-rename', hidden: true, onsubmit: async function (ev) {
        ev.preventDefault();
        try { await rpc('company_rename', { p_name: rn.value.trim() }); A.toast('Переименовано'); await afterCompanyChange(); reload(); } catch (e) { A.showError(msg, e); }
      } }, [rn, el('button', { type: 'submit', class: 'btn', text: 'Сохранить' })]);
      var linkText = el('code', { class: 'co-link', text: companyLink(co.join_code) });
      head.append(
        el('div', { class: 'row co-owner-acts' }, [el('button', { type: 'button', class: 'link quiet', text: 'Переименовать', onclick: function () { rbox.hidden = !rbox.hidden; if (!rbox.hidden) rn.focus(); } })]),
        rbox,
        el('span', { class: 'lbl', text: 'Ссылка для вступления (видишь только ты)' }), linkText,
        el('div', { class: 'row co-link-acts' }, [
          el('button', { type: 'button', class: 'btn primary', text: 'Скопировать ссылку', onclick: function () {
            copyText('Вступай в мою компанию «' + co.name + '» в «Вопросе дня»: ' + companyLink(co.join_code), 'Ссылка скопирована');
          } }),
          el('button', { type: 'button', class: 'btn', text: 'Поменять ссылку', onclick: async function (ev) {
            if (!window.confirm('Сделать новую ссылку? Старая перестанет работать.')) return;
            ev.currentTarget.disabled = true;
            try { await rpc('company_new_link'); A.toast('Новая ссылка готова, старая не работает'); reload(); } catch (e) { A.showError(msg, e); ev.currentTarget.disabled = false; }
          } })
        ]));
    }
    head.append(msg);
    kids.push(head);

    // Участники
    var rows = (co.members || []).map(function (m) {
      var rmsg = el('span', { class: 'msg' });
      var acts = el('div', { class: 'fr-acts' });
      if (m.user_id !== me) {
        acts.append(el('button', { type: 'button', class: 'btn', text: 'Дуэль', title: 'Вызвать на дуэль в Секторе', onclick: function () { duelWith(m.user_id); } }));
        if (co.is_owner) acts.append(actBtn('Исключить', 'quiet-btn', function () {
          if (!window.confirm('Исключить ' + (m.name || '') + ' из компании? Ответы этого человека с видимостью «Компания» станут «Только я».')) return Promise.reject(null);
          return rpc('company_kick', { p_user: m.user_id });
        }, rmsg, function () { afterCompanyChange(); reload(); }));
      }
      return el('div', { class: 'fr-row' }, [who(m, [m.is_owner ? el('span', { class: 'co-owner', text: 'владелец' }) : null, m.user_id === me ? el('span', { class: 'muted', text: ' · это ты' }) : null]), acts, rmsg]);
    });
    kids.push(section('Участники · ' + co.size, rows));

    // Владелец зовёт друзей
    if (co.is_owner) kids.push(inviteFriendsCard(co, reload));

    // Позвать в игру
    kids.push(el('div', { class: 'card stack co-play' }, [
      el('h3', { class: 'md-sub', text: 'Позвать в игру' }),
      el('p', { class: 'muted', text: 'Дуэль в Секторе — кнопка «Дуэль» у участника. Карточные игры — открой комнату, участники увидят её в списке комнат.' }),
      el('div', { class: 'row co-play-acts' }, [
        el('button', { type: 'button', class: 'btn', text: 'Дурак', onclick: function () { A.openGame('durak'); } }),
        el('button', { type: 'button', class: 'btn', text: 'Покер', onclick: function () { A.openGame('poker'); } }),
        el('button', { type: 'button', class: 'btn', text: 'Верю — не верю', onclick: function () { A.openGame('bluff'); } })
      ])
    ]));

    kids.push(ratingCard('company'));

    // Ответы участников, видимые мне
    var ansBox = el('div', { class: 'card stack co-answers' }, [el('h3', { class: 'md-sub', text: 'Ответы участников' }), el('p', { class: 'muted', text: 'Загружаю…' })]);
    kids.push(ansBox);
    loadAnswers(ansBox, false);

    // Выйти, пожаловаться
    var lmsg = el('p', { class: 'msg' });
    kids.push(el('div', { class: 'card stack co-leave' }, [
      el('button', { type: 'button', class: 'btn danger', text: 'Выйти из компании', onclick: async function (ev) {
        var text = 'Выйти из компании «' + co.name + '»? Твои ответы с видимостью «Компания» станут «Только я».' +
          (co.is_owner && co.size > 1 ? ' Владельцем станет следующий участник по времени вступления.' : '') +
          (co.size <= 1 ? ' Ты последний — компания удалится.' : '');
        if (!window.confirm(text)) return;
        ev.currentTarget.disabled = true;
        try { await rpc('company_leave'); A.toast('Ты вышел из компании'); await afterCompanyChange(); reload(); } catch (e) { A.showError(lmsg, e); ev.currentTarget.disabled = false; }
      } }),
      window.Moderation ? el('button', { type: 'button', class: 'link quiet', text: 'Пожаловаться на компанию', onclick: function () { window.Moderation.report('company', co.id, co.name); } }) : null,
      lmsg
    ].filter(Boolean)));
    return kids;
  }

  function inviteFriendsCard(co, reload) {
    var box = el('div', { class: 'card stack co-invite' });
    var list = el('div', { class: 'fr-list' });
    var open = F.showInvite;
    var tgl = el('button', { type: 'button', class: 'btn', text: open ? 'Скрыть' : 'Позвать друзей', onclick: function () { F.showInvite = !F.showInvite; reload(); } });
    box.append(el('div', { class: 'row co-inv-head' }, [el('h3', { class: 'md-sub', text: 'Позвать друзей' }), tgl]));
    var invited = co.invited || [];
    if (invited.length) {
      box.append(el('p', { class: 'lbl', text: 'Ждём ответа · ' + invited.length }));
      invited.forEach(function (r) {
        var m = el('span', { class: 'msg' });
        box.append(el('div', { class: 'fr-row' }, [who(r), el('div', { class: 'fr-acts' }, [actBtn('Отменить', '', function () { return rpc('company_invite_cancel', { p_user: r.user_id }); }, m, reload)]), m]));
      });
    }
    if (open) {
      list.append(el('p', { class: 'muted', text: 'Загружаю друзей…' }));
      box.append(list);
      rpc('my_friends').then(function (fr) {
        var inCo = {}; (co.members || []).forEach(function (m) { inCo[m.user_id] = 1; });
        var inv = {}; invited.forEach(function (r) { inv[r.user_id] = 1; });
        var rest = (fr || []).filter(function (r) { return !inCo[r.user_id] && !inv[r.user_id]; });
        if (!rest.length) { list.replaceChildren(el('p', { class: 'muted', text: 'Звать некого: все друзья уже здесь или уже позваны. Можно отправить ссылку.' })); return; }
        list.replaceChildren.apply(list, rest.map(function (r) {
          var m = el('span', { class: 'msg' });
          return el('div', { class: 'fr-row' }, [who(r), el('div', { class: 'fr-acts' }, [actBtn('Позвать', 'primary', function () {
            return rpc('company_invite', { p_user: r.user_id }).then(function () { A.toast('Приглашение отправлено'); });
          }, m, reload)]), m]);
        }));
      }).catch(function (e) { var m = el('p', { class: 'msg' }); A.showError(m, e); list.replaceChildren(m); });
    }
    return box;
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

  function duelWith(uid) {
    if (window.Duels && window.Duels.prefill) window.Duels.prefill(uid);
    A.openGame('sector');
    setTimeout(function () { var s = document.getElementById('duel-sect'); if (s) s.scrollIntoView({ block: 'start', behavior: 'smooth' }); }, 400);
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

  window.Friends = { view: view, profileButton: profileButton, chooseFirst: chooseFirst, visLine: visLine, invite: invite, openJoin: openJoin, openInvite: openInvite, VIS_NAME: VIS_NAME };
})();
