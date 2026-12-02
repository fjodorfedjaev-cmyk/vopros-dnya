-- После docs-flow.js — ТОЛЬКО тестовый проект: убрать отметку редакции у D и тестовую заявку C → B.
update auth.users set raw_user_meta_data = raw_user_meta_data - 'terms_version' where id = '44444444-4444-4444-8444-444444444444';
delete from public.friend_requests where sender = '33333333-3333-4333-8333-333333333333' and receiver = '22222222-2222-4222-8222-222222222222';
delete from public.friend_push_log where sender = '33333333-3333-4333-8333-333333333333' and receiver = '22222222-2222-4222-8222-222222222222';
