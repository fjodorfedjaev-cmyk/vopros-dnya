-- Подготовка к whatsnew-flow.js — ТОЛЬКО тестовый проект. Убирает тестовые записи (версия test-wn), у тестовых аккаунтов
-- «ничего не просмотрено» (как у нынешних участников после выкладки), нет заявки C → B, окно уровня не мешает.
delete from public.whats_new where version = 'test-wn';
update public.whats_new_seen set last_id = 0 where user_id in ('11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222',
  '33333333-3333-4333-8333-333333333333', '44444444-4444-4444-8444-444444444444', 'b32760ec-071c-48a0-8468-fa669ea1cb74');
delete from public.friend_requests where (sender, receiver) in (('33333333-3333-4333-8333-333333333333', '22222222-2222-4222-8222-222222222222'),
  ('22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333'));
delete from public.friend_push_log where sender = '33333333-3333-4333-8333-333333333333' and receiver = '22222222-2222-4222-8222-222222222222';
update public.xp_state set level_seen = level where level_seen is distinct from level;
update public.friend_requests set seen_at = now() where receiver = '44444444-4444-4444-8444-444444444444' and seen_at is null;   -- у D не мешает старая заявка
