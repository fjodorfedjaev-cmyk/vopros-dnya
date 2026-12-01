/* «Настольные игры» — раздел во вкладке «Игры» (режим gameMode = 'board', заменил «Ферму»).
   Сейчас — только страница «Скоро». Содержимого, приглашений и комнат пока нет.

   КУДА ДОБАВЛЯТЬ ПОТОМ (план):
   * Список игр — массив GAMES ниже ([код, название, значок, коротко]); view() рисует плитки, нажатие — openGame(код).
   * Комнаты — по образцу карточных игр (durak.js / bluff.js и supabase/durak, supabase/bluff): список комнат, «Новая комната»,
     вход, «Начать», стол; в базе — отдельные таблицы <игра>_rooms / <игра>_players и функции create/join/list/view
     как обёртки над *_core с проверкой блокировок (room_blocked, см. docs/moderation.md) и правилом «3 минуты» (supabase/rooms).
   * Приглашения в игру — из компании и друзей (friends.js → «Позвать в игру»: сейчас там Дуэль и списки комнат).
   Связь с сайтом — window.AppAPI (el, toast, go, openGame). */
(function () {
  'use strict';
  var A = null;
  var GAMES = [];   // Будущие игры: ['code', 'Название', '♟︎', 'Коротко о правилах'].

  function el() { return A.el.apply(null, arguments); }

  function view() {
    A = window.AppAPI;
    if (GAMES.length) {
      // Место для списка игр (пока не используется).
      return [el('section', { class: 'sect board-list' }, GAMES.map(function (g) {
        return el('button', { type: 'button', class: 'card board-game' }, [el('span', { class: 'ico', text: g[2] }), el('b', { text: g[1] }), el('span', { class: 'muted', text: g[3] })]);
      }))];
    }
    return [el('section', { class: 'card board-soon' }, [
      el('div', { class: 'board-pieces', 'aria-hidden': 'true' }, [el('span', { text: '♟︎' }), el('span', { text: '⚂' }), el('span', { text: '♜' })]),
      el('h2', { class: 'board-title', text: 'Настольные игры' }),
      el('span', { class: 'fr-soon-tag', text: 'Скоро' }),
      el('p', { class: 'muted', text: 'Мы готовим настольные игры для компании. Скоро здесь появятся первые.' })
    ])];
  }
  function enter() { A = window.AppAPI; }
  function leave() { /* комнаты и опрос появятся вместе с играми */ }

  window.Board = { view: view, enter: enter, leave: leave, GAMES: GAMES };
})();
