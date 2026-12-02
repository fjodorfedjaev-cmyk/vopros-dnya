-- Подготовка к docs-flow.js — ТОЛЬКО тестовый проект. У D в аккаунте отметка «принял редакцию 2026-12-02» (как у нового участника),
-- заявок C ↔ B нет. После сценария: docs-after.sql (вернуть D как было).
update auth.users set raw_user_meta_data = coalesce(raw_user_meta_data, '{}'::jsonb) || jsonb_build_object('terms_version', '2026-12-02')
 where id = '44444444-4444-4444-8444-444444444444';
delete from public.friend_requests where (sender, receiver) in (('33333333-3333-4333-8333-333333333333', '22222222-2222-4222-8222-222222222222'),
  ('22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333'));
delete from public.friend_push_log where sender = '33333333-3333-4333-8333-333333333333' and receiver = '22222222-2222-4222-8222-222222222222';
