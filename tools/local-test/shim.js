// Поддельный supabase-js для локальной проверки сайта в браузере.
// Кто вошёл — из localStorage (mock-user). Вызовы из LOCAL_RPC и таблица profiles идут в локальный Postgres (через server.js),
// остальное получает пустой ответ — этого хватает, чтобы сайт загрузился. Для новой функции добавь её вызовы в LOCAL_RPC.
(function () {
  var USER = localStorage.getItem('mock-user');
  var TABLES = { profiles: true };
  function post(path, body) {
    return fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Object.assign({ user: USER }, body)) })
      .then(function (r) { return r.json(); });
  }
  var LOCAL_RPC = /^(durak_|poker_|bluff_|domino_|shpion_|mafia_|one_card_|board_flags$|cards_|market_|my_points$|member_coins$|member_stats$|member_profile$|is_admin$)/;
  // «Свой вопрос» и вопросы дня — в локальную базу только по желанию сценария (localStorage 'local-sug' = '1', база с suggest-stub.sql);
  // иначе, как раньше, — пустые ответы или 'mock-rpc'
  if (localStorage.getItem('local-sug') === '1') LOCAL_RPC = /^(durak_|poker_|bluff_|domino_|shpion_|mafia_|one_card_|board_flags$|cards_|market_|my_points$|member_coins$|member_stats$|member_profile$|is_admin$|suggest_question$|my_suggestions$|admin_suggestions$|admin_review_suggestion$|sug_authors$|ensure_today_|poll_extras_today$)/;
  // лента ответов: функции дня — в локальную базу вместе с таблицами
  if (localStorage.getItem('local-feed') === '1') LOCAL_RPC = new RegExp(LOCAL_RPC.source.replace('^(', '^(feed_answers$|who_answered$|set_answer_visibility$|set_default_visibility$|people_brief$|report_content$|my_profile_extra$|'));
  var DEFAULTS = {
    ensure_today_question: [{ q_day: '2026-11-18', q_id: 1, q_category: 'funny', q_text: 'Тестовый вопрос дня?' }],
    ensure_today_fill: [{ q_day: '2026-11-18', q_id: 1, q_category: 'fill', q_text: 'Тест ___ фраза' }],
    ensure_today_poll: [{ q_day: '2026-11-18', q_id: 1, q_category: 'poll', q_text: 'Тест?', q_options: ['а', 'б', 'в', 'г'] }]
  };
  // Ответы, реакции, комментарии — в локальную базу по-настоящему (с правилами доступа), если сценарий включил 'local-feed' = '1'.
  var FEED = { answers: true, reactions: true, comments: true, comment_reactions: true };
  var LOCAL_FEED = localStorage.getItem('local-feed') === '1';
  function query(table) {
    var st = { eq: [], single: false, maybe: false, op: 'select', filters: [], order: null, row: null, onConflict: null, embed: false, ret: false };
    if (LOCAL_FEED && FEED[table]) {
      var f = {
        select: function (cols) { if (st.op === 'select') st.embed = /profiles/.test(cols || ''); else st.ret = true; return f; },
        order: function (c, o) { st.order = [c, !(o && o.ascending === false)]; return f; },
        limit: function () { return f; },
        eq: function (c, v) { st.filters.push(['eq', c, v]); return f; },
        in: function (c, v) { st.filters.push(['in', c, v]); return f; },
        is: function (c, v) { st.filters.push(['is', c, v]); return f; },
        insert: function (row) { st.op = 'insert'; st.row = row; return f; },
        upsert: function (row, o) { st.op = 'upsert'; st.row = row; st.onConflict = o && o.onConflict; return f; },
        update: function (row) { st.op = 'update'; st.row = row; return f; },
        delete: function () { st.op = 'delete'; return f; },
        single: function () { st.single = true; return f; }, maybeSingle: function () { st.maybe = true; return f; },
        then: function (ok, bad) {
          return post('/mock/feed', { table: table, op: st.op, filters: st.filters, order: st.order, row: st.row, onConflict: st.onConflict, embed: st.embed })
            .then(function (r) {
              if (r.error) return { data: null, error: r.error };
              var d = r.data;
              if (st.single || st.maybe) d = d && d.length ? d[0] : null;
              if (st.op !== 'select' && !st.ret && !st.single) d = null;
              return { data: d, error: null };
            }).then(ok, bad);
        }
      };
      return f;
    }
    var b = {
      select: function () { return b; }, order: function () { return b; }, limit: function () { return b; }, in: function () { return b; },
      gte: function () { return b; }, lte: function () { return b; }, lt: function () { return b; }, gt: function () { return b; }, neq: function () { return b; },
      is: function () { return b; }, not: function () { return b; }, range: function () { return b; }, filter: function () { return b; },
      insert: function () { return b; }, update: function () { return b; }, upsert: function () { return b; }, delete: function () { return b; },
      eq: function (c, v) { st.eq.push([c, v]); return b; },
      single: function () { st.single = true; return b; }, maybeSingle: function () { st.maybe = true; return b; },
      then: function (ok, bad) {
        // строки для проверки (ответы, комментарии…) можно положить в localStorage 'mock-tables': { таблица: [строки] }
        var fake = null;
        try { fake = JSON.parse(localStorage.getItem('mock-tables') || 'null'); } catch (e) { fake = null; }
        var p = fake && fake[table] ? Promise.resolve({ data: fake[table] })
          : TABLES[table] ? post('/mock/table', { table: table, eq: st.eq }) : Promise.resolve({ data: [] });
        return p.then(function (r) {
          if (r.error) return { data: null, error: r.error };
          var d = r.data;
          if (st.single || st.maybe) d = d && d.length ? d[0] : null;
          return { data: d, error: null };
        }).then(ok, bad);
      }
    };
    return b;
  }
  function chan() { var c = { on: function () { return c; }, subscribe: function () { return c; }, unsubscribe: function () {} }; return c; }
  window.supabase = {
    createClient: function () {
      var session = USER ? { access_token: 'mock', user: { id: USER, email: 'mock@x' }, expires_at: 9999999999 } : null;
      return {
        auth: {
          getSession: function () { return Promise.resolve({ data: { session: session }, error: null }); },
          onAuthStateChange: function () { return { data: { subscription: { unsubscribe: function () {} } } }; },
          signOut: function () { return Promise.resolve({ error: null }); }
        },
        from: query,
        rpc: function (name, args) {
          // своя картинка на аватарке: localStorage 'mock-avatars' = { номер: путь } (кому видна — решает база, тут видна всем)
          if (name === 'avatar_paths') {
            var av = null; try { av = JSON.parse(localStorage.getItem('mock-avatars') || 'null'); } catch (e) { av = null; }
            if (av) return Promise.resolve({ data: (args.p_users || []).filter(function (u) { return av[u]; }).map(function (u) { return { user_id: u, path: av[u] }; }), error: null });
          }
          if (LOCAL_RPC.test(name)) return post('/mock/rpc', { name: name, args: args || {} }).then(function (r) { return { data: r.data === undefined ? null : r.data, error: r.error || null }; });
          // ответы для проверки можно положить в localStorage 'mock-rpc': { имя_функции: данные }
          var fakeRpc = null;
          try { fakeRpc = JSON.parse(localStorage.getItem('mock-rpc') || 'null'); } catch (e) { fakeRpc = null; }
          if (fakeRpc && Object.prototype.hasOwnProperty.call(fakeRpc, name)) return Promise.resolve({ data: fakeRpc[name], error: null });
          return Promise.resolve({ data: Object.prototype.hasOwnProperty.call(DEFAULTS, name) ? DEFAULTS[name] : [], error: null });
        },
        // хранилище: ссылка на картинку — нарисованный квадрат с концом пути (путь из 'mock-av-broken' — битая ссылка)
        storage: { from: function () {
          function url(p) {
            var broken = []; try { broken = JSON.parse(localStorage.getItem('mock-av-broken') || '[]'); } catch (e) { broken = []; }
            if (broken.indexOf(p) >= 0) return '/__no_such_avatar__/' + encodeURIComponent(p) + '.webp';
            var label = String(p).split('/').pop().replace(/\..*$/, '').slice(-3);
            var hue = 0; for (var i = 0; i < p.length; i++) hue = (hue * 31 + p.charCodeAt(i)) % 360;
            return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="hsl(' + hue + ',60%,45%)"/><text x="32" y="40" font-size="20" text-anchor="middle" fill="#fff" font-family="sans-serif">' + label + '</text></svg>');
          }
          return {
            createSignedUrls: function (paths) { return Promise.resolve({ data: paths.map(function (p) { return { path: p, signedUrl: url(p), error: null }; }), error: null }); },
            createSignedUrl: function (p) { return Promise.resolve({ data: { signedUrl: url(p) }, error: null }); }
          };
        } },
        channel: chan, removeChannel: function () {},
        functions: { invoke: function () { return Promise.resolve({ data: null, error: null }); } }
      };
    }
  };
})();
