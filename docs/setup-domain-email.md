# Свой домен и почта: что нажимать (домен vopros-dnya.com куплен в Cloudflare)

Секретные ключи сюда не пишем и Claude не присылаем: Secret Key капчи и ключ Resend вставляются **только** в панель Supabase.
Делай этапы по порядку. После этапов 2 и 5 напиши Claude — дальше его часть.

Как открыть свой домен в Cloudflare: **dash.cloudflare.com** → войти → в списке доменов нажми **vopros-dnya.com**.
Слева меню: **DNS → Records** (записи), **Email → Email Routing** (почта). Если меню другое — ищи эти слова поиском вверху.

---

## Этап 0. Капча (сейчас, сайт уже выложен)

1. Открой на телефоне **https://fjodorfedjaev-cmyk.github.io/vopros-dnya/** (если открыт — обнови страницу).
2. Под полем «Пароль» — рамка Cloudflare. Подожди 2–3 секунды:
   - **зелёная галочка / «Успешно»** — всё хорошо, переходи к пункту 3;
   - **«Неверный домен»** (Invalid domain) — Cloudflare → слева **Turnstile** → твой виджет → **Settings** → **Hostnames** →
     добавь `fjodorfedjaev-cmyk.github.io`, `vopros-dnya.com`, `www.vopros-dnya.com` → **Save** → обнови сайт.
3. Включи капчу в Supabase: **supabase.com/dashboard** → проект **First prototype** → слева **Authentication** →
   **Attack Protection** (или Bot and Abuse Protection) → **Enable Captcha protection** → Provider **Turnstile** →
   **Secret key** — скопируй из Cloudflare (Turnstile → виджет → Settings → **Secret Key**) → **Save**.
4. Проверь: на телефоне выйди и войди снова — должно пускать как обычно.
   Если не пускает — в Supabase выключи «Captcha protection» обратно и напиши Claude.

## Этап 1. Почта поддержки support@vopros-dnya.com (5 минут, бесплатно)

Отдельного ящика с паролем не будет: письма на `support@vopros-dnya.com` будут приходить **в твой обычный Gmail**
(Cloudflare Email Routing — пересылка). Отвечать «от имени support@» можно будет после этапа 4 (этап 7).

1. Cloudflare → vopros-dnya.com → слева **Email** → **Email Routing** → **Get started** (или **Enable Email Routing**).
2. **Custom address**: впиши `support` → **Destination**: твоя почта Gmail → **Create and continue**.
3. Cloudflare пришлёт письмо на Gmail — открой и нажми **Verify email address**.
4. Вернись в Cloudflare → он предложит добавить записи (MX и TXT) → **Add records and enable**.
5. Проверка: со второй почты (или попроси друга) напиши на `support@vopros-dnya.com` — письмо придёт в Gmail.

## Этап 2. Адрес vopros-dnya.com для сайта

**2.1. Подтвердить домен в GitHub** (чтобы никто не занял его своим сайтом):
1. **github.com** → аватарка справа вверху → **Settings** → слева **Pages** → **Add a domain** → `vopros-dnya.com` → **Add domain**.
2. GitHub покажет запись: **Hostname** вида `_github-pages-challenge-fjodorfedjaev-cmyk` и **Value** (набор букв). Не закрывай вкладку.
3. В другой вкладке: Cloudflare → vopros-dnya.com → **DNS → Records** → **Add record**:
   Type **TXT**, Name — Hostname из GitHub (только часть до `.vopros-dnya.com`), Content — Value из GitHub → **Save**.
4. Вернись в GitHub → **Verify**. Если «не найдено» — подожди 5–10 минут и нажми ещё раз.

**2.2. Записи для сайта** — Cloudflare → **DNS → Records** → **Add record**, 9 раз. Для каждой: **Proxy status — выключить**
(серое облако, «DNS only»), TTL — Auto, **Save**.

| Type | Name | Content (IPv4 / IPv6 / Target) |
|---|---|---|
| A | `@` | `185.199.108.153` |
| A | `@` | `185.199.109.153` |
| A | `@` | `185.199.110.153` |
| A | `@` | `185.199.111.153` |
| AAAA | `@` | `2606:50c0:8000::153` |
| AAAA | `@` | `2606:50c0:8001::153` |
| AAAA | `@` | `2606:50c0:8002::153` |
| AAAA | `@` | `2606:50c0:8003::153` |
| CNAME | `www` | `fjodorfedjaev-cmyk.github.io` |

Если в списке уже были записи **A / AAAA / CNAME** с именем `vopros-dnya.com` или `www` (не те, что выше) — удали их (**Edit → Delete**).
Записи **MX** и **TXT** от почты (этап 1) не трогай.

**2.3. Напиши Claude «DNS готов».** Он добавит в сайт файл `CNAME`, поменяет адрес в `config.js` и превью ссылки и выложит.

**2.4. После того как Claude выложил:** репозиторий **github.com/fjodorfedjaev-cmyk/vopros-dnya** → **Settings** → слева **Pages** →
в **Custom domain** должно стоять `vopros-dnya.com` (если пусто — впиши и **Save**) → дождись «DNS check successful»
(от 10 минут до нескольких часов) → поставь галочку **Enforce HTTPS** (появляется, когда готов сертификат).

**2.5. Проверка:** `https://vopros-dnya.com` открывает сайт с замком; старый адрес перекидывает на новый.

