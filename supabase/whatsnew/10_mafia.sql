-- Миграция whatsnew_10_mafia: запись «Что нового» о «Мафии» лежит скрытой и открывается сама, когда админ включает игру
-- (app_settings.mafia_enabled → 'true'; связка whats_new_on_switch и триггер — из whatsnew_09_shpion).
with x as (
  insert into public.whats_new (day, version, kind, title, body, hidden) values
  ((now() at time zone 'Europe/Tallinn')::date, '20261225c', 'new', 'Настольная игра «Мафия»',
   'В «Настольных играх» появилась «Мафия» на 5–12 человек. Ведущий — сайт: раздаёт роли, усыпляет и будит город, считает голоса. Ночью мафия тайно выбирает, кто покинет город, комиссар проверяет, доктор лечит; днём все спорят голосом — рядом или на звонке — и голосуют. Открой комнату и позови друзей по коду или ссылке.', true)
  returning id)
insert into public.whats_new_on_switch (setting_key, whats_new_id) select 'mafia_enabled', x.id from x
on conflict (setting_key) do nothing;
