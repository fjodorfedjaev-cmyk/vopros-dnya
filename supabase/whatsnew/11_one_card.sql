-- Миграция whatsnew_11_one_card: запись «Что нового» об «Одной карте» лежит скрытой и открывается сама, когда админ включает игру
-- (app_settings.one_card_enabled → 'true'; связка whats_new_on_switch и триггер — из whatsnew_09_shpion).
with x as (
  insert into public.whats_new (day, version, kind, title, body, hidden) values
  ((now() at time zone 'Europe/Tallinn')::date, '20261225d', 'new', 'Настольная игра «Одна карта»',
   'В «Настольных играх» появилась «Одна карта» на 2–6 человек. Кладёшь карту того же цвета или с тем же числом, ставишь «Пропуск», «Реверс», «+2» и джокеры — кто первым избавится от всех карт, тот и выиграл. Осталась одна карта — успей нажать «Одна карта!», а то соперники поймают. Играть можно одну партию или до 500 очков. Открой комнату и позови друзей по коду или ссылке.', true)
  returning id)
insert into public.whats_new_on_switch (setting_key, whats_new_id) select 'one_card_enabled', x.id from x
on conflict (setting_key) do nothing;
