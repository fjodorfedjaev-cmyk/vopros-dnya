-- Миграция whatsnew_07_stability_20261220 (20.12.2026, выкладка 20261220a): исправлена ошибка при создании профиля.
insert into public.whats_new (day, version, kind, title, body) values
('2026-12-20', '20261220a', 'stability', 'Улучшили стабильность и безопасность', '');