> Что почувствуют друзья: всем придётся **войти заново**, заново **включить уведомления** (Профиль → Уведомления),
> иконку приложения на телефоне лучше **удалить и поставить заново** с vopros-dnya.com.

## Этап 3. Сервис писем Resend

Зачем: Supabase сам шлёт письма только тебе. Чтобы письма «Подтверди почту» и «Новый пароль» приходили всем — нужен сервис писем.
Resend: бесплатно 3000 писем в месяц (100 в день), проще всех. (Запасные варианты: Brevo — 300 в день, Mailjet — 200 в день.)

1. **resend.com** → **Sign up** (можно через GitHub).
2. Слева **Domains** → **Add Domain** → `vopros-dnya.com`, Region **Ireland (eu-west-1)** → **Add**.
3. Resend покажет записи DNS. Если есть кнопка **Auto configure** / **Sign in to Cloudflare** — нажми, разреши доступ, записи добавятся сами.
   Если кнопки нет — добавь их вручную в Cloudflare (**DNS → Records → Add record**) ровно как показано, **облако серое**:
   обычно это **MX** `send` (Priority 10), **TXT** `send` (`v=spf1 include:amazonses.com ~all` — это SPF) и **TXT** `resend._domainkey`
   (длинный ключ — это DKIM).
4. Добавь DMARC сам: Cloudflare → **Add record** → Type **TXT**, Name `_dmarc`, Content `v=DMARC1; p=none` → **Save**.
5. В Resend нажми **Verify DNS Records** → у домена должно стать **Verified** (обычно минуты, бывает до пары часов).
6. Слева **API Keys** → **Create API Key** → Name `supabase`, Permission **Sending access**, Domain `vopros-dnya.com` → **Add** →
   скопируй ключ (начинается с `re_`, показывается **один раз**). Не закрывай окно — ключ нужен в этапе 4, пункт 1.

## Этап 4. Supabase: письма через Resend

**supabase.com/dashboard** → проект **First prototype** → слева **Authentication**:

1. **Emails → SMTP Settings** → **Enable Custom SMTP**:
   Sender email `noreply@vopros-dnya.com` · Sender name `Вопрос дня` · Host `smtp.resend.com` · Port `465` ·
   Username `resend` · Password — ключ `re_…` из этапа 3 → **Save**.
2. **Emails → Templates** — три письма на русском. Тексты: github.com/fjodorfedjaev-cmyk/vopros-dnya → папка
   `supabase/email-templates` → открой файл → кнопка **Copy raw file** (значок копирования) → вставь в поле письма (**Source**):
   - **Confirm signup**: Subject `Подтверди почту — Вопрос дня`, текст — `confirm-signup.html` → **Save**;
   - **Reset password**: Subject `Новый пароль — Вопрос дня`, текст — `reset-password.html` → **Save**;
   - **Change email address**: Subject `Подтверди новую почту — Вопрос дня`, текст — `change-email.html` → **Save**.
3. **URL Configuration**: **Site URL** `https://vopros-dnya.com` → **Save**. **Redirect URLs** → **Add URL** → `https://vopros-dnya.com/**`
   (ещё раз **Add URL** → `https://fjodorfedjaev-cmyk.github.io/vopros-dnya/**` — на первый месяц) → **Save**.
4. **Rate Limits**: «Rate limit for sending emails» → `30` (в час) → **Save**. Остальные числа не трогай.
5. **Sign In / Providers** → **Email**: **Minimum password length** `8`; **Secure email change** — включено → **Save**.
   **Confirm email пока НЕ включай.**
6. Напиши Claude «письма настроены» — он проверит отправку и вместе с тобой сделает этап 5.

## Этап 5. Проверка, что письма не в спаме, и включение подтверждения почты

1. На сайте: **Забыли пароль?** → твоя почта → письмо должно прийти во **Входящие** (не в Спам), по ссылке — новый пароль.
2. Gmail → открой письмо → **⋮** → **Показать оригинал** → должно быть **SPF: PASS**, **DKIM: PASS**, **DMARC: PASS**.
3. **mail-tester.com** → скопируй адрес на странице → на сайте зарегистрируйся с этим адресом (галочка 16+, любой пароль) →
   вернись на mail-tester → **Then check your score** → хорошо **9/10 и выше**. Ниже — там написано, что не так.
4. Если всё хорошо: Supabase → **Authentication → Sign In / Providers → Email → Confirm email** — **включить** → **Save**.
   Старым аккаунтам ничего не будет: у всех почта уже подтверждена.
5. Проверь регистрацию со второй своей почты: письмо «Подтверди почту» → ссылка → код приглашения → игра.
6. Через 2–4 недели, если писем в спаме нет: Cloudflare → запись `_dmarc` → **Edit** → `v=DMARC1; p=quarantine` → **Save**.

## Этап 7 (по желанию). Отвечать от support@vopros-dnya.com из Gmail

Gmail (на компьютере) → ⚙️ → **Все настройки** → **Аккаунты и импорт** → **Отправлять письма как** → **Добавить другой адрес** →
имя `Вопрос дня`, адрес `support@vopros-dnya.com` → **Далее** → SMTP-сервер `smtp.resend.com`, порт `465`, пользователь `resend`,
пароль — **новый** ключ Resend (создай отдельный: API Keys → Create, Sending access) → **Добавить** → Gmail пришлёт код на support@
(он придёт тебе же через пересылку) → введи код. Теперь при ответе можно выбрать «От: support@vopros-dnya.com».
