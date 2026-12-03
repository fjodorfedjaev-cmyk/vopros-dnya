/* «Что нового»: плашка при входе, окно с непросмотренными обновлениями и раздел «Что нового» на странице «Админ».
   Всё решает база (supabase/whatsnew/01_whats_new.sql): whats_new_unseen — что показать, whats_new_mark_seen — «Понятно»
   (только себе, только вперёд), whats_new_admin_list / whats_new_save / whats_new_delete — только админ.
   Плашка идёт третьей в очереди: заявка в друзья → «Мы переписали Правила…» → «Что нового» (очередь ведёт app.js).
   × на плашке и закрытие окна мимо кнопки — до следующего входа; просмотренным отмечает только «Понятно».
   Связь с сайтом — window.AppAPI (el, sb, toast, plural, showError). */
(function () {
  'use strict';
  var A = null;
  var KINDS = [['new', 'Новое'], ['changed', 'Изменено'], ['removed', 'Убрано'], ['stability', 'Стабильность']];
  var KIND = {}; KINDS.forEach(function (k) { KIND[k[0]] = k[1]; });
  var FIRST = 5;      // сразу видно — 5 самых новых, остальное по «Показать ещё»
  var MAX = 30;       // всего в окне не больше 30 (столько отдаёт база)
  var fmtDay = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' });

  function api() { A = window.AppAPI; return A; }
  function el() { return A.el.apply(null, arguments); }
  async function rpc(name, args) {
    var r = await A.sb().rpc(name, args || {});
    if (r.error) throw r.error;
    return r.data;
  }
  function dayText(d) {
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(d || ''));
    if (!m) return '';
    return fmtDay.format(new Date(+m[1], +m[2] - 1, +m[3])).replace(/\s*г\.$/, '');
  }
  function siteVersion() {
    var s = document.querySelector('script[src*="app.js?v="]');
    var m = s && /v=([0-9a-z]+)/.exec(s.getAttribute('src'));
    return m ? m[1] : '';
  }

  // Список записей — один и тот же для окна у людей и для предпросмотра у админа.
  // items — уже по порядку (дни новые сверху, внутри дня — как добавлены); total — сколько всего пропущено.
  function list(items, total) {
    var box = el('div', { class: 'wn-list' });
    var more = [];
    var lastDay = null, group = null;
    items.slice(0, MAX).forEach(function (x, i) {
      if (x.day !== lastDay) {
        lastDay = x.day;
        group = el('div', { class: 'wn-day' }, [el('p', { class: 'wn-date', text: dayText(x.day) })]);
        box.appendChild(group);
        if (i >= FIRST) { group.hidden = true; more.push(group); }
      }
      var it = el('div', { class: 'wn-item wn-k-' + x.kind }, [
        el('span', { class: 'wn-kind', text: KIND[x.kind] || '' }),
        el('b', { class: 'wn-title', text: x.title || '' }),
        x.body ? el('p', { class: 'wn-body', text: x.body }) : null
      ]);
      if (i >= FIRST) { it.hidden = true; more.push(it); }
      group.appendChild(it);
    });
    var hiddenItems = more.filter(function (n) { return n.classList.contains('wn-item'); }).length;
    if (hiddenItems) {
      var btn = el('button', { type: 'button', class: 'btn wn-more', text: 'Показать ещё (' + hiddenItems + ')', onclick: function () {
        more.forEach(function (n) { n.hidden = false; });
        btn.remove();
      } });
      box.appendChild(btn);
    }
    var rest = (total || 0) - Math.min(items.length, MAX);
    if (rest > 0) box.appendChild(el('p', { class: 'muted small wn-rest', text: 'И ещё ' + rest + ' ' + A.plural(rest, 'более старое обновление', 'более старых обновления', 'более старых обновлений') + '.' }));
    return box;
  }

  // Окно поверх страницы (как окна модерации). onOk — для «Понятно»; без него — просто «Закрыть» (предпросмотр).
  function overlay(build) {
    var ov = el('div', { class: 'kc-overlay pf-overlay md-overlay', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Что нового' });
    var sheet = el('div', { class: 'pf md-sheet wn-sheet' });
    function onKey(ev) { if (ev.key === 'Escape') { ev.stopPropagation(); close(); } }
    function close() {
      document.removeEventListener('keydown', onKey, true);
      ov.remove();
      if (!document.querySelector('.kc-overlay')) document.body.classList.remove('pf-lock');
    }
    document.addEventListener('keydown', onKey, true);
    ov.addEventListener('click', function (ev) { if (ev.target === ov) close(); });
    ov.appendChild(sheet);
    document.body.appendChild(ov);
    document.body.classList.add('pf-lock');
    build(sheet, close);
    return close;
  }
  function openWindow(data, onOk, preview) {
    overlay(function (sheet, close) {
      var ok = el('button', { type: 'button', class: 'btn primary', text: preview ? 'Закрыть' : 'Понятно' });
      ok.addEventListener('click', async function () {
        if (preview) { close(); return; }
        ok.disabled = true;
        try { await onOk(); } catch (e) { /* не страшно: покажем ещё раз при следующем входе */ }
        close();
      });
      sheet.append(
        el('button', { type: 'button', class: 'pf-close kc-close', 'aria-label': 'Закрыть', text: '×', onclick: close }),
        el('h2', { class: 'md-title', text: 'Что нового' + (preview ? ' · предпросмотр' : '') }),
        list(data.items || [], data.total),
        el('div', { class: 'kc-actions' }, [ok]));
    });
  }

  // Плашка при входе (зовёт app.js, когда дошла очередь)
  async function check() {
    if (!api() || document.querySelector('.fr-notice')) return;
    var d;
    try { d = await rpc('whats_new_unseen'); } catch (e) { return; }
    if (!d || !d.total || document.querySelector('.fr-notice')) return;
    var n = d.total;
    var box = el('div', { class: 'fr-notice wn-notice', role: 'status' });
    box.append(
      el('span', { class: 'wn-notice-ic', 'aria-hidden': 'true' }, [window.Icons ? Icons.el('sparkle') : '✨']),
      el('span', { class: 'fr-notice-t', 'aria-label': 'Что нового: ' + n + ' ' + A.plural(n, 'обновление', 'обновления', 'обновлений') }, [
        el('b', { class: 'wn-n-title', text: 'Что нового' }),
        el('span', { class: 'wn-n-sub', text: n + ' ' + A.plural(n, 'обновление', 'обновления', 'обновлений') })]),
      el('button', { type: 'button', class: 'btn primary fr-notice-go', text: 'Посмотреть', onclick: function () {
        box.remove();
        openWindow(d, function () { return rpc('whats_new_mark_seen', { p_upto: d.upto }); });
      } }),
      el('button', { type: 'button', class: 'fr-notice-x', 'aria-label': 'Закрыть до следующего входа', text: '×', onclick: function () { box.remove(); } }));
    document.body.appendChild(box);
  }

  /* ----- Раздел «Что нового» на странице «Админ» ----- */
  function adminSection() {
    api();
    var sect = el('section', { class: 'card stack adm-card wn-adm' });
    var st = { rows: null, err: null, edit: null };
    async function load() {
      try { st.rows = await rpc('whats_new_admin_list'); st.err = null; } catch (e) { st.err = e; }
      draw();
    }
    function draw() {
      var kids = [el('h3', { class: 'md-sub', text: 'Что нового' }),
        el('p', { class: 'muted small', text: 'Записи видят все вошедшие при следующем входе (кроме скрытых). Новичкам — только то, что вышло после регистрации.' })];
      if (st.err) { var m = el('p', { class: 'msg' }); A.showError(m, st.err); kids.push(m); sect.replaceChildren.apply(sect, kids); return; }
      if (!st.rows) { kids.push(el('p', { class: 'muted', text: 'Загружаю…' })); sect.replaceChildren.apply(sect, kids); return; }
      kids.push(el('div', { class: 'row wn-adm-acts' }, [
        el('button', { type: 'button', class: 'btn primary', text: 'Добавить запись', onclick: function () {
          st.edit = { id: null, day: '', version: siteVersion(), kind: 'new', title: '', body: '', hidden: false }; draw();
        } }),
        el('button', { type: 'button', class: 'btn', text: 'Окно целиком', onclick: function () {
          var vis = st.rows.filter(function (r) { return !r.hidden; });
          openWindow({ items: order(vis).slice(0, MAX), total: vis.length }, null, true);
        } })]));
      if (st.edit) kids.push(editor());
      if (!st.rows.length) kids.push(el('p', { class: 'muted', text: 'Записей пока нет.' }));
      kids.push(el('div', { class: 'wn-adm-list' }, order(st.rows).map(row)));
      sect.replaceChildren.apply(sect, kids);
    }
    // как в окне: дни новые сверху, внутри дня — как добавлены
    function order(rows) {
      return rows.slice().sort(function (a, b) { return a.day < b.day ? 1 : a.day > b.day ? -1 : a.id - b.id; });
    }
    function row(r) {
      return el('div', { class: 'wn-adm-row' + (r.hidden ? ' is-hidden' : '') }, [
        el('div', { class: 'wn-adm-meta' }, [
          el('span', { class: 'muted small', text: dayText(r.day) + (r.version ? ' · ' + r.version : '') }),
          el('span', { class: 'wn-kind wn-k-' + r.kind, text: KIND[r.kind] || r.kind }),
          r.hidden ? el('span', { class: 'wn-hidden-tag', text: 'скрыта' }) : null]),
        el('b', { text: r.title }),
        r.body ? el('p', { class: 'muted small wn-adm-body', text: r.body }) : null,
        el('div', { class: 'row wn-adm-btns' }, [
          el('button', { type: 'button', class: 'btn', text: 'Изменить', onclick: function () {
            st.edit = { id: r.id, day: r.day, version: r.version, kind: r.kind, title: r.title, body: r.body, hidden: r.hidden }; draw();
            sect.scrollIntoView({ block: 'start' });
          } }),
          el('button', { type: 'button', class: 'btn', text: r.hidden ? 'Показать' : 'Скрыть', onclick: function () {
            save({ id: r.id, day: r.day, version: r.version, kind: r.kind, title: r.title, body: r.body, hidden: !r.hidden });
          } }),
          el('button', { type: 'button', class: 'btn danger', text: 'Удалить', onclick: async function () {
            if (!window.confirm('Удалить запись «' + r.title + '»? Это нельзя отменить.')) return;
            try { await rpc('whats_new_delete', { p_id: r.id }); A.toast('Запись удалена'); } catch (e) { A.toast('Не получилось удалить'); }
            load();
          } })])
      ]);
    }
    async function save(x) {
      try {
        await rpc('whats_new_save', { p_id: x.id, p_day: x.day || null, p_version: x.version || '', p_kind: x.kind,
          p_title: x.title, p_body: x.body || '', p_hidden: !!x.hidden });
        A.toast(x.id ? 'Запись сохранена' : 'Запись добавлена');
        st.edit = null;
      } catch (e) { A.toast(/empty_title/.test(e && e.message) ? 'Нужен заголовок' : 'Не получилось сохранить'); }
      load();
    }
    function editor() {
      var e = st.edit;
      var day = el('input', { type: 'date', class: 'wn-in', value: e.day || '', 'aria-label': 'Дата' });
      var ver = el('input', { type: 'text', class: 'wn-in', maxlength: 20, value: e.version || '', placeholder: 'Версия, например 20261202e', 'aria-label': 'Версия' });
      var kind = el('select', { class: 'wn-in', 'aria-label': 'Вид записи' }, KINDS.map(function (k) {
        return el('option', { value: k[0], selected: e.kind === k[0] }, [k[1]]);
      }));
      var title = el('input', { type: 'text', class: 'wn-in', maxlength: 120, value: e.title || '', placeholder: 'Заголовок', 'aria-label': 'Заголовок' });
      var body = el('textarea', { class: 'wn-in md-note', maxlength: 1000, rows: 4, placeholder: 'Текст — простыми словами', 'aria-label': 'Текст' });
      body.value = e.body || '';
      var hid = el('input', { type: 'checkbox', id: 'wn-hidden' });
      hid.checked = !!e.hidden;
      var prev = el('div', { class: 'wn-prev' });
      function cur() {
        return { id: e.id, day: day.value || '', version: ver.value.trim(), kind: kind.value, title: title.value.trim(), body: body.value.trim(), hidden: hid.checked };
      }
      function redraw() {
        var c = cur();
        prev.replaceChildren(el('p', { class: 'lbl', text: 'Так увидит человек' }),
          el('div', { class: 'wn-prev-box' }, [list([{ day: c.day || today(), kind: c.kind, title: c.title || 'Заголовок', body: c.body }], 1)]));
      }
      [day, ver, kind, title, body, hid].forEach(function (n) { n.addEventListener('input', redraw); n.addEventListener('change', redraw); });
      redraw();
      return el('div', { class: 'wn-edit' }, [
        el('b', { text: e.id ? 'Изменить запись' : 'Новая запись' }),
        el('div', { class: 'wn-edit-row' }, [day, kind]), ver, title, body,
        el('label', { class: 'wn-check', for: 'wn-hidden' }, [hid, ' Скрыта (черновик — людям не показывается)']),
        prev,
        el('div', { class: 'row wn-adm-btns' }, [
          el('button', { type: 'button', class: 'btn primary', text: 'Сохранить', onclick: function () { save(cur()); } }),
          el('button', { type: 'button', class: 'btn', text: 'Отмена', onclick: function () { st.edit = null; draw(); } })])
      ]);
    }
    function today() {
      var d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    }
    draw();
    load();
    return sect;
  }

  window.WhatsNew = { check: check, adminSection: adminSection, list: function (items, total) { api(); return list(items, total); } };
})();
