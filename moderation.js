/* Жалобы, блокировки, предупреждения и страница модератора.
   Все правила проверяет база (supabase/moderation/01_moderation.sql): здесь только окна и кнопки.
   Связь с сайтом — window.AppAPI (el, sb, toast, avatar, showMsg, showError, me, go, rerender, reloadDay, mod). */
(function () {
  'use strict';
  var A = null;
  var REASONS = [['spam', 'Спам'], ['abuse', 'Оскорбления или травля'], ['nsfw', 'Неприличное'], ['personal', 'Личные данные'], ['other', 'Другое']];
  var REASON = {}; REASONS.forEach(function (r) { REASON[r[0]] = r[1]; });
  var KIND = { answer: 'Ответ', comment: 'Комментарий', profile: 'Профиль', company: 'Компания', avatar: 'Аватарка' };
  var ACTION = { avatar_remove: 'Аватарка убрана', dismiss: 'Отклонено', hide: 'Скрыто', unhide: 'Возвращено', warn: 'Предупреждение', restrict: 'Ограничен', unrestrict: 'Ограничение снято', company_rename: 'Компания переименована', company_dissolve: 'Компания распущена', invite_block: 'Награды за приглашения отключены', invite_unblock: 'Награды за приглашения включены' };
  var WARN_DEFAULT = 'Твой ответ или комментарий нарушает правила. Пожалуйста, будь аккуратнее.';
  var fmtTime = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

  function api() { A = window.AppAPI; return A; }
  function el() { return A.el.apply(null, arguments); }
  function when(iso) { try { return fmtTime.format(new Date(iso)); } catch (e) { return ''; } }
  async function rpc(name, args) {
    var r = await A.sb().rpc(name, args || {});
    if (r.error) throw r.error;
    return r.data;
  }

  // Окно поверх страницы. canClose: false — закрыть можно только своей кнопкой (предупреждение).
  function overlay(label, build, canClose) {
    var ov = el('div', { class: 'kc-overlay pf-overlay md-overlay', role: 'dialog', 'aria-modal': 'true', 'aria-label': label });
    var sheet = el('div', { class: 'pf md-sheet' });
    function onKey(ev) { if (ev.key === 'Escape' && canClose !== false) { ev.stopPropagation(); close(); } }
    function close() {
      document.removeEventListener('keydown', onKey, true);
      ov.remove();
      if (!document.querySelector('.kc-overlay')) document.body.classList.remove('pf-lock');
    }
    document.addEventListener('keydown', onKey, true);
    if (canClose !== false) ov.addEventListener('click', function (ev) { if (ev.target === ov) close(); });
    ov.appendChild(sheet);
    document.body.appendChild(ov);
    document.body.classList.add('pf-lock');
    build(sheet, close);
    return close;
  }
  function xBtn(close) { return el('button', { type: 'button', class: 'pf-close kc-close', 'aria-label': 'Закрыть', text: '×', onclick: close }); }

  /* ----- Жалоба ----- */
  // opts.avatar — у человека своя картинка: в жалобе на человека сначала выбор «Поведение или профиль» / «Аватарка»
  // (жалоба на аватарку — вид 'avatar', как раньше); opts.pick — что выбрано сразу ('avatar' — из окна с картинкой крупно).
  function report(kind, id, name, opts) {
    api();
    opts = opts || {};
    overlay('Пожаловаться', function (sheet, close) {
      var reason = null;
      var what = kind === 'profile' && opts.avatar && opts.pick === 'avatar' ? 'avatar' : kind;
      var pickWhat = kind === 'profile' && opts.avatar ? el('div', { class: 'segment md-what', role: 'radiogroup', 'aria-label': 'На что жалоба' }, [['profile', 'Поведение или профиль'], ['avatar', 'Аватарка']].map(function (x) {
        return el('button', { type: 'button', role: 'radio', 'aria-pressed': String(what === x[0]), 'aria-checked': String(what === x[0]), text: x[1], onclick: function (ev) {
          what = x[0];
          Array.prototype.forEach.call(ev.currentTarget.parentNode.children, function (b) { var on = b === ev.currentTarget; b.setAttribute('aria-pressed', String(on)); b.setAttribute('aria-checked', String(on)); });
        } });
      })) : null;
      var msg = el('p', { class: 'msg', role: 'status' });
      var note = el('textarea', { id: 'rep-note', class: 'md-note', maxlength: 300, rows: 3, placeholder: 'Пояснение — необязательно' });
      var send = el('button', { type: 'button', class: 'btn primary', text: 'Отправить', disabled: true });
      var choices = REASONS.map(function (r) {
        var inp = el('input', { type: 'radio', name: 'rep-reason', value: r[0] });
        inp.addEventListener('change', function () { reason = r[0]; send.disabled = false; });
        return el('label', { class: 'check-row md-reason' }, [inp, el('span', { text: r[1] })]);
      });
      send.onclick = async function () {
        if (!reason) return;
        send.disabled = true;
        A.showMsg(msg, '', 'Отправляю…');
        try {
          await rpc('report_content', { p_kind: what, p_target: String(id), p_reason: reason, p_note: note.value.trim() || null });
          sheet.replaceChildren(xBtn(close),
            el('h2', { class: 'md-title', text: 'Спасибо, мы посмотрим' }),
            el('p', { class: 'muted', text: 'Тот, на кого ты пожаловался, не узнает, что это ты.' }),
            el('div', { class: 'kc-actions' }, [el('button', { type: 'button', class: 'btn primary', text: 'Закрыть', onclick: close })]));
        } catch (e) {
          A.showError(msg, e);
          send.disabled = false;
        }
      };
      sheet.replaceChildren.apply(sheet, [xBtn(close),
        el('h2', { class: 'md-title', text: 'Пожаловаться' }),
        el('p', { class: 'muted', text: (pickWhat ? 'Человек' : (KIND[kind] || '')) + (name ? ' · ' + name : '') }),
        pickWhat ? el('span', { class: 'lbl', text: 'На что жалоба' }) : null, pickWhat,
        el('div', { class: 'md-reasons', role: 'radiogroup', 'aria-label': 'Причина' }, choices),
        el('label', { class: 'lbl', for: 'rep-note', text: 'Пояснение (до 300 символов)' }), note,
        el('div', { class: 'kc-actions' }, [send, el('button', { type: 'button', class: 'btn', text: 'Отмена', onclick: close })]),
        msg].filter(Boolean));
    });
  }

  /* ----- Блокировка ----- */
  function block(uid, name, after) {
    api();
    overlay('Заблокировать', function (sheet, close) {
      var msg = el('p', { class: 'msg', role: 'status' });
      var go = el('button', { type: 'button', class: 'btn danger', text: 'Заблокировать' });
      go.onclick = async function () {
        go.disabled = true;
        try {
          await rpc('block_user', { p_user: uid });
          close();
          if (after) after();
          A.toast('Заблокировано');
          A.reloadDay();
        } catch (e) { A.showError(msg, e); go.disabled = false; }
      };
      sheet.replaceChildren(xBtn(close),
        el('h2', { class: 'md-title', text: 'Заблокировать ' + (name || 'участника') + '?' }),
        el('p', { text: 'Вы перестанете видеть ответы, комментарии и реакции друг друга и не сможете звать друг друга в игры. Уведомления об этом не будет.' }),
        el('p', { class: 'muted', text: 'Разблокировать можно в Профиле → «Блокировки».' }),
        el('div', { class: 'kc-actions' }, [go, el('button', { type: 'button', class: 'btn', text: 'Отмена', onclick: close })]),
        msg);
    });
  }

  // Профиль → «Блокировки»
  function blocksCard() {
    api();
    var list = el('div', { class: 'md-blocks' }, [el('p', { class: 'muted', text: 'Загружаю…' })]);
    var card = el('div', { class: 'card stack md-blocks-card' }, [el('h3', { class: 'md-sub', text: 'Блокировки' }), list]);
    (async function load() {
      try {
        var rows = (await rpc('my_blocks')) || [];
        if (!rows.length) { list.replaceChildren(el('p', { class: 'muted', text: 'Ты никого не блокировал.' })); return; }
        list.replaceChildren.apply(list, rows.map(function (b) {
          var msg = el('span', { class: 'msg' });
          var un = el('button', { type: 'button', class: 'btn', text: 'Разблокировать' });
          un.onclick = async function () {
            un.disabled = true;
            try { await rpc('unblock_user', { p_user: b.user_id }); A.toast('Разблокировано'); A.reloadDay(); load(); }
            catch (e) { A.showError(msg, e); un.disabled = false; }
          };
          return el('div', { class: 'md-block-row' }, [A.avatar(b.name, b.color, true, b.avatar), el('span', { class: 'md-block-name', text: b.name || 'Без имени' }), un, msg]);
        }));
      } catch (e) { list.replaceChildren(el('p', { class: 'msg err', text: 'Не загрузилось. Обнови страницу.' })); }
    })();
    return card;
  }

  /* ----- Предупреждения: при входе, по одному, кнопка «Понятно» ----- */
  var warnBusy = false;
  async function checkWarnings() {
    api();
    if (warnBusy) return;
    warnBusy = true;
    try {
      var list = (await rpc('my_warnings')) || [];
      for (var i = 0; i < list.length; i++) await showWarning(list[i]);
    } catch (e) { /* тихо: покажем в следующий раз */ }
    warnBusy = false;
  }
  function showWarning(w) {
    return new Promise(function (done) {
      overlay('Сообщение от модератора', function (sheet, close) {
        var ok = el('button', { type: 'button', class: 'btn primary', text: 'Понятно' });
        ok.onclick = async function () {
          ok.disabled = true;
          try { await rpc('warning_seen', { p_id: w.id }); } catch (e) { /* покажем ещё раз при следующем входе */ }
          close(); done();
        };
        sheet.replaceChildren(
          el('h2', { class: 'md-title', text: 'Сообщение от модератора' }),
          el('p', { class: 'md-warn-text', text: w.message }),
          el('p', { class: 'muted', text: when(w.created_at) }),
          el('div', { class: 'kc-actions' }, [ok]));
        setTimeout(function () { ok.focus(); }, 0);
      }, false);
    });
  }

  /* ----- Разделы модератора (с 02.12.2026 — внутри страницы «Админ» в Профиле, app.js viewAdmin) ----- */
  // section('reports') — «Жалобы» с переключателем «Открытые / Решённые»; section('log') — «Журнал решений» и под ним
  // «Ограничения»; section('invites') — «Приглашения». Права проверяет база (is_moderator в каждой функции).
  var M = { tab: 'open', data: null, err: null, seq: 0 };
  var TABS = [['open', 'Жалобы'], ['closed', 'Решённые'], ['restricted', 'Ограничения'], ['invites', 'Приглашения'], ['log', 'Журнал']];

  function section(which) {
    api();
    var box = el('div', { class: 'md-page' });
    if (which === 'reports') {
      if (M.tab !== 'open' && M.tab !== 'closed') M.tab = 'open';
      var body = el('div', { class: 'md-body' });
      var seg = el('div', { class: 'segment md-tabs md-sub', role: 'group', 'aria-label': 'Какие жалобы' }, [['open', 'Открытые'], ['closed', 'Решённые']].map(function (t) {
        return el('button', { type: 'button', text: t[1], 'aria-pressed': String(M.tab === t[0]), onclick: function (ev) {
          M.tab = t[0];
          Array.prototype.forEach.call(ev.currentTarget.parentNode.children, function (b) { b.setAttribute('aria-pressed', String(b === ev.currentTarget)); });
          fill(body, t[0]);
        } });
      }));
      box.append(seg, body);
      fill(body, M.tab);
    } else if (which === 'log') {
      var logBody = el('div', { class: 'md-body' }), resBody = el('div', { class: 'md-body' });
      box.append(logBody, el('h3', { class: 'md-sub-h', text: 'Ограничения' }), resBody);
      fill(logBody, 'log');
      fill(resBody, 'restricted');
    } else {
      var invBody = el('div', { class: 'md-body' });
      box.append(invBody);
      fill(invBody, 'invites');
    }
    return box;
  }

  function view() {
    api();
    var box = el('section', { class: 'md-page' });
    var me = A.mod();
    if (!me.moderator) {
      box.appendChild(el('p', { class: 'empty', text: 'Эта страница только для модератора.' }));
      return [box];
    }
    var tabs = el('div', { class: 'segment md-tabs', role: 'group', 'aria-label': 'Разделы модерации' }, TABS.map(function (t) {
      return el('button', { type: 'button', text: t[1], 'aria-pressed': String(M.tab === t[0]), onclick: function () { M.tab = t[0]; M.data = null; A.rerender(); } });
    }));
    var body = el('div', { class: 'md-body' });
    box.append(el('h2', { class: 'sect-title', text: 'Модерация' }), tabs, body);
    fill(body);
    return [box];
  }

  // у каждого блока свой счётчик запросов (body._seq): несколько блоков на одной странице не мешают друг другу
  async function fill(body, tabArg) {
    var tab = tabArg || M.tab, seq = body._seq = (body._seq || 0) + 1;
    body.replaceChildren(el('p', { class: 'muted', text: 'Загружаю…' }));
    if (tab === 'invites') { fillInvites(body, seq); return; }
    try {
      var data = tab === 'open' || tab === 'closed' ? await rpc('mod_reports', { p_status: tab })
        : tab === 'restricted' ? await rpc('mod_restricted') : await rpc('mod_log', { p_limit: 200 });
      if (seq !== body._seq) return;
      data = data || [];
      if (!data.length) {
        body.replaceChildren(el('p', { class: 'empty', text: tab === 'open' ? 'Новых жалоб нет.' : tab === 'restricted' ? 'Ограниченных нет.' : 'Пока пусто.' }));
        return;
      }
      var reload = function () { fill(body, tab); };
      body.replaceChildren.apply(body, data.map(function (x) {
        return tab === 'restricted' ? restrictedRow(x, reload) : tab === 'log' ? logRow(x) : reportCard(x, tab, reload);
      }));
    } catch (e) {
      if (seq !== body._seq) return;
      var m = el('p', { class: 'msg' }); A.showError(m, e); body.replaceChildren(m);
    }
  }

  function textBlock(label, txt, extra) {
    return el('div', { class: 'md-text' + (extra ? ' ' + extra : '') }, [el('span', { class: 'lbl', text: label }), el('p', { text: txt })]);
  }

  // Жалоба на аватарку: та картинка, на которую жаловались (модератору хранилище даёт ссылку), и что сейчас
  function avBlock(r, cur) {
    var pic = el('div', { class: 'md-pic' }, [el('span', { class: 'muted', text: 'Загружаю картинку…' })]);
    if (A.avUrl) A.avUrl(r.target_id).then(function (u) {
      pic.replaceChildren(u ? el('img', { src: u, alt: 'Аватарка из жалобы' }) : el('span', { class: 'muted', text: 'Картинки уже нет (стёрта).' }));
    }, function () { pic.replaceChildren(el('span', { class: 'muted', text: 'Картинка не загрузилась.' })); });
    var now = !cur ? '' : cur.same ? 'Сейчас стоит эта картинка.' : cur.has_custom ? 'Сейчас стоит другая картинка.' : 'Сейчас — стандартная аватарка.';
    return el('div', { class: 'md-text' }, [el('span', { class: 'lbl', text: 'Картинка на момент жалобы' }), pic,
      now ? el('p', { class: 'muted', text: now + (cur && cur.ban_until ? ' Загрузка запрещена до ' + when(cur.ban_until) + '.' : '') }) : null]);
  }

  function reportCard(r, tab, reload) {
    var me = A.me();
    var snap = r.snapshot || {}, cur = r.current || null;
    var isCo = r.target_kind === 'company', isAv = r.target_kind === 'avatar';
    var coText = function (x) { return (x.name || '') + (x.members != null ? ' · участников: ' + x.members : '') + (x.owner_name ? ' · владелец: ' + x.owner_name : ''); };
    var snapText = isCo ? coText(snap) : r.target_kind === 'profile' ? ((snap.avatar ? snap.avatar + ' ' : '') + (snap.name || '')) : (snap.body || '');
    if (isCo && cur && cur.exists === false) cur = null;
    var curText = !cur ? null : isCo ? coText(cur) : r.target_kind === 'profile' ? ((cur.avatar ? cur.avatar + ' ' : '') + (cur.name || '')) : cur.body;
    var kids = [
      el('div', { class: 'md-head' }, [
        el('span', { class: 'md-kind', text: KIND[r.target_kind] || r.target_kind }),
        el('span', { class: 'md-reason-tag', text: REASON[r.reason] || r.reason }),
        el('span', { class: 'muted md-when', text: when(r.created_at) })
      ]),
      el('p', { class: 'md-who' }, [
        el('span', { class: 'muted', text: isCo ? 'Владелец: ' : 'На кого: ' }), el('b', { text: r.target_name || 'нет' }),
        r.target_deleted ? el('span', { class: 'md-flag', text: 'удалён' }) : null,
        r.target_restricted ? el('span', { class: 'md-flag', text: 'ограничен' }) : null
      ]),
      el('p', { class: 'md-who' }, [el('span', { class: 'muted', text: 'Пожаловался: ' }), el('span', { text: r.reporter_name || '—' })]),
      r.note ? textBlock('Пояснение', r.note) : null,
      isAv ? avBlock(r, cur) : textBlock(isCo ? 'Компания на момент жалобы' : r.target_kind === 'profile' ? 'Профиль на момент жалобы' : 'Текст на момент жалобы', snapText || '—'),
      !isAv && cur && curText !== snapText ? textBlock('Сейчас', curText || '—') : null,
      !isAv && !cur && r.target_kind !== 'profile' ? el('p', { class: 'muted', text: isCo ? 'Сейчас: компании больше нет.' : 'Сейчас: удалено автором.' }) : null,
      cur && cur.hidden ? el('p', { class: 'md-flag-line', text: cur.hidden_reason === 'restricted' ? 'Скрыт: автор ограничен' : 'Скрыт модератором' }) : null,
      r.reports_on_target > 1 ? el('p', { class: 'muted', text: 'Жалоб на это всего: ' + r.reports_on_target }) : null
    ];
    var msg = el('p', { class: 'msg', role: 'status' });
    if (tab === 'open') {
      var note = el('input', { type: 'text', class: 'md-dnote', maxlength: 500, placeholder: 'Примечание к решению (для журнала)' });
      var warnBox = el('div', { class: 'md-warnbox', hidden: true });
      var warnText = el('textarea', { rows: 3, maxlength: 500 });
      warnText.value = isCo ? 'Название или поведение твоей компании нарушает правила. Пожалуйста, будь аккуратнее.'
        : isAv ? 'Твоя аватарка нарушает правила. Пожалуйста, выбери другую картинку.' : WARN_DEFAULT;
      async function decide(action, message) {
        Array.prototype.forEach.call(card.querySelectorAll('button'), function (b) { b.disabled = true; });
        try {
          await rpc('mod_decide', { p_report: r.id, p_action: action, p_note: note.value.trim() || null, p_message: message || null });
          A.toast(ACTION[action] || 'Готово');
          reload();
        } catch (e) {
          A.showError(msg, e);
          Array.prototype.forEach.call(card.querySelectorAll('button'), function (b) { b.disabled = false; });
        }
      }
      warnBox.append(el('span', { class: 'lbl', text: 'Сообщение человеку (увидит при входе)' }), warnText,
        el('div', { class: 'row' }, [el('button', { type: 'button', class: 'btn primary', text: 'Отправить предупреждение', onclick: function () { decide('warn', warnText.value.trim()); } })]));
      var self = r.target_user && r.target_user === me;
      var gone = r.target_deleted || !r.target_user;
      kids.push(note, el('div', { class: 'md-actions' }, [
        el('button', { type: 'button', class: 'btn', text: 'Отклонить', onclick: function () { decide('dismiss'); } }),
        !isCo && !isAv && r.target_kind !== 'profile' && cur && !cur.hidden ? el('button', { type: 'button', class: 'btn', text: 'Скрыть', onclick: function () { decide('hide'); } }) : null,
        isAv && !self ? el('button', { type: 'button', class: 'btn danger', text: 'Убрать аватарку', title: 'Вернётся стандартная, 7 дней без своей картинки', onclick: function () {
          if (window.confirm('Убрать аватарку? У человека будет стандартная, новую картинку 7 дней загрузить нельзя.')) decide('avatar_remove');
        } }) : null,
        isCo && cur ? el('button', { type: 'button', class: 'btn', text: 'Переименовать', title: 'Название станет «Компания №…»', onclick: function () { decide('company_rename'); } }) : null,
        isCo && cur ? el('button', { type: 'button', class: 'btn danger', text: 'Распустить', onclick: function () {
          if (window.confirm('Распустить компанию «' + (cur.name || '') + '»? Все выйдут, их ответы «Компания» станут «Только я».')) decide('company_dissolve');
        } }) : null,
        self || gone ? null : el('button', { type: 'button', class: 'btn', text: 'Предупредить', onclick: function () { warnBox.hidden = !warnBox.hidden; } }),
        self || gone || r.target_restricted ? null : el('button', { type: 'button', class: 'btn danger', text: 'Ограничить аккаунт', onclick: function () { decide('restrict'); } })
      ]), warnBox);
      if (self) kids.push(el('p', { class: 'muted', text: 'Это жалоба на тебя: предупредить и ограничить себя нельзя.' }));
    } else {
      var d = r.decision || {};
      kids.push(el('p', { class: 'md-decision' }, [
        el('b', { text: r.status === 'dismissed' ? 'Отклонено' : (ACTION[d.action] || 'Решено') }),
        el('span', { class: 'muted', text: ' · ' + (r.resolved_by_name || '') + ' · ' + when(r.resolved_at) }),
        d.note ? el('span', { text: ' · ' + d.note }) : null
      ]));
      if (cur && cur.hidden && r.target_kind !== 'profile' && !isCo) {
        kids.push(el('div', { class: 'md-actions' }, [el('button', { type: 'button', class: 'btn', text: 'Вернуть (показать всем)', onclick: async function (ev) {
          ev.currentTarget.disabled = true;
          try { await rpc('mod_unhide', { p_kind: r.target_kind, p_id: r.target_id, p_note: null }); A.toast('Возвращено'); reload(); }
          catch (e) { A.showError(msg, e); ev.currentTarget.disabled = false; }
        } })]));
      }
    }
    kids.push(msg);
    var card = el('article', { class: 'card stack md-card' }, kids.filter(Boolean));
    return card;
  }

  // «Приглашения»: кто кого пригласил, когда, статус; отключить / вернуть награды человеку (решение — в журнал).
  async function fillInvites(body, seq) {
    try {
      var d = await rpc('mod_invites', { p_limit: 300 });
      if (seq !== body._seq) return;
      var reload = function () { fillInvites(body, body._seq = (body._seq || 0) + 1); };
      var msg = el('p', { class: 'msg', role: 'status' });
      var kids = [el('p', { class: 'muted', text: 'Награда: ' + d.reward_coins + ' монет пригласившему, паков новичку: ' + d.newbie_packs +
        ' · лимит: ' + (d.limit == null ? 'нет' : d.limit) + ' · общий код: ' + (d.code_enabled ? 'включён' : 'выключен') + '. Меняется в таблице app_settings.' })];
      function toggle(uid, name, blocked) {
        return el('button', { type: 'button', class: 'btn' + (blocked ? '' : ' danger'), text: blocked ? 'Вернуть награды' : 'Отключить награды', onclick: async function (ev) {
          var note = window.prompt((blocked ? 'Вернуть' : 'Отключить') + ' награды за приглашения: ' + (name || '') + '. Примечание для журнала:', '');
          if (note === null) return;
          ev.currentTarget.disabled = true;
          try { await rpc(blocked ? 'mod_invite_unblock' : 'mod_invite_block', { p_user: uid, p_note: note || null }); A.toast(blocked ? 'Награды включены' : 'Награды отключены'); reload(); }
          catch (e) { A.showError(msg, e); ev.currentTarget.disabled = false; }
        } });
      }
      if ((d.blocked || []).length) {
        kids.push(el('h3', { class: 'md-sub', text: 'Награды отключены · ' + d.blocked.length }));
        d.blocked.forEach(function (b) {
          kids.push(el('div', { class: 'card md-block-row' }, [el('span', { class: 'md-block-name' }, [el('b', { text: b.name || '—' }), el('br'),
            el('span', { class: 'muted', text: 'с ' + when(b.since) + (b.note ? ' · ' + b.note : '') })]), toggle(b.user_id, b.name, true)]));
        });
      }
      var items = d.items || [];
      kids.push(el('h3', { class: 'md-sub', text: 'Приглашения · ' + items.length }));
      if (!items.length) kids.push(el('p', { class: 'empty', text: 'Пока никого не пригласили.' }));
      items.forEach(function (x) {
        var st = x.invitee_deleted ? 'аккаунт удалён' : x.result === 'rewarded' ? 'награда выдана (+' + (x.coins || 0) + ', паков ' + (x.packs || 0) + ')'
          : x.result === 'blocked' ? 'без награды: отключено' : x.result === 'limit' ? 'без награды: лимит' : x.result ? 'без награды'
          : 'ждём ответов · ' + Math.min(x.days || 0, 2) + ' из 2';
        kids.push(el('div', { class: 'card stack md-inv-row' }, [
          el('p', { class: 'md-who' }, [el('b', { text: x.inviter_name || '—' }), el('span', { class: 'muted', text: ' → ' }), el('b', { text: x.invitee_name || '—' }),
            el('span', { class: 'muted', text: ' · ' + (x.via === 'company' ? 'ссылка компании' : 'личная ссылка') + ' · ' + when(x.created_at) })]),
          el('p', { class: 'muted', text: st + (x.inviter_blocked ? ' · у пригласившего награды отключены' : '') }),
          el('div', { class: 'md-actions' }, [toggle(x.inviter, x.inviter_name, x.inviter_blocked)])
        ]));
      });
      kids.push(msg);
      body.replaceChildren.apply(body, kids);
    } catch (e) {
      if (seq !== body._seq) return;
      var m = el('p', { class: 'msg' }); A.showError(m, e); body.replaceChildren(m);
    }
  }

  function restrictedRow(x, reload) {
    var msg = el('span', { class: 'msg' });
    var b = el('button', { type: 'button', class: 'btn', text: 'Снять ограничение' });
    b.onclick = async function () {
      b.disabled = true;
      try { await rpc('mod_unrestrict', { p_user: x.user_id, p_note: null }); A.toast('Ограничение снято'); reload(); }
      catch (e) { A.showError(msg, e); b.disabled = false; }
    };
    return el('div', { class: 'card md-block-row' }, [
      A.avTag ? A.avTag(A.avatar(x.name, x.color, true, x.avatar), x.user_id) : A.avatar(x.name, x.color, true, x.avatar),
      el('span', { class: 'md-block-name' }, [el('b', { text: x.name || 'Без имени' }), el('br'), el('span', { class: 'muted', text: 'с ' + when(x.since) + (x.note ? ' · ' + x.note : '') })]),
      b, msg
    ]);
  }

  function logRow(x) {
    return el('div', { class: 'md-log-row' }, [
      el('span', { class: 'muted', text: when(x.created_at) }),
      el('b', { text: ACTION[x.action] || x.action }),
      el('span', { text: (KIND[x.target_kind] || '') + (x.target_name ? ' · ' + x.target_name : '') }),
      el('span', { class: 'muted', text: (x.moderator_name || '') + (x.note ? ' · ' + x.note : '') })
    ]);
  }

  window.Moderation = { report: report, block: block, blocksCard: blocksCard, checkWarnings: checkWarnings, view: view, section: section };
})();
