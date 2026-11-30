// Настройки сайта. Здесь только публичные значения: их можно хранить в коде.
// Никогда не вставляй сюда ключи secret или service_role и пароль базы данных.
window.APP_CONFIG = {
  SUPABASE_URL: 'https://zbjhayjnxlvmpzxpiktg.supabase.co',
  SUPABASE_KEY: 'sb_publishable_xadZBpAUWXuUVV4znxMe2w_8QdyHRmx',
  // Рабочее название. Когда придумаем настоящее, поменяем здесь и в index.html.
  APP_NAME: 'Вопрос дня',
  // Адрес сайта — ЕДИНСТВЕННОЕ место. Сюда ведут ссылки из писем (подтверждение почты, новый пароль).
  // При переезде на свой домен поменять здесь (со слешем в конце) и в Supabase → Authentication → URL Configuration.
  SITE_URL: 'https://fjodorfedjaev-cmyk.github.io/vopros-dnya/',
  // Капча Cloudflare Turnstile: публичный Site Key (не секрет). Пусто — капчи на сайте нет.
  // Secret Key вставляется только в Supabase → Authentication → Attack Protection, сюда — никогда.
  TURNSTILE_SITE_KEY: '0x4AAAAAAGZVp3qB6Aep5zwF',
  // Почта для вопросов и просьб удалить аккаунт (показывается в Правилах и Политике). Пусто — «скоро появится».
  CONTACT_EMAIL: 'support@vopros-dnya.com'
};
