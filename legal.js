/* Правила и Политика: подставить название сайта и почту для связи из config.js. */
(function () {
  var c = window.APP_CONFIG || {};
  if (c.APP_NAME) document.querySelectorAll('[data-app]').forEach(function (n) { n.textContent = c.APP_NAME; });
  if (!c.CONTACT_EMAIL) return;
  document.querySelectorAll('[data-contact]').forEach(function (n) {
    var a = document.createElement('a');
    a.href = 'mailto:' + c.CONTACT_EMAIL;
    a.textContent = c.CONTACT_EMAIL;
    n.replaceChildren(a);
  });
})();
